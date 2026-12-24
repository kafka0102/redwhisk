use std::sync::{Arc, Mutex};

use rusqlite::Connection;
use tempfile::TempDir;

use crate::db::connection::DatabaseConfig;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};

use super::github_issue_mirror::{
    ForgeIssueError, RemoteIssue, RemoteIssueState, RemoteTargetState, TrackerCapabilities,
};
use super::outbox_worker::{drain_outbox_in_data_dir, drain_outbox_once};
use super::outbox_worker_tests::{seed_conn, seed_link, MockTracker, MockTrackerState};

#[test]
fn forbidden_and_read_only_caps_pause_queue_while_offline_backs_off() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let l_ro = seed_link(&conn, "acme/ro", Some(1), "synced", None);
    let l_403 = seed_link(&conn, "acme/403", Some(2), "synced", None);
    let l_off = seed_link(&conn, "acme/off", Some(3), "synced", None);
    let l_noedit = seed_link(&conn, "acme/noedit", Some(4), "synced", None);
    conn.execute("INSERT INTO issue_comments (id, issue_id, body, kind, created_at, updated_at) VALUES (60, 10, 'c', 'progress', 10, 10)", []).expect("comment");

    let outbox = IssueOutboxRepository::new(&conn);
    for (idx, lid) in [l_ro, l_403, l_off].into_iter().enumerate() {
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: 10,
                link_id: lid,
                op: "post_comment",
                payload_json: "{\"body\":\"hi\"}",
                idempotency_key: &format!("m-{idx}"),
                coalesce_key: None,
                next_attempt_at: 100,
                now: 100,
            })
            .unwrap();
    }
    outbox
        .upsert_comment_remote_post(60, l_noedit, "rc-60", "h", None, 10)
        .unwrap();
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: l_noedit,
            op: "edit_comment",
            payload_json: "{\"commentId\":60,\"body\":\"append-me\"}",
            idempotency_key: "m-noedit",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();

    let s_ro = Arc::new(Mutex::new(MockTrackerState {
        caps: Some(Ok(TrackerCapabilities {
            can_write: false,
            ..MockTracker::default_caps()
        })),
        ..Default::default()
    }));
    let s_403 = Arc::new(Mutex::new(MockTrackerState {
        post_results: vec![Err(ForgeIssueError::Forbidden)],
        ..Default::default()
    }));
    let s_off = Arc::new(Mutex::new(MockTrackerState {
        post_results: vec![Err(ForgeIssueError::Offline)],
        ..Default::default()
    }));
    let s_noedit = Arc::new(Mutex::new(MockTrackerState {
        caps: Some(Ok(TrackerCapabilities {
            can_edit_comment: false,
            ..MockTracker::default_caps()
        })),
        ..Default::default()
    }));

    drain_outbox_once(&conn, 100, |link| {
        let st = match link.id {
            id if id == l_ro => s_ro.clone(),
            id if id == l_403 => s_403.clone(),
            id if id == l_off => s_off.clone(),
            _ => s_noedit.clone(),
        };
        Ok(MockTracker::new(link.id, st))
    })
    .expect("drain");

    let link_repo = IssueLinkRepository::new(&conn);
    assert_eq!(
        link_repo.find_by_id(l_ro).unwrap().unwrap().sync_status,
        "read_only"
    );
    assert_eq!(
        link_repo.find_by_id(l_403).unwrap().unwrap().sync_status,
        "read_only"
    );
    assert_eq!(
        link_repo.find_by_id(l_off).unwrap().unwrap().sync_status,
        "synced"
    );
    assert!(s_ro.lock().unwrap().post_calls.is_empty());
    assert_eq!(
        s_noedit.lock().unwrap().post_calls,
        vec![(4, "append-me".to_string())]
    );

    let off_item = outbox
        .list_for_issue(10)
        .unwrap()
        .into_iter()
        .find(|i| i.link_id == l_off)
        .unwrap();
    assert_eq!(off_item.status, "failed");
    assert_eq!(off_item.attempts, 1);
    assert_eq!(off_item.next_attempt_at, 100 + 30_000);
}

