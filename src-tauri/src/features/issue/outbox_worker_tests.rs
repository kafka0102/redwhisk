use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};
use tempfile::TempDir;

use crate::db::connection::{
    open_initialized, pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig,
};
use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::db::migrations::MigrationRunner;
use crate::local_data_service::LocalDataService;

use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, RemoteCommentPage, RemoteEventPage, RemoteIssue,
    RemotePostedComment, RemoteTargetState, TrackerCapabilities, TrackerPort,
};
use super::outbox_worker::{
    drain_outbox_in_data_dir, drain_outbox_once, requeue_sending_on_startup,
};

#[derive(Clone, Default)]
pub(super) struct MockTrackerState {
    pub caps: Option<Result<TrackerCapabilities, ForgeIssueError>>,
    pub post_results: Vec<Result<RemotePostedComment, ForgeIssueError>>,
    pub edit_results: Vec<Result<RemotePostedComment, ForgeIssueError>>,
    pub find_result: Option<Result<Option<RemoteIssue>, ForgeIssueError>>,
    pub create_result: Option<Result<RemoteIssue, ForgeIssueError>>,
    pub post_calls: Vec<(i64, String)>,
    pub edit_calls: Vec<(i64, String, String)>,
    pub create_calls: Vec<String>,
    pub find_calls: Vec<String>,
    pub state_calls: Vec<(i64, RemoteTargetState)>,
    pub delay_ms: u64,
    pub active_global: usize,
    pub max_active_global: usize,
    pub active_by_link: HashMap<i64, usize>,
    pub max_active_by_link: HashMap<i64, usize>,
}

pub(super) struct MockTracker {
    link_id: i64,
    state: Arc<Mutex<MockTrackerState>>,
}

impl MockTracker {
    pub(super) fn new(link_id: i64, state: Arc<Mutex<MockTrackerState>>) -> Self {
        Self { link_id, state }
    }

    pub(super) fn default_caps() -> TrackerCapabilities {
        TrackerCapabilities {
            can_write: true,
            can_edit_comment: true,
            can_pin_comment: false,
            supports_custom_status: false,
            supports_parent_child: false,
            max_comment_chars: 65_536,
        }
    }
}

