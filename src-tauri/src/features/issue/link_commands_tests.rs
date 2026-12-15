use rusqlite::{params, Connection};

use super::github_issue_mirror::with_scripted_forge_output;
use super::link_commands::{
    link_existing_remote_issue_on, preview_publish_issue_to_remote_on, publish_issue_to_remote_on,
    push_issue_text_to_remote_on,
};
use super::outbox_worker::OutboxWorkerHandle;
use super::remote_timeline::load_issue_timeline;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::errors::CommandErrorCode;
use crate::types::issue_detail::{
    LinkExistingRemoteIssueInput, PreviewPublishIssueInput, PublishIssueToRemoteInput,
    PushIssueTextToRemoteInput,
};

pub(super) fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn
}

pub(super) fn seed_project_and_source(
    conn: &Connection,
    close_complete: bool,
    close_merge: bool,
) -> (i64, i64) {
    conn.execute(
        "INSERT INTO projects (
            name, repo_path, issue_source_mode, issue_writeback_close_on_complete,
            issue_writeback_close_on_pr_merge, issue_writeback_comment, created_at, last_opened_at
         ) VALUES ('App', '/tmp/app', 'remote', ?1, ?2, 1, 1, 1)",
        params![i64::from(close_complete), i64::from(close_merge)],
    )
    .expect("project");
    let project_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, login, cli_installed, cli_authenticated, auth_status, checked_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 'octocat', 1, 1, 'ready', 1)",
        params![project_id],
    )
    .expect("conn");
    conn.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, enabled,
            writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment, created_at, updated_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 1, ?2, ?3, 1, 1, 1)",
        params![project_id, i64::from(close_complete), i64::from(close_merge)],
    )
    .expect("source");
    (project_id, conn.last_insert_rowid())
}

pub(super) fn seed_issue(
    conn: &Connection,
    project_id: i64,
    status: &str,
    title: &str,
    body: &str,
) -> i64 {
    let number: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
         VALUES (?1, ?2, ?3, ?4, ?5, 'local', 10, 20, 20, 0)",
        params![project_id, number, title, body, status],
    )
    .expect("issue");
    conn.last_insert_rowid()
}

pub(super) fn seed_origin_link(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    number: i64,
) -> i64 {
    conn.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number,
            external_key, external_url, role, remote_lifecycle, remote_status_raw, created_at, updated_at
         ) VALUES (?1, ?2, 'github', 'github.com', 'acme/redwhisk', ?3, ?4, ?5, ?6, 'origin', 'unstarted', 'open', 10, 10)",
        params![
            issue_id, project_id, format!("ID_{number}"), number,
            format!("GH #{number}"), format!("https://github.com/acme/redwhisk/issues/{number}")
        ],
    )
    .expect("link");
    conn.last_insert_rowid()
}

#[test]
fn preview_and_publish_issue_to_remote_with_optional_progress_card() {
    let conn = setup_db();
    let (project_id, source_id) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(
        &conn,
        project_id,
        "running",
        "Publish me",
        "Check /Users/alice/secret/file.rs",
    );
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Latest card', 'progress', 40, 40)",
        params![issue_id],
    ).expect("progress");

    let preview = preview_publish_issue_to_remote_on(
        &conn,
        PreviewPublishIssueInput {
            project_id,
            issue_id,
            source_id,
        },
    )
    .expect("preview");
    assert!(!preview.body.contains("/Users/alice"));
    assert_eq!(preview.assignees, vec!["octocat".to_string()]);
    assert_eq!(
        preview_publish_issue_to_remote_on(
            &conn,
            PreviewPublishIssueInput {
                project_id,
                issue_id,
                source_id: 999_999
            }
        )
        .expect_err("missing source")
        .reason
        .as_deref(),
        Some("issueSourceNotFound")
    );

    let worker = OutboxWorkerHandle::new();
    let link = publish_issue_to_remote_on(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id,
            source_id,
            title: preview.title,
            body: preview.body,
            assignees: preview.assignees,
            labels: vec![],
            backfill_progress_card: true,
        },
    )
    .expect("publish");
    assert_eq!(
        publish_issue_to_remote_on(
            &conn,
            &worker,
            PublishIssueToRemoteInput {
                project_id,
                issue_id,
                source_id,
                title: "Dup".into(),
                body: String::new(),
                assignees: vec![],
                labels: vec![],
                backfill_progress_card: false,
            },
        )
        .expect_err("duplicate scope")
        .reason
        .as_deref(),
        Some("issueLinkAlreadyExists")
    );
    assert_eq!(link.role, "published");
    assert_eq!(link.sync_status, "creating");
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("outbox");
    assert!(items.iter().any(|i| i.op == "create_issue"));
    assert!(items.iter().any(|i| i.op == "post_comment"));

    let plain_id = seed_issue(&conn, project_id, "backlog", "Plain", "plain");
    let _ = publish_issue_to_remote_on(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id: plain_id,
            source_id,
            title: "Plain".into(),
            body: "plain".into(),
            assignees: vec![],
            labels: vec![],
            backfill_progress_card: false,
        },
    )
    .expect("publish without card");
    let plain_items = IssueOutboxRepository::new(&conn)
        .list_for_issue(plain_id)
        .expect("plain");
    assert_eq!(plain_items.len(), 1);
    assert_eq!(plain_items[0].op, "create_issue");
}

