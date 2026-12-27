use rusqlite::params_from_iter;
use tempfile::tempdir;

use super::cross_project_board_batch_tests::{
    count_sql_on_conn, ids, insert_issue_row, insert_project, open_migrated_pooled,
};
use crate::db::issue_board_batch_query::{
    build_board_paged_sql, build_board_per_status_sql, build_board_totals_sql,
    list_attachments_by_issue_ids, list_label_links_by_ids, list_labels_by_ids,
    list_latest_pull_request_urls_by_issue_ids,
};
use crate::features::issue::cross_project_board::{
    load_issue_board_for_scope_on_connection, IssueBoardQuery,
};
use crate::types::issue::IssueStatus;

#[test]
fn hydration_isolates_private_labels_and_keeps_missing_or_invalid_defaults() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    let conn = &pooled.connection;
    insert_project(conn, 1, "mixed", 0);
    insert_project(conn, 2, "mixed", 0);
    conn.execute_batch(
        "INSERT INTO agent_teams (id, name, created_at, updated_at, del) VALUES (99, 'team', 1, 1, 0);
         INSERT INTO project_labels (id, name, scope, project_id, color, del) VALUES
            (1, 'global-linked', 'global', NULL, '#111', 0),
            (2, 'p1-private', 'project', 1, '#222', 0),
            (3, 'p2-private', 'project', 2, '#333', 0),
            (4, 'deleted', 'global', NULL, '#444', 1);
         INSERT INTO workflow_definitions (id, name, default_team_id, created_at, updated_at, del)
            VALUES (10, 'wf', 99, 1, 1, 0);
         INSERT INTO label_workflows (label_id, workflow_id, sort_order) VALUES (1, 10, 0);",
    )
    .expect("seed labels and workflows");
    insert_issue_row(
        conn,
        11,
        1,
        "backlog",
        "remote",
        "[1, 2, 3, 4, 999]",
        1,
        200,
    );
    insert_issue_row(conn, 12, 1, "backlog", "remote", "[]", 1, 100);
    insert_issue_row(conn, 13, 1, "backlog", "local", "[]", 1, 50);
    conn.execute_batch(
        "INSERT INTO issue_attachments (issue_id, display_name, stored_name, relative_path, absolute_path, mime_type, file_size, kind, is_previewable, created_at)
            VALUES (11, 'spec.txt', 'spec.txt', 'spec.txt', '/tmp/spec.txt', 'text/plain', 5, 'text', 1, 1);
         INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state,
            remote_updated_at, synced_at, sync_status, remote_closed_while_running, remote_reopened,
            remote_labels_json, remote_assignees_json
         ) VALUES
         (11, 1, 'github', 'github.com', 'acme/r', 'ext-11', 42, 'https://github.com/acme/r/issues/42', 'open', 1, 1, 'synced', 1, 1, 'invalid-json', '[{\"login\":\"alice\",\"name\":\"Alice\"}]'),
         (12, 1, 'github', 'github.com', 'acme/r', 'ext-12', 43, 'https://github.com/acme/r/issues/43', 'open', 1, 1, 'synced', 0, 0, '[\"bug\"]', '[]');",
    )
    .expect("seed attachment and refs");

    let (board_res, sql_count) = count_sql_on_conn(conn, || {
        load_issue_board_for_scope_on_connection(
            conn,
            Some(1),
            IssueBoardQuery {
                per_status_limit: Some(5),
                ..IssueBoardQuery::default()
            },
        )
    });
    let board = board_res.expect("board");
    assert!(sql_count <= 8, "expected <= 8 SQL, got {sql_count}");
    assert_eq!(ids(&board), vec![11, 12, 13]);

    let r11 = &board.issues[0];
    assert_eq!(r11.issue.attachments.len(), 1);
    let label_names: Vec<&str> = r11.issue.labels.iter().map(|l| l.name.as_str()).collect();
    assert_eq!(label_names, vec!["global-linked", "p1-private"]);
    assert_eq!(r11.issue.labels[0].workflow_ids, vec![10]);
    assert!(r11.issue.labels[1].workflow_ids.is_empty());
    assert!(r11.remote_closed_while_running);
    assert!(r11.remote_reopened);
    assert!(r11.remote_labels.is_empty());
    assert_eq!(
        r11.remote_assignee.as_ref().map(|a| a.login.as_str()),
        Some("alice")
    );

    assert_eq!(board.issues[1].remote_labels, vec!["bug".to_string()]);
    assert!(!board.issues[1].remote_closed_while_running);
    assert!(!board.issues[1].remote_reopened);

    let r13 = &board.issues[2];
    assert!(r13.issue.attachments.is_empty());
    assert!(!r13.remote_closed_while_running);
    assert!(!r13.remote_reopened);
    assert!(r13.remote_labels.is_empty());
}

