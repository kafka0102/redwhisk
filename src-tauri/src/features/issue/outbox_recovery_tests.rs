use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::db::connection::DatabaseConfig;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};

use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, RemoteCommentPage, RemoteEventPage, RemoteIssue,
    RemoteIssueState, RemotePostedComment, RemoteTargetState, TrackerCapabilities, TrackerPort,
};
use super::outbox_worker::{
    drain_outbox_once, drain_outbox_with_startup_recovery, recover_stale_sending,
};
use super::outbox_worker_tests::{seed_conn, seed_link, MockTracker, MockTrackerState};

#[test]
fn startup_recovery_requeues_sending_create_issue_and_claims_by_token() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let link_id = seed_link(&conn, "acme/crash", None, "creating", Some("tok-crash"));
    let outbox = IssueOutboxRepository::new(&conn);
    let item_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "create_issue",
            payload_json: "{\"title\":\"Crash\",\"body\":\"Body\",\"labels\":[],\"clientToken\":\"tok-crash\"}",
            idempotency_key: "create-tok-crash",
            coalesce_key: None,
            next_attempt_at: 50,
            now: 50,
        })
        .unwrap()
        .unwrap();
    outbox.mark_sending(item_id, 50).unwrap();

    let state = Arc::new(Mutex::new(MockTrackerState {
        find_result: Some(Ok(Some(RemoteIssue {
            external_id: "GH_91".to_string(),
            number: 91,
            title: "Crash".to_string(),
            body: "<!-- redwhisk:client_token=tok-crash -->".to_string(),
            state: RemoteIssueState::Open,
            is_pull_request: false,
            url: "https://github.com/acme/crash/issues/91".to_string(),
            author_login: None,
            assignees: Vec::new(),
            remote_assignee: None,
            labels: Vec::new(),
            created_at: 0,
            updated_at: 200,
        }))),
        ..Default::default()
    }));

    let summary = drain_outbox_with_startup_recovery(&conn, 200, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("startup drain");

    assert_eq!(summary.sent, 1);
    assert_eq!(
        state.lock().unwrap().find_calls,
        vec!["tok-crash".to_string()]
    );
    assert!(state.lock().unwrap().create_calls.is_empty());
    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .unwrap()
        .unwrap();
    assert_eq!(link.sync_status, "synced");
    assert_eq!(link.external_number, Some(91));
    let item = outbox.list_for_issue(10).unwrap().pop().unwrap();
    assert_eq!(item.status, "sent");
}

#[test]
fn lease_recovery_requeues_only_expired_sending_items() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let l_old = seed_link(&conn, "acme/old", Some(1), "synced", None);
    let l_fresh = seed_link(&conn, "acme/fresh", Some(2), "synced", None);
    let outbox = IssueOutboxRepository::new(&conn);
    let old_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: l_old,
            op: "post_comment",
            payload_json: "{\"body\":\"old\"}",
            idempotency_key: "old-1",
            coalesce_key: None,
            next_attempt_at: 1_000,
            now: 1_000,
        })
        .unwrap()
        .unwrap();
    let fresh_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: l_fresh,
            op: "post_comment",
            payload_json: "{\"body\":\"fresh\"}",
            idempotency_key: "fresh-1",
            coalesce_key: None,
            next_attempt_at: 290_000,
            now: 290_000,
        })
        .unwrap()
        .unwrap();
    outbox.mark_sending(old_id, 1_000).unwrap();
    outbox.mark_sending(fresh_id, 290_000).unwrap();

    let recovered = recover_stale_sending(&conn, 305_000).expect("recover");
    assert_eq!(recovered, 1);
    let items = outbox.list_for_issue(10).unwrap();
    let old_row = items.iter().find(|i| i.id == old_id).unwrap();
    let fresh_row = items.iter().find(|i| i.id == fresh_id).unwrap();
    assert_eq!(old_row.status, "pending");
    assert_eq!(old_row.next_attempt_at, 305_000);
    assert_eq!(fresh_row.status, "sending");
}