impl TrackerPort for MockTracker {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        self.state
            .lock()
            .unwrap()
            .caps
            .clone()
            .unwrap_or_else(|| Ok(Self::default_caps()))
    }
    fn get_issue(&self, _key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::NotFound)
    }
    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        let mut guard = self.state.lock().unwrap();
        guard.find_calls.push(client_token.to_string());
        guard.find_result.clone().unwrap_or(Ok(None))
    }
    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        let mut guard = self.state.lock().unwrap();
        guard.create_calls.push(draft.title.clone());
        guard
            .create_result
            .clone()
            .unwrap_or(Err(ForgeIssueError::CommandFailed))
    }
    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        let number = issue_ref.trim().parse::<i64>().unwrap_or(0);
        self.state
            .lock()
            .unwrap()
            .state_calls
            .push((number, target_state));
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
        issue_ref: &str,
        body: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let number = issue_ref.trim().parse::<i64>().unwrap_or(0);
        let delay = {
            let mut guard = self.state.lock().unwrap();
            guard.active_global += 1;
            guard.max_active_global = guard.max_active_global.max(guard.active_global);
            let link_cur = guard.active_by_link.entry(self.link_id).or_insert(0);
            *link_cur += 1;
            let val = *link_cur;
            let link_max = guard.max_active_by_link.entry(self.link_id).or_insert(0);
            *link_max = (*link_max).max(val);
            guard.post_calls.push((number, body.to_string()));
            guard.delay_ms
        };
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        let mut guard = self.state.lock().unwrap();
        guard.active_global -= 1;
        *guard.active_by_link.get_mut(&self.link_id).unwrap() -= 1;
        if guard.post_results.is_empty() {
            Ok(RemotePostedComment {
                remote_comment_id: "rc-default".to_string(),
                remote_rev: Some("1".to_string()),
                updated_at: 100,
            })
        } else {
            guard.post_results.remove(0)
        }
    }
    fn edit_comment(
        &self,
        issue_ref: &str,
        cid: &str,
        body: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let number = issue_ref.trim().parse::<i64>().unwrap_or(0);
        let mut guard = self.state.lock().unwrap();
        guard
            .edit_calls
            .push((number, cid.to_string(), body.to_string()));
        if guard.edit_results.is_empty() {
            Ok(RemotePostedComment {
                remote_comment_id: cid.to_string(),
                remote_rev: Some("2".to_string()),
                updated_at: 200,
            })
        } else {
            guard.edit_results.remove(0)
        }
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

pub(super) fn seed_conn(conn: &Connection) {
    MigrationRunner::default().run(conn).expect("migrations");
    conn.execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', '/tmp/rw', 1, 1)", []).expect("project");
    conn.execute("INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del) VALUES (10, 1, 10, 'Worker Test', 'body', 'running', 'local', 1, 1, 0)", []).expect("issue");
}

pub(super) fn seed_link(
    conn: &Connection,
    scope: &str,
    num: Option<i64>,
    status: &str,
    tok: Option<&str>,
) -> i64 {
    IssueLinkRepository::new(conn)
        .insert(&NewIssueLink {
            issue_id: 10,
            project_id: 1,
            tracker_kind: "github",
            tracker_instance: "github.com",
            scope,
            external_id: num.map(|n| format!("ID_{n}")).as_deref().unwrap_or(""),
            external_number: num,
            external_key: &num
                .map(|n| format!("GH #{n}"))
                .unwrap_or_else(|| "GH #?".to_string()),
            external_url: "https://github.com/acme/repo/issues/1",
            role: "published",
            sync_status: status,
            client_token: tok,
            now: 10,
        })
        .expect("link")
}

#[test]
fn coalesce_merges_pending_items_and_edit_404_rebuilds_remote_post() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let link_id = seed_link(&conn, "acme/a", Some(12), "synced", None);
    conn.execute("INSERT INTO issue_comments (id, issue_id, body, kind, created_at, updated_at) VALUES (50, 10, 'latest', 'progress', 10, 10)", []).expect("comment");

    let outbox = IssueOutboxRepository::new(&conn);
    for (idx, body) in ["v1", "v2", "v3"].iter().enumerate() {
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: 10,
                link_id,
                op: "post_comment",
                payload_json: &serde_json::json!({"commentId":50,"body":body}).to_string(),
                idempotency_key: &format!("k-{idx}"),
                coalesce_key: Some("progress_card:1"),
                next_attempt_at: 10,
                now: 10 + idx as i64,
            })
            .expect("enqueue");
    }

    let state = Arc::new(Mutex::new(MockTrackerState {
        post_results: vec![Ok(RemotePostedComment {
            remote_comment_id: "rc-first".to_string(),
            remote_rev: Some("1".to_string()),
            updated_at: 100,
        })],
        ..Default::default()
    }));
    let summary = drain_outbox_once(&conn, 100, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("drain");
    assert_eq!(summary.sent, 1);
    assert_eq!(summary.coalesced, 2);
    assert_eq!(
        state.lock().unwrap().post_calls,
        vec![(12, "v3".to_string())]
    );
    assert_eq!(
        outbox
            .find_comment_remote_post(50, link_id)
            .unwrap()
            .as_deref(),
        Some("rc-first")
    );

    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "edit_comment",
            payload_json: &serde_json::json!({"commentId":50,"body":"v4"}).to_string(),
            idempotency_key: "k-edit-404",
            coalesce_key: Some("progress_card:1"),
            next_attempt_at: 100,
            now: 100,
        })
        .expect("enqueue edit");
    {
        let mut guard = state.lock().unwrap();
        guard.edit_results = vec![Err(ForgeIssueError::NotFound)];
        guard.post_results = vec![Ok(RemotePostedComment {
            remote_comment_id: "rc-rebuilt".to_string(),
            remote_rev: Some("2".to_string()),
            updated_at: 200,
        })];
    }
    drain_outbox_once(&conn, 200, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("drain rebuild");
    assert_eq!(
        outbox
            .find_comment_remote_post(50, link_id)
            .unwrap()
            .as_deref(),
        Some("rc-rebuilt")
    );
}

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn seed_outbox_status_db(dir: &Path, rows: &[(&str, i64)]) -> TestResult {
    let db = DatabaseConfig::new(dir).open()?;
    seed_conn(&db.connection);
    let link_id = seed_link(&db.connection, "acme/ro", Some(1), "synced", None);
    for (idx, (status, updated_at)) in rows.iter().enumerate() {
        let key = format!("k-{idx}");
        db.connection.execute(
            "INSERT INTO issue_sync_outbox (
                issue_id, link_id, op, payload_json, idempotency_key,
                status, attempts, next_attempt_at, created_at, updated_at
             ) VALUES (10, ?1, 'post_comment', '{\"body\":\"x\"}', ?2, ?3, 0, 100, 100, ?4)",
            params![link_id, key, status, updated_at],
        )?;
    }
    Ok(())
}

