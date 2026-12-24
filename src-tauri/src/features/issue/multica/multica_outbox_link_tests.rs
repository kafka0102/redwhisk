use rusqlite::params;

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::features::issue::github_issue_mirror::{
    FixedForge, ForgeIssueError, RemoteIssue, RemoteIssueState,
};
use crate::features::issue::link_existing_service::link_existing_remote_issue_on_with_secrets;
use crate::features::issue::link_publish_service::preview_publish_issue_to_remote_on;
use crate::features::issue::multica::MulticaTrackerClient;
use crate::features::issue::outbox_ops::{execute_outbox_item, link_issue_ref, ItemOutcome};
use crate::features::issue::outbox_tracker::{
    claim_created_remote_issue, resolve_tracker_port_for_link_with_secrets,
};
use crate::secret_store::InMemorySecretStore;
use crate::types::issue_detail::{LinkExistingRemoteIssueInput, PreviewPublishIssueInput};

use super::multica_sync_tests::{seed_multica_source, seed_project, setup_db, spawn_mock_server};

#[test]
fn outbox_multica_link_ref_set_parent_pin_progress_and_unmapped_state_work() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![
        (
            201,
            r#"{"id":"cm-99","revision":1,"updated_at":"2026-12-15T03:00:00Z"}"#.into(),
        ),
        (200, r#"{"ok":true}"#.into()),
        (
            200,
            r#"{"id":"uuid-child","parent_issue_id":"uuid-parent","stage":2}"#.into(),
        ),
        (200, r#"{"id":"uuid-child","status":"in_progress"}"#.into()),
        (200, r#"{"id":"uuid-child","status":"triage"}"#.into()),
    ]);
    seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat_2"));
    conn.execute(
        "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
         VALUES (?1, 1, 'Child', 'body', 'running', 'local', 1, 1, 1, 0)",
        params![project_id],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, created_at, updated_at)
         VALUES (?1, ?2, 'multica', ?3, 'ws-1/proj-1', 'uuid-child', NULL, 'uuid-child', ?4, 'published', 1, 1)",
        params![issue_id, project_id, base_url.trim_start_matches("http://"), format!("{base_url}/issues/uuid-child")],
    )
    .expect("link");
    let link_id = conn.last_insert_rowid();
    let mut link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .expect("find")
        .expect("link");
    assert_eq!(link_issue_ref(&link).as_deref(), Ok("uuid-child"));
    link.external_number = Some(42);
    assert_eq!(link_issue_ref(&link).as_deref(), Ok("42"));
    link.external_number = None;
    link.external_id = String::new();
    assert_eq!(link_issue_ref(&link), Err(ForgeIssueError::Unparseable));

    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .expect("find")
        .expect("link");
    let remote = RemoteIssue {
        external_id: "uuid-child".into(),
        number: 0,
        title: "Child".into(),
        body: "body".into(),
        state: RemoteIssueState::Open,
        is_pull_request: false,
        url: format!("{base_url}/issues/uuid-child"),
        author_login: None,
        assignees: vec![],
        remote_assignee: None,
        labels: vec![],
        created_at: 0,
        updated_at: 100,
    };
    claim_created_remote_issue(&conn, &link, &remote, 200).expect("claim");
    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .expect("find")
        .expect("link");
    assert_eq!(
        (link.external_number, link.external_key.as_str()),
        (None, "uuid-child")
    );

    let port = resolve_tracker_port_for_link_with_secrets(&conn, &link, &secrets).expect("port");
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, '<!-- redwhisk:progress run=1 v=1 -->\nStep 1', 'progress', 1, 1)",
        params![issue_id],
    )
    .expect("comment");
    let cid = conn.last_insert_rowid();
    let outbox = IssueOutboxRepository::new(&conn);
    for (op, payload, idem, ck) in [
        ("post_comment", serde_json::json!({"commentId": cid, "body": "<!-- redwhisk:progress run=1 v=1 -->\nStep 1"}).to_string(), "k1", Some("progress_card:1")),
        ("set_parent", serde_json::json!({"parentIssueRef": "uuid-parent", "stage": 2}).to_string(), "k2", None),
        ("set_state", serde_json::json!({"localStatus": "running"}).to_string(), "k3", None),
        ("set_state", serde_json::json!({"localStatus": "blocked"}).to_string(), "k4", None),
        ("set_state", serde_json::json!({"localStatus": "planning"}).to_string(), "k5", None),
    ] {
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id,
                link_id,
                op,
                payload_json: &payload,
                idempotency_key: idem,
                coalesce_key: ck,
                next_attempt_at: 1,
                now: 1,
            })
            .expect("enqueue");
    }
    for item in outbox.list_for_issue(issue_id).expect("list") {
        let out = execute_outbox_item(&conn, &link, &item, &port, 300).expect("exec");
        assert_eq!(out, ItemOutcome::Sent);
    }
    let reqs = handle.join().expect("reqs");
    assert!(reqs[0].1.contains("RedWhisk 同步汇报"));
    assert!(reqs[1].0.starts_with("POST /api/comments/cm-99/pin "));
    assert!(reqs[2].1.contains("uuid-parent"));
    assert!(reqs[3].1.contains("\"in_progress\""));
    assert!(reqs[4].1.contains("\"triage\""));
}

