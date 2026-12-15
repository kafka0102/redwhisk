use rusqlite::{params, Connection};

use super::completion::writeback_store::after_local_completion;
use super::github_issue_mirror::{with_scripted_forge_output, ForgeInvocation, ForgeIssueError};
use super::link_commands::{publish_issue_to_remote_on, refresh_issue_link_capabilities_on};
use super::link_commands_tests::{seed_issue, seed_origin_link, seed_project_and_source, setup_db};
use super::outbox_tracker::resolve_tracker_port_for_link;
use super::outbox_worker::{
    drain_outbox_once, drain_outbox_with_startup_recovery, OutboxWorkerHandle,
};
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::issue_completion::CloseoutAction;
use crate::types::issue_detail::{PublishIssueToRemoteInput, RefreshIssueLinkCapabilitiesInput};

fn has_flag_value(args: &[String], flag: &str, value: &str) -> bool {
    args.windows(2)
        .any(|pair| pair[0] == flag && pair[1] == value)
}

fn publish_and_drain(
    conn: &Connection,
    worker: &OutboxWorkerHandle,
    input: PublishIssueToRemoteInput,
    now: i64,
    outputs: Vec<Result<String, ForgeIssueError>>,
) -> Vec<ForgeInvocation> {
    publish_issue_to_remote_on(conn, worker, input).expect("publish");
    let (drain, calls) = with_scripted_forge_output(outputs, || {
        drain_outbox_once(conn, now, |l| resolve_tracker_port_for_link(conn, l))
    });
    assert_eq!(drain.expect("drain").sent, 1);
    calls
}

#[test]
fn publish_issue_to_remote_forwards_assignees_to_github_and_gitlab_cli_args() {
    let conn = setup_db();
    let (project_id, gh_source_id) = seed_project_and_source(&conn, true, true);
    conn.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, enabled,
            writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment, created_at, updated_at
         ) VALUES (?1, 'gitlab', 'gitlab.com', 'acme/redwhisk', 1, 1, 1, 1, 1, 1)",
        params![project_id],
    )
    .expect("gitlab source");
    let gl_source_id = conn.last_insert_rowid();
    let worker = OutboxWorkerHandle::new();
    let now = super::time::current_epoch_millis().expect("now") + 1_000;

    let gh_calls = publish_and_drain(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id: seed_issue(&conn, project_id, "backlog", "Pub GH", "body"),
            source_id: gh_source_id,
            title: "Pub GH".into(),
            body: "body".into(),
            assignees: vec!["alice".into(), "bob".into(), "   ".into()],
            labels: vec!["bug".into()],
            backfill_progress_card: false,
        },
        now,
        vec![
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok("[]".into()),
            Ok("https://github.com/acme/redwhisk/issues/310\n".into()),
            Ok(r#"{"id":"I_310","number":310,"title":"Pub GH","body":"body","state":"OPEN","url":"https://github.com/acme/redwhisk/issues/310","author":{"login":"octocat"},"assignees":[{"login":"alice"},{"login":"bob"}],"labels":[{"name":"bug"}],"updatedAt":"2026-01-01T00:00:00Z"}"#.into()),
        ],
    );
    let gh_create = gh_calls
        .iter()
        .find(|c| c.program == "gh" && c.args.starts_with(&["issue".into(), "create".into()]))
        .expect("gh issue create call");
    assert!(has_flag_value(&gh_create.args, "--assignee", "alice"));
    assert!(has_flag_value(&gh_create.args, "--assignee", "bob"));
    assert_eq!(
        gh_create
            .args
            .iter()
            .filter(|a| a.as_str() == "--assignee")
            .count(),
        2
    );

    let gl_calls = publish_and_drain(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id: seed_issue(&conn, project_id, "backlog", "Pub GL", "body"),
            source_id: gl_source_id,
            title: "Pub GL".into(),
            body: "body".into(),
            assignees: vec!["carol".into()],
            labels: vec![],
            backfill_progress_card: false,
        },
        now + 1,
        vec![
            Ok(r#"{"permissions":{"project_access":{"access_level":30}}}"#.into()),
            Ok("[]".into()),
            Ok("https://gitlab.com/acme/redwhisk/-/issues/311\n".into()),
            Ok(r#"{"id":3110,"iid":311,"title":"Pub GL","description":"body","state":"opened","web_url":"https://gitlab.com/acme/redwhisk/-/issues/311","author":{"username":"octocat"},"assignees":[{"username":"carol"}],"labels":[],"updated_at":"2026-01-01T00:00:00Z"}"#.into()),
        ],
    );
    let gl_create = gl_calls
        .iter()
        .find(|c| c.program == "glab" && c.args.starts_with(&["issue".into(), "create".into()]))
        .expect("glab issue create call");
    assert!(has_flag_value(&gl_create.args, "--assignee", "carol"));

    let empty_calls = publish_and_drain(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id: seed_issue(&conn, project_id, "backlog", "Pub Empty", "body"),
            source_id: gh_source_id,
            title: "Pub Empty".into(),
            body: "body".into(),
            assignees: vec![],
            labels: vec![],
            backfill_progress_card: false,
        },
        now + 2,
        vec![
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok("[]".into()),
            Ok("https://github.com/acme/redwhisk/issues/312\n".into()),
            Ok(r#"{"id":"I_312","number":312,"title":"Pub Empty","body":"body","state":"OPEN","url":"https://github.com/acme/redwhisk/issues/312","author":{"login":"octocat"},"assignees":[],"labels":[],"updatedAt":"2026-01-01T00:00:00Z"}"#.into()),
        ],
    );
    let empty_create = empty_calls
        .iter()
        .find(|c| c.program == "gh" && c.args.starts_with(&["issue".into(), "create".into()]))
        .expect("empty create call");
    assert!(!empty_create.args.iter().any(|a| a == "--assignee"));
}

