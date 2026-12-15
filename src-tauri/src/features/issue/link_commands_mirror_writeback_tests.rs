use rusqlite::params;

use super::completion::writeback_store::after_local_completion;
use super::link_commands_tests::{seed_issue, seed_project_and_source, setup_db};
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::issue_completion::CloseoutAction;

#[test]
fn mirror_link_comment_writeback_requires_both_project_and_source_switches() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, false, false);
    conn.execute(
        "UPDATE projects SET issue_writeback_comment = 0 WHERE id = ?1",
        params![project_id],
    )
    .expect("proj off");
    let issue_id = seed_issue(&conn, project_id, "completed", "Mirror comment", "body");
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, remote_status_raw, created_at, updated_at)
         VALUES (?1, ?2, 'github', 'github.com', 'acme/redwhisk', 'M_501', 501, 'GH #501', 'https://github.com/acme/redwhisk/issues/501', 'mirror', 'unstarted', 'open', 10, 10)",
        params![issue_id, project_id],
    )
    .expect("mirror link");
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Delivery note', 'delivery', 30, 30)",
        params![issue_id],
    )
    .expect("comment");

    after_local_completion(
        &conn,
        issue_id,
        "/tmp/app",
        None,
        Some(CloseoutAction::MergeToBase),
    )
    .expect("proj off");
    assert!(IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("list")
        .is_empty());

    conn.execute(
        "UPDATE projects SET issue_writeback_comment = 1 WHERE id = ?1",
        params![project_id],
    )
    .expect("proj on");
    conn.execute(
        "UPDATE project_issue_sources SET writeback_comment = 0 WHERE project_id = ?1",
        params![project_id],
    )
    .expect("src off");
    after_local_completion(
        &conn,
        issue_id,
        "/tmp/app",
        None,
        Some(CloseoutAction::MergeToBase),
    )
    .expect("src off");
    assert!(IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("list")
        .is_empty());

    conn.execute(
        "UPDATE project_issue_sources SET writeback_comment = 1 WHERE project_id = ?1",
        params![project_id],
    )
    .expect("src on");
    after_local_completion(
        &conn,
        issue_id,
        "/tmp/app",
        None,
        Some(CloseoutAction::MergeToBase),
    )
    .expect("both on");
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("list");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].op, "post_comment");
}