#[test]
fn batch_hydration_chunks_over_500_and_short_circuits_empty_slices() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    let conn = &pooled.connection;
    insert_project(conn, 1, "local", 0);
    insert_issue_row(conn, 1, 1, "backlog", "local", "[]", 1, 100);
    conn.execute_batch(
        "INSERT INTO project_labels (id, name, scope, project_id, color, del) VALUES (601, 'lbl-601', 'project', 1, '#555', 0);
         INSERT INTO issue_pull_requests (issue_id, url, created_at) VALUES (1, 'https://github.com/acme/r/pull/1', 10);
         INSERT INTO issue_attachments (issue_id, display_name, stored_name, relative_path, absolute_path, mime_type, file_size, kind, is_previewable, created_at)
            VALUES (1, 'a.txt', 'a.txt', 'a.txt', '/tmp/a.txt', 'text/plain', 1, 'text', 1, 1);",
    )
    .expect("seed");

    let empty_board = load_issue_board_for_scope_on_connection(
        conn,
        None,
        IssueBoardQuery {
            per_status_limit: Some(0),
            ..IssueBoardQuery::default()
        },
    )
    .expect("empty per_status");
    assert!(empty_board.issues.is_empty());
    assert_eq!(empty_board.status_totals.map(|t| t.backlog), Some(1));

    let empty_paged = load_issue_board_for_scope_on_connection(
        conn,
        None,
        IssueBoardQuery {
            limit: Some(0),
            ..IssueBoardQuery::default()
        },
    )
    .expect("empty paged");
    assert!(empty_paged.issues.is_empty());
    assert!(empty_paged.status_totals.is_none());

    let mut chunk_ids: Vec<i64> = (1000..1505).collect();
    chunk_ids.push(1);
    chunk_ids.push(601);
    assert!(list_attachments_by_issue_ids(conn, &chunk_ids)
        .expect("attachments")
        .contains_key(&1));
    assert!(list_latest_pull_request_urls_by_issue_ids(conn, &chunk_ids)
        .expect("prs")
        .contains_key(&1));
    assert!(list_labels_by_ids(conn, &chunk_ids)
        .expect("labels")
        .contains_key(&601));
    assert!(list_label_links_by_ids(conn, &chunk_ids)
        .expect("links")
        .is_empty());
}

#[test]
fn explain_query_plan_uses_board_indexes_for_production_sql() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    let conn = &pooled.connection;
    insert_project(conn, 1, "mixed", 0);
    insert_issue_row(conn, 1, 1, "backlog", "local", "[]", 1, 100);

    let cases = vec![
        ("per_status_all", build_board_per_status_sql(None, None, 20)),
        (
            "per_status_single",
            build_board_per_status_sql(Some(1), Some("local"), 20),
        ),
        (
            "paged_all",
            build_board_paged_sql(None, None, None, Some(20), Some(0)),
        ),
        (
            "paged_single_status",
            build_board_paged_sql(
                Some(1),
                Some("local"),
                Some(IssueStatus::Backlog),
                Some(20),
                Some(0),
            ),
        ),
        ("totals_all", build_board_totals_sql(None, Some("local"))),
        (
            "totals_single",
            build_board_totals_sql(Some(1), Some("local")),
        ),
    ];

    let mut bad_plans = Vec::new();
    for (name, (sql, bindings)) in cases {
        let eqp_sql = format!("EXPLAIN QUERY PLAN {sql}");
        let mut stmt = conn.prepare(&eqp_sql).expect("prepare eqp");
        let lines: Vec<String> = stmt
            .query_map(params_from_iter(bindings.iter()), |row| {
                row.get::<_, String>(3)
            })
            .expect("query eqp")
            .collect::<Result<_, _>>()
            .expect("collect eqp");
        eprintln!("EQP[{name}]: {lines:?}");
        if lines.iter().any(|line| line.contains("SCAN issues")) {
            bad_plans.push(format!("{name}: {lines:?}"));
        }
    }
    assert!(
        bad_plans.is_empty(),
        "EQP contains full table scan on issues: {bad_plans:#?}"
    );
}