#[test]
fn forbidden_writeback_pauses_sending_item_and_capability_refresh_resumes_immediately() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(&conn, project_id, "completed", "Fix 403", "body");
    let link_id = seed_origin_link(&conn, project_id, issue_id, 403);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Done summary', 'progress', 30, 30)",
        params![issue_id],
    )
    .expect("summary");

    after_local_completion(
        &conn,
        issue_id,
        "/tmp/app",
        None,
        Some(CloseoutAction::MergeToBase),
    )
    .expect("enqueue writeback");

    let now = super::time::current_epoch_millis().expect("now") + 1_000;
    let (first_drain, _) = with_scripted_forge_output(
        vec![
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Err(ForgeIssueError::Forbidden),
        ],
        || drain_outbox_once(&conn, now, |l| resolve_tracker_port_for_link(&conn, l)),
    );
    assert_eq!(first_drain.expect("403 drain").paused_read_only, 1);

    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .expect("find")
        .expect("link");
    assert_eq!(link.sync_status, "read_only");
    let items_after_403 = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("list");
    assert_eq!(items_after_403.len(), 2);
    assert!(items_after_403
        .iter()
        .all(|item| item.status == "paused_read_only"));

    let worker = OutboxWorkerHandle::new();
    let (refreshed, _) = with_scripted_forge_output(
        vec![Ok(r#"{"permissions":{"push":true,"triage":true}}"#.into())],
        || {
            refresh_issue_link_capabilities_on(
                &conn,
                &worker,
                RefreshIssueLinkCapabilitiesInput {
                    project_id,
                    issue_id,
                    link_id,
                },
            )
        },
    );
    assert_eq!(refreshed.expect("refresh").sync_status, "synced");

    let (resumed_drain, _) = with_scripted_forge_output(
        vec![
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok(String::new()),
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok(r#"{"id":88,"updated_at":"2026-01-01T00:00:00Z"}"#.into()),
        ],
        || drain_outbox_once(&conn, now + 5, |l| resolve_tracker_port_for_link(&conn, l)),
    );
    let summary = resumed_drain.expect("immediate drain");
    assert_eq!(summary.sent, 2);
    assert_eq!(summary.failed, 0);
    let final_items = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("final list");
    assert!(final_items.iter().all(|item| item.status == "sent"));
}

#[test]
fn publish_crash_recovery_claims_by_token_without_duplicate_create_and_backfills_progress() {
    let conn = setup_db();
    let (project_id, source_id) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(&conn, project_id, "running", "Crash test", "Local details");
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Progress card body', 'progress', 40, 40)",
        params![issue_id],
    )
    .expect("progress comment");

    let worker = OutboxWorkerHandle::new();
    let link = publish_issue_to_remote_on(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id,
            source_id,
            title: "Crash test".into(),
            body: "Local details".into(),
            assignees: vec!["octocat".into()],
            labels: vec![],
            backfill_progress_card: true,
        },
    )
    .expect("publish");

    let client_token: String = conn
        .query_row(
            "SELECT client_token FROM issue_links WHERE id = ?1",
            params![link.id],
            |r| r.get(0),
        )
        .expect("client token");

    let outbox = IssueOutboxRepository::new(&conn);
    let items = outbox.list_for_issue(issue_id).expect("items");
    let create_item = items
        .iter()
        .find(|item| item.op == "create_issue")
        .expect("create_issue item");
    outbox
        .mark_sending(create_item.id, 5_000)
        .expect("mark sending");

    let found_json = format!(
        r#"[{{"id":"I_456","number":456,"title":"Crash test","body":"Local details\n\n<!-- redwhisk:client_token={client_token} -->","state":"OPEN","url":"https://github.com/acme/redwhisk/issues/456","author":{{"login":"octocat"}},"assignees":[{{"login":"octocat"}}],"labels":[],"updatedAt":"2026-01-01T00:00:00Z"}}]"#
    );
    let now = super::time::current_epoch_millis().expect("now") + 1_000;
    let (drain_res, invocations) = with_scripted_forge_output(
        vec![
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok(found_json),
            Ok(r#"{"permissions":{"push":true}}"#.into()),
            Ok(r#"{"id":777,"updated_at":"2026-01-01T00:00:00Z"}"#.into()),
        ],
        || {
            drain_outbox_with_startup_recovery(&conn, now, |l| {
                resolve_tracker_port_for_link(&conn, l)
            })
        },
    );
    let summary = drain_res.expect("recovery drain");
    assert_eq!(summary.sent, 2);
    assert_eq!(summary.failed, 0);
    assert!(!invocations
        .iter()
        .any(|c| c.args.starts_with(&["issue".into(), "create".into()])));
    assert!(invocations
        .iter()
        .any(|c| c.args.starts_with(&["issue".into(), "list".into()])));
    assert!(invocations.iter().any(|c| {
        c.args
            .iter()
            .any(|a| a == "repos/acme/redwhisk/issues/456/comments")
            && c.args.iter().any(|a| a == "body=Progress card body")
    }));

    let updated = IssueLinkRepository::new(&conn)
        .find_by_id(link.id)
        .expect("find")
        .expect("link");
    assert_eq!(updated.sync_status, "synced");
    assert_eq!(updated.external_number, Some(456));
    assert_eq!(
        updated.external_url,
        "https://github.com/acme/redwhisk/issues/456"
    );
    assert!(outbox
        .list_for_issue(issue_id)
        .expect("final items")
        .iter()
        .all(|item| item.status == "sent"));
}
