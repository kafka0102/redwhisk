use rusqlite::Connection;

use crate::db::migrations::MigrationRunner;

const MIGRATION_0081_VERSION: &str = "0081_subworkflow_and_child_issues_stage";

#[test]
fn migration_0081_preserves_legacy_rows_and_adds_subworkflow_and_child_stage_constraints() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0081_VERSION])
        .run(&conn)
        .expect("run migrations before 0081");

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
         VALUES (10, 1, 1, 'Parent', '', 'running', '[]', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, started_at, finished_at, updated_at)
         VALUES (100, 1, 10, NULL, NULL, 'WF', 'Team', '{}', 'running', 1, 'n0', NULL, NULL, 'current_branch', NULL, 'main', 1, NULL, 1)",
        [],
    )
    .expect("run");
    conn.execute(
        "INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, updated_at)
         VALUES (100, 'n0', 0, 'Legacy', 'agent', 'running', 1)",
        [],
    )
    .expect("node");
    conn.execute(
        "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
         VALUES (100, 10, 1, 'n0', 'node_started', 1, 0, '{}', 1)",
        [],
    )
    .expect("event");

    let status = MigrationRunner::default().run(&conn).expect("apply 0081");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0081_VERSION.to_string()]
    );

    let (parent_issue_id, stage): (Option<i64>, i64) = conn
        .query_row(
            "SELECT parent_issue_id, stage FROM issues WHERE id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("issue cols");
    assert_eq!((parent_issue_id, stage), (None, 0));

    let (parent_run_id, nesting_depth): (Option<i64>, i64) = conn
        .query_row(
            "SELECT parent_run_id, nesting_depth FROM workflow_runs WHERE id = 100",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("run cols");
    assert_eq!((parent_run_id, nesting_depth), (None, 0));

    conn.execute(
        "INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, updated_at)
         VALUES (100, 'n1', 1, 'Children', 'child_issues', 'waiting_children', 2)",
        [],
    )
    .expect("insert child_issues waiting_children");
    conn.execute(
        "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
         VALUES (100, 10, 1, 'n1', 'child_barrier_released', 1, 0, '{}', 2)",
        [],
    )
    .expect("insert child_barrier_released event");
    assert!(conn
        .execute(
            "INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, updated_at)
             VALUES (100, 'bad', 2, 'Bad', 'bogus', 'pending', 2)",
            [],
        )
        .is_err());
}
