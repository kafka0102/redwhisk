use rusqlite::{params, Connection, Params};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0084_VERSION: &str = "0084_hot_path_query_indexes";

const EXPECTED_INDEXES: [&str; 5] = [
    "idx_issues_board_status_order",
    "idx_issues_board_project_order",
    "idx_change_request_issue_links_issue_id",
    "idx_change_requests_project_updated",
    "idx_agent_sessions_project_workspace_active",
];

fn explain_plan_details<P: Params>(conn: &Connection, sql: &str, params: P) -> Vec<String> {
    let explain_sql = format!("EXPLAIN QUERY PLAN {sql}");
    let mut stmt = conn
        .prepare(&explain_sql)
        .expect("prepare explain query plan");
    let rows = stmt
        .query_map(params, |row| row.get::<_, String>(3))
        .expect("query explain plan");
    rows.collect::<Result<Vec<_>, _>>()
        .expect("collect explain plan rows")
}

fn assert_plan_uses_index_without_temp_btree_or_scan(
    conn: &Connection,
    label: &str,
    sql: &str,
    params: impl Params,
    expected_index: &str,
) {
    let details = explain_plan_details(conn, sql, params);
    let joined = details.join(" | ");
    assert!(
        joined.contains(expected_index),
        "{label}: expected plan to use `{expected_index}`, got: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE"),
        "{label}: expected no TEMP B-TREE in plan, got: {joined}"
    );
    assert!(
        !joined.contains("SCAN "),
        "{label}: expected no table/index SCAN in plan, got: {joined}"
    );
}

#[test]
fn migration_0084_upgrades_existing_data_losslessly_and_is_idempotent() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0084_VERSION])
        .run(&conn)
        .expect("run migrations before 0084");

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, status_changed_at, created_at, updated_at, del)
         VALUES
           (10, 1, 1, 'Active Issue', '', 'backlog', '[]', 100, 100, 100, 0),
           (11, 1, 2, 'Deleted Issue', '', 'completed', '[]', 90, 90, 90, 1)",
        [],
    )
    .expect("insert issues");
    conn.execute(
        "INSERT INTO change_requests (
            id, project_id, provider, host, repo, external_id, number, url, title,
            state, author_login, source_branch, target_branch, review_decision,
            requested_reviewers_json, checks_ok, checks_failed, checks_pending,
            remote_updated_at, synced_at
         ) VALUES
           (20, 1, 'github', 'github.com', 'acme/redwhisk', 'PR_20', 20,
            'https://github.com/acme/redwhisk/pull/20', 'CR 20',
            'open', 'lin', 'feat/20', 'main', 'none', '[]', 1, 0, 0, 200, 200),
           (21, 1, 'github', 'github.com', 'acme/redwhisk', 'PR_21', 21,
            'https://github.com/acme/redwhisk/pull/21', 'CR 21',
            'merged', 'lin', 'feat/21', 'main', 'none', '[]', 2, 0, 0, 210, 210)",
        [],
    )
    .expect("insert change_requests");
    conn.execute(
        "INSERT INTO change_request_issue_links (change_request_id, issue_id, link_kind, created_at)
         VALUES (21, 10, 'manual', 300), (20, 10, 'closing', 300)",
        [],
    )
    .expect("insert change_request_issue_links");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, del)
         VALUES (1, 'Codex', 'codex', 'codex', 'global', NULL, 0)",
        [],
    )
    .expect("insert agent_profile");
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            workspace_path, log_path, last_active_at, started_at, number, del
         ) VALUES
           (30, 1, 10, 1, 'running', 'none', '/tmp/p1', 'codex', '', 'worktree', '/tmp/ws', '/tmp/30.log', 400, 400, 1, 0),
           (31, 1, 10, 1, 'stopped', 'none', '/tmp/p1', 'codex', '', 'current_branch', NULL, '/tmp/31.log', 401, 401, 2, 0),
           (32, 1, 11, 1, 'closed', 'none', '/tmp/p1', 'codex', '', 'worktree', '/tmp/ws-deleted', '/tmp/32.log', 402, 402, 3, 1),
           (33, 1, 11, 1, 'closed', 'none', '/tmp/p1', 'codex', '', 'worktree', '/tmp/ws', '/tmp/33.log', 500, 500, 4, 1)",
        [],
    )
    .expect("insert agent_sessions");

    let status = MigrationRunner::default().run(&conn).expect("apply 0084");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0084_VERSION.to_string()]
    );

    let rerun = MigrationRunner::default().run(&conn).expect("rerun 0084");
    assert!(rerun.applied_versions.is_empty());

    let counts: (i64, i64, i64, i64) = (
        conn.query_row("SELECT COUNT(*) FROM issues", [], |row| row.get(0))
            .expect("count issues"),
        conn.query_row("SELECT COUNT(*) FROM change_requests", [], |row| row.get(0))
            .expect("count change_requests"),
        conn.query_row(
            "SELECT COUNT(*) FROM change_request_issue_links",
            [],
            |row| row.get(0),
        )
        .expect("count links"),
        conn.query_row("SELECT COUNT(*) FROM agent_sessions", [], |row| row.get(0))
            .expect("count agent_sessions"),
    );
    assert_eq!(counts, (2, 2, 2, 4));

    let ordered_cr_numbers: Vec<i64> = conn
        .prepare(
            "SELECT cr.number
             FROM change_request_issue_links AS links
             JOIN change_requests AS cr ON cr.id = links.change_request_id
             WHERE links.issue_id = ?1 AND cr.project_id = ?2
             ORDER BY links.created_at ASC, links.change_request_id ASC",
        )
        .expect("prepare linked cr query")
        .query_map(params![10, 1], |row| row.get(0))
        .expect("query linked cr")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect linked cr");
    assert_eq!(ordered_cr_numbers, vec![20, 21]);

    let active_issue_ids: Vec<i64> = conn
        .prepare(
            "SELECT id FROM issues
             WHERE project_id = ?1 AND del = 0
             ORDER BY status_changed_at DESC, created_at DESC, id DESC",
        )
        .expect("prepare active issues query")
        .query_map(params![1], |row| row.get(0))
        .expect("query active issues")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect active issues");
    assert_eq!(active_issue_ids, vec![10]);

    let latest_ws_session_id: i64 = conn
        .query_row(
            "SELECT id FROM agent_sessions
             WHERE project_id = ?1 AND workspace_path = ?2 AND del = 0
             ORDER BY started_at DESC, id DESC
             LIMIT 1",
            params![1, "/tmp/ws"],
            |row| row.get(0),
        )
        .expect("query latest workspace session");
    assert_eq!(latest_ws_session_id, 30);
}