#[test]
fn requeue_stale_sending_short_circuits_on_readonly_connection() -> TestResult {
    let stale_before = 1_000_i64;
    let now = 2_000_i64;
    let cases: [(&str, &[(&str, i64)]); 4] = [
        ("empty", &[]),
        ("sent_only", &[("sent", 100)]),
        ("dead_only", &[("dead", 100)]),
        ("fresh_sending_only", &[("sending", stale_before + 1)]),
    ];
    for (label, rows) in cases {
        let dir = TempDir::new()?;
        seed_outbox_status_db(dir.path(), rows)?;
        let ro_conn = Connection::open_with_flags(
            DatabaseConfig::new(dir.path()).path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let requeued =
            IssueOutboxRepository::new(&ro_conn).requeue_stale_sending(stale_before, now);
        assert_eq!(
            requeued?, 0,
            "case `{label}` must short-circuit with Ok(0) on readonly conn"
        );
    }
    Ok(())
}

#[test]
fn requeue_stale_sending_requeues_expired_and_boundary_rows() -> TestResult {
    let stale_before = 1_000_i64;
    let now = 2_000_i64;
    let dir = TempDir::new()?;
    seed_outbox_status_db(
        dir.path(),
        &[
            ("sending", stale_before),
            ("sending", stale_before + 1),
            ("sent", 100),
            ("dead", 100),
        ],
    )?;
    let db = DatabaseConfig::new(dir.path()).open()?;
    let requeued =
        IssueOutboxRepository::new(&db.connection).requeue_stale_sending(stale_before, now)?;
    assert_eq!(requeued, 1);

    let items = IssueOutboxRepository::new(&db.connection).list_for_issue(10)?;
    assert_eq!(items[0].status, "pending");
    assert_eq!(items[0].next_attempt_at, now);
    assert_eq!(items[0].updated_at, now);
    assert_eq!(items[1].status, "sending");
    assert_eq!(items[2].status, "sent");
    assert_eq!(items[3].status, "dead");
    Ok(())
}

fn pool_tuple(dir: &Path) -> (usize, usize, usize) {
    let s = pool_stats_for_dir(dir);
    (s.cold_opens, s.pool_hits, s.returns)
}

fn seed_initialized_issue_dir(dir: &Path) -> TestResult {
    LocalDataService::new().initialize(dir)?;
    let db = DatabaseConfig::new(dir).open()?;
    db.connection.execute_batch(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'P', '/tmp/p', 1, 1);
         INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del) VALUES (10, 1, 10, 'Pool', 'b', 'running', 'local', 1, 1, 0);",
    )?;
    Ok(())
}