#[test]
fn drain_single_link_refreshes_link_after_create_issue_for_subsequent_comment() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let link_id = seed_link(&conn, "acme/batch", None, "creating", Some("tok-batch"));
    let outbox = IssueOutboxRepository::new(&conn);
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "create_issue",
            payload_json:
                "{\"title\":\"T\",\"body\":\"B\",\"labels\":[],\"clientToken\":\"tok-batch\"}",
            idempotency_key: "batch-create",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "post_comment",
            payload_json: "{\"body\":\"hello after create\"}",
            idempotency_key: "batch-comment",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 101,
        })
        .unwrap();

    let state = Arc::new(Mutex::new(MockTrackerState {
        find_result: Some(Ok(None)),
        create_result: Some(Ok(RemoteIssue {
            external_id: "GH_123".to_string(),
            number: 123,
            title: "T".to_string(),
            body: "B".to_string(),
            state: RemoteIssueState::Open,
            is_pull_request: false,
            url: "https://github.com/acme/batch/issues/123".to_string(),
            author_login: None,
            assignees: Vec::new(),
            remote_assignee: None,
            labels: Vec::new(),
            created_at: 0,
            updated_at: 300,
        })),
        ..Default::default()
    }));

    let summary = drain_outbox_once(&conn, 200, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("drain batch");

    assert_eq!(summary.sent, 2);
    assert_eq!(summary.failed, 0);
    assert_eq!(state.lock().unwrap().create_calls, vec!["T".to_string()]);
    assert_eq!(
        state.lock().unwrap().post_calls,
        vec![(123, "hello after create".to_string())]
    );
    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .unwrap()
        .unwrap();
    assert_eq!(link.external_number, Some(123));
    assert_eq!(link.sync_status, "synced");
}

struct UnlinkingTracker {
    data_dir: std::path::PathBuf,
    link_id: i64,
    posted: Arc<Mutex<Vec<String>>>,
}

impl TrackerPort for UnlinkingTracker {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        Ok(MockTracker::default_caps())
    }
    fn get_issue(&self, _: &str) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::NotFound)
    }
    fn find_issue_by_token(&self, _: &str) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        Ok(None)
    }
    fn create_issue_with_token(&self, _: &ForgeIssueDraft) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn set_state(&self, _: &str, _: RemoteTargetState) -> Result<(), ForgeIssueError> {
        Ok(())
    }
    fn update_fields(
        &self,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn post_comment(
        &self,
        _: &str,
        body: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        self.posted.lock().unwrap().push(body.to_string());
        let db = DatabaseConfig::new(&self.data_dir).open().unwrap();
        db.connection
            .execute(
                "UPDATE issue_links SET sync_status = 'unlinked' WHERE id = ?1",
                params![self.link_id],
            )
            .unwrap();
        Ok(RemotePostedComment {
            remote_comment_id: "rc-1".to_string(),
            remote_rev: Some("1".to_string()),
            updated_at: 100,
        })
    }
    fn edit_comment(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn list_comments(
        &self,
        _: &str,
        _: Option<&str>,
        _: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        Ok(RemoteCommentPage::default())
    }
    fn list_events(&self, _: &str, _: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        Ok(RemoteEventPage::default())
    }
}

#[test]
fn drain_single_link_stops_when_link_becomes_unlinked_mid_batch() {
    let dir = TempDir::new().expect("tempdir");
    let db = DatabaseConfig::new(dir.path()).open().expect("open");
    seed_conn(&db.connection);
    let link_id = seed_link(&db.connection, "acme/unlink", Some(5), "synced", None);
    let outbox = IssueOutboxRepository::new(&db.connection);
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "post_comment",
            payload_json: "{\"body\":\"first\"}",
            idempotency_key: "u-1",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "post_comment",
            payload_json: "{\"body\":\"second\"}",
            idempotency_key: "u-2",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 101,
        })
        .unwrap();

    let posted = Arc::new(Mutex::new(Vec::new()));
    let summary = drain_outbox_once(&db.connection, 200, |_| {
        Ok(UnlinkingTracker {
            data_dir: dir.path().to_path_buf(),
            link_id,
            posted: posted.clone(),
        })
    })
    .expect("drain");

    assert_eq!(summary.sent, 1);
    assert_eq!(*posted.lock().unwrap(), vec!["first".to_string()]);
    let items = outbox.list_for_issue(10).unwrap();
    assert_eq!(items[0].status, "sent");
    assert_eq!(items[1].status, "pending");
}