#[test]
fn link_existing_remote_issue_checks_uniqueness_strategy_and_timeline() {
    let conn = setup_db();
    let (project_id, source_id) = seed_project_and_source(&conn, true, true);
    let other = seed_issue(&conn, project_id, "backlog", "Other", "other");
    seed_origin_link(&conn, project_id, other, 77);
    let issue_id = seed_issue(&conn, project_id, "backlog", "Local title", "Local body");

    let dup = link_existing_remote_issue_on(
        &conn,
        LinkExistingRemoteIssueInput {
            project_id,
            issue_id,
            source_id,
            remote_ref_or_url: "#77".into(),
            conflict_strategy: "pull".into(),
        },
    )
    .expect_err("occupied issue must fail");
    assert_eq!(dup.code, CommandErrorCode::IssueValidationFailed);

    let view_88 = r#"{"id":"ID_88","number":88,"url":"https://github.com/acme/redwhisk/issues/88","title":"Remote Title","body":"Remote Body","state":"OPEN","updatedAt":"2026-01-01T00:00:00Z","author":{"login":"bob"},"assignees":[],"labels":[]}"#;
    let caps = r#"{"permissions":{"push":true,"triage":true}}"#;
    let comments = r#"[{"id":900,"body":"Hello remote","created_at":"2026-01-01T00:01:00Z","updated_at":"2026-01-01T00:01:00Z","user":{"login":"carol"}}]"#;
    let (res, _) = with_scripted_forge_output(
        vec![
            Ok(view_88.into()),
            Ok(caps.into()),
            Ok(comments.into()),
            Ok("[]".into()),
        ],
        || {
            link_existing_remote_issue_on(
                &conn,
                LinkExistingRemoteIssueInput {
                    project_id,
                    issue_id,
                    source_id,
                    remote_ref_or_url: "https://github.com/acme/redwhisk/issues/88".into(),
                    conflict_strategy: "pull".into(),
                },
            )
        },
    );
    let link = res.expect("link pull");
    assert_eq!(link.text_sync, "pull");
    let push_err = push_issue_text_to_remote_on(
        &conn,
        PushIssueTextToRemoteInput {
            project_id,
            issue_id,
            link_id: link.id,
            expected_rev: None,
            force_overwrite: false,
        },
    )
    .expect_err("non-manual_push must fail");
    assert_eq!(push_err.reason.as_deref(), Some("issueLinkPushNotAllowed"));

    let timeline = load_issue_timeline(&conn, issue_id).expect("timeline");
    let remote = timeline
        .entries
        .iter()
        .find(|e| e.comment_body.as_deref() == Some("Hello remote"))
        .expect("pulled");
    assert_eq!(remote.source_label.as_deref(), Some("GitHub"));
    assert_eq!(remote.comment_kind, None);
    assert_eq!(remote.run_id, None);

    let local_keep_id = seed_issue(
        &conn,
        project_id,
        "backlog",
        "Keep Local Title",
        "Keep Local Body",
    );
    let view_89 = r#"{"id":"ID_89","number":89,"url":"https://github.com/acme/redwhisk/issues/89","title":"Remote 89","body":"RBody","state":"OPEN","updatedAt":"2026-01-01T00:00:00Z","author":null,"assignees":[],"labels":[]}"#;
    let (res2, _) = with_scripted_forge_output(
        vec![
            Ok(view_89.into()),
            Ok(caps.into()),
            Ok("[]".into()),
            Ok("[]".into()),
        ],
        || {
            link_existing_remote_issue_on(
                &conn,
                LinkExistingRemoteIssueInput {
                    project_id,
                    issue_id: local_keep_id,
                    source_id,
                    remote_ref_or_url: "#89".into(),
                    conflict_strategy: "manual_push".into(),
                },
            )
        },
    );
    assert_eq!(res2.expect("manual_push").text_sync, "manual_push");
    let kept_title: String = conn
        .query_row(
            "SELECT title FROM issues WHERE id = ?1",
            params![local_keep_id],
            |r| r.get(0),
        )
        .expect("title");
    assert_eq!(kept_title, "Keep Local Title");
}