#[test]
fn migration_0084_skips_cleanly_when_status_changed_at_column_is_absent() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    let status = MigrationRunner::runner_skipping(&["0046_issues_status_changed_at"])
        .run(&conn)
        .expect("skip 0084 when issues.status_changed_at is absent");

    for index_name in EXPECTED_INDEXES {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                params![index_name],
                |row| row.get(0),
            )
            .expect("query sqlite_master index");
        assert_eq!(
            count, 0,
            "expected 0084 index `{index_name}` to be absent when status_changed_at is missing"
        );
    }

    assert!(
        status
            .applied_versions
            .contains(&"0065_change_requests".to_string()),
        "expected 0065_change_requests in applied_versions"
    );
    assert!(
        status
            .applied_versions
            .contains(&"0083_run_telemetry_eval_and_retro".to_string()),
        "expected 0083_run_telemetry_eval_and_retro in applied_versions"
    );

    let change_request_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM change_requests", [], |row| row.get(0))
        .expect("0065_change_requests must not be skipped");
    assert_eq!(change_request_count, 0);

    let eval_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM workflow_run_evals", [], |row| {
            row.get(0)
        })
        .expect("0083_run_telemetry_eval_and_retro must not be skipped");
    assert_eq!(eval_count, 0);
}

#[test]
fn migration_0084_registers_all_five_hot_path_indexes() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::default()
        .run(&conn)
        .expect("run all migrations");

    for index_name in EXPECTED_INDEXES {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                params![index_name],
                |row| row.get(0),
            )
            .expect("query sqlite_master index");
        assert_eq!(count, 1, "expected index `{index_name}` to exist");
    }
}

#[test]
fn migration_0084_explain_query_plan_hits_expected_indexes() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::default()
        .run(&conn)
        .expect("run all migrations");

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "issues board status order",
        "SELECT id FROM issues
         WHERE project_id = ?1 AND status = ?2 AND del = 0
         ORDER BY status_changed_at DESC, created_at DESC, id DESC",
        params![1, "backlog"],
        "idx_issues_board_status_order",
    );

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "issues board project order",
        "SELECT id FROM issues
         WHERE project_id = ?1 AND del = 0
         ORDER BY status_changed_at DESC, created_at DESC, id DESC",
        params![1],
        "idx_issues_board_project_order",
    );

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "load_linked_change_requests",
        "SELECT cr.provider, cr.url, cr.number, cr.state, cr.checks_ok, cr.checks_failed,
                cr.checks_pending, cr.title, cr.source_branch, cr.target_branch
         FROM change_request_issue_links AS links
         JOIN change_requests AS cr ON cr.id = links.change_request_id
         WHERE links.issue_id = ?1 AND cr.project_id = ?2
         ORDER BY links.created_at ASC, links.change_request_id ASC",
        params![10, 1],
        "idx_change_request_issue_links_issue_id",
    );

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "load_change_requests",
        "SELECT id, provider, number, title, url, state, author_login, source_branch, target_branch,
                review_decision, checks_ok, checks_failed, checks_pending, remote_updated_at
         FROM change_requests
         WHERE project_id = ?1
         ORDER BY remote_updated_at DESC, number DESC",
        params![1],
        "idx_change_requests_project_updated",
    );

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "find_latest_by_workspace_path",
        "SELECT id FROM agent_sessions
         WHERE project_id = ?1 AND workspace_path = ?2 AND del = 0
         ORDER BY started_at DESC, id DESC
         LIMIT 1",
        params![1, "/tmp/ws"],
        "idx_agent_sessions_project_workspace_active",
    );

    assert_plan_uses_index_without_temp_btree_or_scan(
        &conn,
        "list_running_by_project_id",
        "SELECT id FROM agent_sessions
         WHERE project_id = ?1 AND status = 'running' AND del = 0
         ORDER BY last_active_at DESC, started_at DESC, id DESC",
        params![1],
        "idx_agent_sessions_project_id_status_last_active_at",
    );
}