#[test]
fn create_issue_retry_claims_existing_issue_via_find_issue_by_token() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let link_id = seed_link(&conn, "acme/create", None, "creating", Some("tok-abc"));
    IssueOutboxRepository::new(&conn)
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id,
            op: "create_issue",
            payload_json:
                "{\"title\":\"T\",\"body\":\"B\",\"labels\":[],\"clientToken\":\"tok-abc\"}",
            idempotency_key: "create-tok-abc",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();

    let state = Arc::new(Mutex::new(MockTrackerState {
        find_result: Some(Ok(Some(RemoteIssue {
            external_id: "GH_77".to_string(),
            number: 77,
            title: "T".to_string(),
            body: "<!-- redwhisk:client_token=tok-abc -->".to_string(),
            state: RemoteIssueState::Open,
            is_pull_request: false,
            url: "https://github.com/acme/create/issues/77".to_string(),
            author_login: None,
            assignees: Vec::new(),
            remote_assignee: None,
            labels: Vec::new(),
            created_at: 0,
            updated_at: 500,
        }))),
        ..Default::default()
    }));
    drain_outbox_once(&conn, 100, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("drain create");

    assert_eq!(
        state.lock().unwrap().find_calls,
        vec!["tok-abc".to_string()]
    );
    assert!(state.lock().unwrap().create_calls.is_empty());
    let updated = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .unwrap()
        .unwrap();
    assert_eq!(updated.sync_status, "synced");
    assert_eq!(updated.external_number, Some(77));
    assert_eq!(updated.external_id, "GH_77");

    let link_new = seed_link(&conn, "acme/new", None, "creating", Some("tok-new"));
    IssueOutboxRepository::new(&conn)
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: link_new,
            op: "create_issue",
            payload_json:
                "{\"title\":\"New\",\"body\":\"Body\",\"labels\":[],\"clientToken\":\"tok-new\"}",
            idempotency_key: "create-tok-new",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();
    let create_state = Arc::new(Mutex::new(MockTrackerState {
        find_result: Some(Ok(None)),
        create_result: Some(Ok(RemoteIssue {
            external_id: "GH_88".to_string(),
            number: 88,
            title: "New".to_string(),
            body: "Body".to_string(),
            state: RemoteIssueState::Open,
            is_pull_request: false,
            url: "https://github.com/acme/new/issues/88".to_string(),
            author_login: None,
            assignees: Vec::new(),
            remote_assignee: None,
            labels: Vec::new(),
            created_at: 0,
            updated_at: 600,
        })),
        ..Default::default()
    }));
    drain_outbox_once(&conn, 100, |link| {
        Ok(MockTracker::new(link.id, create_state.clone()))
    })
    .expect("create new");
    assert_eq!(
        create_state.lock().unwrap().create_calls,
        vec!["New".to_string()]
    );
    assert_eq!(
        IssueLinkRepository::new(&conn)
            .find_by_id(link_new)
            .unwrap()
            .unwrap()
            .external_number,
        Some(88)
    );
}

#[test]
fn set_state_and_exponential_backoff_mark_dead_at_max_attempts() {
    let conn = Connection::open_in_memory().expect("mem db");
    seed_conn(&conn);
    let l_state = seed_link(&conn, "acme/st", Some(9), "synced", None);
    let l_dead = seed_link(&conn, "acme/dead", Some(10), "synced", None);
    let outbox = IssueOutboxRepository::new(&conn);
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: l_state,
            op: "set_state",
            payload_json: "{\"targetState\":\"closed_not_planned\"}",
            idempotency_key: "st-1",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap();
    let dead_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id: 10,
            link_id: l_dead,
            op: "post_comment",
            payload_json: "{\"body\":\"x\"}",
            idempotency_key: "dead-1",
            coalesce_key: None,
            next_attempt_at: 100,
            now: 100,
        })
        .unwrap()
        .unwrap();
    for step in 0..9 {
        outbox
            .mark_failed(dead_id, "rate_limited", 100, false, 100 + step)
            .unwrap();
    }

    let st_state = Arc::new(Mutex::new(MockTrackerState::default()));
    let st_dead = Arc::new(Mutex::new(MockTrackerState {
        post_results: vec![Err(ForgeIssueError::RateLimited)],
        ..Default::default()
    }));
    let res = drain_outbox_once(&conn, 1_000, |link| {
        let st = if link.id == l_state {
            st_state.clone()
        } else {
            st_dead.clone()
        };
        Ok(MockTracker::new(link.id, st))
    })
    .expect("drain");

    assert_eq!(res.sent, 1);
    assert_eq!(res.dead, 1);
    assert_eq!(
        st_state.lock().unwrap().state_calls,
        vec![(
            9,
            RemoteTargetState::Closed {
                reason: Some("not_planned".to_string())
            }
        )]
    );
    let dead_row = outbox
        .list_for_issue(10)
        .unwrap()
        .into_iter()
        .find(|i| i.id == dead_id)
        .unwrap();
    assert_eq!(dead_row.status, "dead");
    assert_eq!(dead_row.attempts, 10);
    assert_eq!(dead_row.next_attempt_at, 1_000 + 1_800_000);
}

#[test]
fn scheduler_runs_same_link_serially_and_cross_link_at_max_two_concurrency() {
    let dir = TempDir::new().expect("tempdir");
    let db = DatabaseConfig::new(dir.path()).open().expect("open db");
    seed_conn(&db.connection);
    let l1 = seed_link(&db.connection, "acme/l1", Some(1), "synced", None);
    let l2 = seed_link(&db.connection, "acme/l2", Some(2), "synced", None);
    let l3 = seed_link(&db.connection, "acme/l3", Some(3), "synced", None);
    let outbox = IssueOutboxRepository::new(&db.connection);
    for (idx, (lid, body)) in [(l1, "a1"), (l1, "a2"), (l2, "b1"), (l3, "c1")]
        .into_iter()
        .enumerate()
    {
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: 10,
                link_id: lid,
                op: "post_comment",
                payload_json: &serde_json::json!({"body":body}).to_string(),
                idempotency_key: &format!("conc-{idx}"),
                coalesce_key: None,
                next_attempt_at: 100,
                now: 100 + idx as i64,
            })
            .unwrap();
    }
    drop(db);

    let state = Arc::new(Mutex::new(MockTrackerState {
        delay_ms: 40,
        ..Default::default()
    }));
    drain_outbox_in_data_dir(dir.path(), 100, 2, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("concurrent drain");

    let guard = state.lock().unwrap();
    assert_eq!(guard.max_active_by_link.get(&l1).copied(), Some(1));
    assert_eq!(guard.max_active_global, 2);
    let l1_bodies: Vec<String> = guard
        .post_calls
        .iter()
        .filter(|(num, _)| *num == 1)
        .map(|(_, b)| b.clone())
        .collect();
    assert_eq!(l1_bodies, vec!["a1".to_string(), "a2".to_string()]);
}