#[test]
fn multica_link_existing_and_publish_preview_work() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![
        (200, r#"{"id":"uuid-7","identifier":"MUL-7","title":"Linked","description":"Body","status":"todo","updated_at":"2026-12-15T04:00:00Z"}"#.into()),
        (200, r#"{"items":[],"has_next":false}"#.into()),
    ]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat_3"));
    conn.execute(
        "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
         VALUES (?1, 1, 'Local', 'Desc', 'backlog', 'local', 1, 1, 1, 0)",
        params![project_id],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();

    let preview = preview_publish_issue_to_remote_on(
        &conn,
        PreviewPublishIssueInput {
            project_id,
            issue_id,
            source_id,
        },
    )
    .expect("preview");
    assert!(preview.assignees.is_empty());

    let mismatch = link_existing_remote_issue_on_with_secrets(
        &conn,
        LinkExistingRemoteIssueInput {
            project_id,
            issue_id,
            source_id,
            remote_ref_or_url: "https://other.multica.dev/issues/MUL-7".into(),
            conflict_strategy: "pull".into(),
        },
        &secrets,
    )
    .expect_err("mismatch host must fail");
    assert_eq!(mismatch.reason.as_deref(), Some("issueLinkTargetMismatch"));

    let link = link_existing_remote_issue_on_with_secrets(
        &conn,
        LinkExistingRemoteIssueInput {
            project_id,
            issue_id,
            source_id,
            remote_ref_or_url: format!("{base_url}/issues/MUL-7"),
            conflict_strategy: "pull".into(),
        },
        &secrets,
    )
    .expect("link existing");
    assert_eq!(link.external_key, "MUL-7");
    let _ = handle.join();
}

#[test]
fn outbox_set_parent_skips_when_unsupported_and_rejects_missing_parent_ref() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    seed_multica_source(
        &conn,
        project_id,
        "http://127.0.0.1:1",
        &secrets,
        Some("tok"),
    );
    conn.execute(
        "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
         VALUES (?1, 1, 'Child', 'body', 'backlog', 'local', 1, 1, 1, 0)",
        params![project_id],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_key, external_url, role, created_at, updated_at)
         VALUES (?1, ?2, 'multica', '127.0.0.1:1', 'ws-1/proj-1', 'uuid-c', 'MUL-1', 'http://127.0.0.1:1/issues/uuid-c', 'published', 1, 1)",
        params![issue_id, project_id],
    )
    .expect("link");
    let link = IssueLinkRepository::new(&conn)
        .find_by_id(conn.last_insert_rowid())
        .expect("find")
        .expect("link");
    let outbox = IssueOutboxRepository::new(&conn);
    let skip_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id,
            link_id: link.id,
            op: "set_parent",
            payload_json: r#"{"parentIssueRef":"uuid-p","stage":2}"#,
            idempotency_key: "sp-skip",
            coalesce_key: None,
            next_attempt_at: 1,
            now: 1,
        })
        .expect("enqueue skip")
        .expect("skip id");
    let bad_id = outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id,
            link_id: link.id,
            op: "set_parent",
            payload_json: r#"{"stage":2}"#,
            idempotency_key: "sp-bad",
            coalesce_key: None,
            next_attempt_at: 1,
            now: 1,
        })
        .expect("enqueue bad")
        .expect("bad id");
    let items = outbox.list_for_issue(issue_id).expect("list");
    let skip_item = items.iter().find(|i| i.id == skip_id).expect("skip item");
    let bad_item = items.iter().find(|i| i.id == bad_id).expect("bad item");

    assert_eq!(
        execute_outbox_item(&conn, &link, skip_item, &FixedForge::new(vec![]), 100).expect("skip"),
        ItemOutcome::Sent
    );
    let multica =
        MulticaTrackerClient::new("http://127.0.0.1:1", "tok", None, None).expect("client");
    assert_eq!(
        execute_outbox_item(&conn, &link, bad_item, &multica, 200).expect("bad"),
        ItemOutcome::Failed
    );
    let refreshed = outbox.list_for_issue(issue_id).expect("relist");
    let bad_after = refreshed
        .iter()
        .find(|i| i.id == bad_id)
        .expect("bad after");
    assert_eq!(bad_after.last_error.as_deref(), Some("unparseable"));
}