fn seed_due_comment(conn: &Connection, link_id: i64, key: &str, now: i64) -> TestResult<i64> {
    let inserted = IssueOutboxRepository::new(conn).enqueue_idempotent(&NewOutboxItem {
        issue_id: 10,
        link_id,
        op: "post_comment",
        payload_json: "{\"body\":\"pool\"}",
        idempotency_key: key,
        coalesce_key: None,
        next_attempt_at: now,
        now,
    })?;
    inserted.ok_or_else(|| "expected inserted outbox item".into())
}

#[test]
fn drain_outbox_in_data_dir_reuses_pooled_connections() -> TestResult {
    let dir = TempDir::new()?;
    seed_initialized_issue_dir(dir.path())?;
    let db = DatabaseConfig::new(dir.path()).open()?;
    let link_a = seed_link(&db.connection, "acme/a", Some(1), "synced", None);
    let link_b = seed_link(&db.connection, "acme/b", Some(2), "synced", None);
    drop(db);

    let state = Arc::new(Mutex::new(MockTrackerState::default()));
    let drain = || {
        drain_outbox_in_data_dir(dir.path(), 100, 2, |link| {
            Ok(MockTracker::new(link.id, state.clone()))
        })
        .map_err(|err| format!("{err:?}"))
    };
    reset_pool_stats_for_dir(dir.path());
    drain()?;
    assert_eq!(pool_tuple(dir.path()), (1, 0, 1));
    reset_pool_stats_for_dir(dir.path());
    drain()?;
    assert_eq!(pool_tuple(dir.path()), (0, 1, 1));

    let db = DatabaseConfig::new(dir.path()).open()?;
    seed_due_comment(&db.connection, link_a, "p-a1", 100)?;
    seed_due_comment(&db.connection, link_b, "p-b1", 100)?;
    drop(db);
    drain()?;

    let db = DatabaseConfig::new(dir.path()).open()?;
    seed_due_comment(&db.connection, link_a, "p-a2", 100)?;
    seed_due_comment(&db.connection, link_b, "p-b2", 100)?;
    drop(db);
    reset_pool_stats_for_dir(dir.path());
    assert_eq!(drain()?.sent, 2);
    assert_eq!(pool_tuple(dir.path()), (0, 3, 3));
    let before_repeat = pool_stats_for_dir(dir.path());
    drain()?;
    drain()?;
    let after_repeat = pool_stats_for_dir(dir.path());
    assert_eq!(after_repeat.cold_opens, before_repeat.cold_opens);
    assert_eq!(after_repeat.pool_hits, before_repeat.pool_hits + 2);
    Ok(())
}

#[test]
fn requeue_sending_on_startup_reuses_pooled_connection() -> TestResult {
    let dir = TempDir::new()?;
    seed_initialized_issue_dir(dir.path())?;
    let db = DatabaseConfig::new(dir.path()).open()?;
    let link_id = seed_link(&db.connection, "acme/s", Some(1), "synced", None);
    let item_id = seed_due_comment(&db.connection, link_id, "s-1", 50)?;
    IssueOutboxRepository::new(&db.connection).mark_sending(item_id, 50)?;
    drop(db);

    drop(open_initialized(&DatabaseConfig::new(dir.path()))?);
    reset_pool_stats_for_dir(dir.path());
    requeue_sending_on_startup(dir.path(), 200);
    assert_eq!(pool_tuple(dir.path()), (0, 1, 1));

    let db = DatabaseConfig::new(dir.path()).open()?;
    let items = IssueOutboxRepository::new(&db.connection).list_for_issue(10)?;
    assert_eq!(items[0].status, "pending");
    assert_eq!(items[0].next_attempt_at, 200);
    Ok(())
}
