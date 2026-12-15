use std::path::PathBuf;

use rusqlite::params;
use serde_json::json;

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::types::issue::{CreateIssueInput, IssueStatus};
use crate::types::issue_completion::CloseoutAction;

use super::completion::merge_writeback::write_back_merged_change_request_from_repo;
use super::completion::writeback_store::after_local_completion;
use super::github_issue_mirror::{
    sync_connected_issues, with_captured_forge_invocations, with_scripted_forge_output,
};
use super::link_commands_tests::{seed_issue, seed_origin_link, seed_project_and_source, setup_db};
use super::service::IssueService;
use super::t09_e2e_fixtures::{drain_scripted, gh_caps, now_ms, posted_json};

#[test]
fn scenario_7_completion_pr_merge_writeback_cancelled_orthogonality_and_local_create() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, false);
    let base_now = now_ms();

    // 1. Local completion writeback closes remote + posts summary via Outbox.
    let done_id = seed_issue(&conn, project_id, "completed", "Done local", "body");
    let done_link = seed_origin_link(&conn, project_id, done_id, 501);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at)
         VALUES (?1, 'Completed delivery summary', 'delivery', 30, 30)",
        params![done_id],
    )
    .unwrap();
    after_local_completion(
        &conn,
        done_id,
        "/tmp",
        None,
        Some(CloseoutAction::MergeToBase),
    )
    .expect("enqueue completion writeback");
    let (done_sum, done_calls) = drain_scripted(
        &conn,
        base_now + 1_000,
        vec![
            Ok(gh_caps(true)),
            Ok(String::new()),
            Ok(gh_caps(true)),
            Ok(posted_json("9501", "2026-01-01T00:01:00Z")),
        ],
    );
    assert_eq!(done_sum.sent, 2);
    assert!(done_calls
        .iter()
        .any(|c| c.args == vec!["issue", "close", "501", "--reason", "completed"]));
    assert_eq!(
        IssueLinkRepository::new(&conn)
            .find_by_id(done_link)
            .unwrap()
            .unwrap()
            .remote_lifecycle,
        "closed"
    );
    let legacy_state: String = conn
        .query_row(
            "SELECT remote_state FROM issue_external_refs WHERE issue_id = ?1",
            params![done_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(legacy_state, "closed");

    // 2. PR merge writeback respects issue_writeback_close_on_pr_merge = 0 then = 1.
    let pr_no_close_id = seed_issue(&conn, project_id, "completed", "PR keep open", "body");
    let pr_no_close_link = seed_origin_link(&conn, project_id, pr_no_close_id, 502);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at)
         VALUES (?1, 'PR merge summary', 'delivery', 30, 30)",
        params![pr_no_close_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO change_requests (
            project_id, provider, host, repo, external_id, number, url, title,
            state, source_branch, target_branch, remote_updated_at, synced_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 'pr-1', 1,
          'https://github.com/acme/redwhisk/pull/1', 'PR 1', 'merged', 'feat', 'main', 30, 30)",
        params![project_id],
    )
    .unwrap();
    let cr1 = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO change_request_issue_links (change_request_id, issue_id, link_kind, created_at)
         VALUES (?1, ?2, 'closing', 1)",
        params![cr1, pr_no_close_id],
    )
    .unwrap();
    write_back_merged_change_request_from_repo(&conn, cr1).expect("pr merge no close");
    let (pr1_sum, pr1_calls) = drain_scripted(
        &conn,
        base_now + 2_000,
        vec![
            Ok(gh_caps(true)),
            Ok(posted_json("9502", "2026-01-01T00:02:00Z")),
        ],
    );
    assert_eq!(pr1_sum.sent, 1);
    assert!(!pr1_calls
        .iter()
        .any(|c| c.args.starts_with(&["issue".into(), "close".into()])));
    assert_eq!(
        IssueLinkRepository::new(&conn)
            .find_by_id(pr_no_close_link)
            .unwrap()
            .unwrap()
            .remote_lifecycle,
        "unstarted"
    );

    conn.execute(
        "UPDATE projects SET issue_writeback_close_on_pr_merge = 1 WHERE id = ?1",
        params![project_id],
    )
    .unwrap();
    let pr_close_id = seed_issue(&conn, project_id, "completed", "PR close", "body");
    let pr_close_link = seed_origin_link(&conn, project_id, pr_close_id, 503);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at)
         VALUES (?1, 'PR close summary', 'delivery', 30, 30)",
        params![pr_close_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO change_requests (
            project_id, provider, host, repo, external_id, number, url, title,
            state, source_branch, target_branch, remote_updated_at, synced_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 'pr-2', 2,
          'https://github.com/acme/redwhisk/pull/2', 'PR 2', 'merged', 'feat2', 'main', 30, 30)",
        params![project_id],
    )
    .unwrap();
    let cr2 = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO change_request_issue_links (change_request_id, issue_id, link_kind, created_at)
         VALUES (?1, ?2, 'closing', 1)",
        params![cr2, pr_close_id],
    )
    .unwrap();
    write_back_merged_change_request_from_repo(&conn, cr2).expect("pr merge close");
    let (pr2_sum, pr2_calls) = drain_scripted(
        &conn,
        base_now + 3_000,
        vec![
            Ok(gh_caps(true)),
            Ok(String::new()),
            Ok(gh_caps(true)),
            Ok(posted_json("9503", "2026-01-01T00:03:00Z")),
        ],
    );
    assert_eq!(pr2_sum.sent, 2);
    assert!(pr2_calls
        .iter()
        .any(|c| c.args == vec!["issue", "close", "503", "--reason", "completed"]));
    assert_eq!(
        IssueLinkRepository::new(&conn)
            .find_by_id(pr_close_link)
            .unwrap()
            .unwrap()
            .remote_lifecycle,
        "closed"
    );

    // 3. Cancelled issues stay cancelled across remote open & closed sync.
    conn.execute(
        "UPDATE projects SET issue_sync_scope = 'all', issue_sync_enabled = 1 WHERE id = ?1",
        params![project_id],
    )
    .unwrap();
    let cancel_open = seed_issue(&conn, project_id, "cancelled", "Cancel open", "b");
    let cancel_closed = seed_issue(&conn, project_id, "cancelled", "Cancel closed", "b");
    seed_origin_link(&conn, project_id, cancel_open, 601);
    seed_origin_link(&conn, project_id, cancel_closed, 602);
    conn.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_updated_at, synced_at, sync_status
         ) VALUES
         (?1, ?3, 'github', 'github.com', 'acme/redwhisk', 'ID_601', 601, 'https://github.com/acme/redwhisk/issues/601', 'open', 10, 10, 'synced'),
         (?2, ?3, 'github', 'github.com', 'acme/redwhisk', 'ID_602', 602, 'https://github.com/acme/redwhisk/issues/602', 'open', 10, 10, 'synced')",
        params![cancel_open, cancel_closed, project_id],
    )
    .unwrap();
    let sync_list = json!([
        {
            "id": "ID_601", "number": 601, "title": "Cancel open", "body": "b",
            "state": "OPEN", "url": "https://github.com/acme/redwhisk/issues/601",
            "labels": [], "assignees": [], "updatedAt": "2026-02-01T00:00:00Z"
        },
        {
            "id": "ID_602", "number": 602, "title": "Cancel closed", "body": "b",
            "state": "CLOSED", "url": "https://github.com/acme/redwhisk/issues/602",
            "labels": [], "assignees": [], "updatedAt": "2026-02-01T00:00:00Z"
        }
    ])
    .to_string();
    let (sync_res, _) = with_scripted_forge_output(
        vec![
            Ok(sync_list),
            Ok("[]".into()),
            Ok("[]".into()),
            Ok("[]".into()),
            Ok("[]".into()),
        ],
        || sync_connected_issues(&conn, project_id, PathBuf::from("/tmp"), 4_000),
    );
    sync_res.expect("sync connected issues");
    for id in [cancel_open, cancel_closed] {
        let status: String = conn
            .query_row(
                "SELECT status FROM issues WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(status, "cancelled");
        let actions: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM issue_actions WHERE issue_id = ?1 AND actor_kind = 'remote'",
                params![id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(actions, 0);
    }

    // 4. IssueService::create_local_issue remains purely local with zero forge/outbox writes.
    conn.execute(
        "UPDATE projects SET issue_create_source = 'remote', issue_source_mode = 'remote' WHERE id = ?1",
        params![project_id],
    )
    .unwrap();
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));
    let (created, local_calls) = with_captured_forge_invocations(|| {
        svc.create_local_issue(CreateIssueInput {
            project_id,
            title: "Pure local issue".into(),
            description: "stays local".into(),
            attachments: vec![],
            label_ids: vec![],
            status: Some(IssueStatus::Backlog),
        })
    });
    let created = created.expect("create local issue");
    assert!(local_calls.is_empty());
    let src: String = conn
        .query_row(
            "SELECT source FROM issues WHERE id = ?1",
            params![created.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(src, "local");
    assert!(IssueLinkRepository::new(&conn)
        .list_for_issue(created.id)
        .unwrap()
        .is_empty());
    assert!(IssueOutboxRepository::new(&conn)
        .list_for_issue(created.id)
        .unwrap()
        .is_empty());
}
