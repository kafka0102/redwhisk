use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0083_VERSION: &str = "0083_run_telemetry_eval_and_retro";

#[test]
fn migration_0083_creates_telemetry_eval_and_retro_tables_with_constraints() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0083_VERSION])
        .run(&conn)
        .expect("run migrations before 0083");

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
         VALUES (10, 1, 1, 'Issue 1', '', 'running', '[]', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, started_at, finished_at, updated_at)
         VALUES (100, 1, 10, NULL, NULL, 'WF', 'Team', '{}', 'running', 1, 'n0', NULL, NULL, 'current_branch', NULL, 'main', 1, NULL, 1)",
        [],
    )
    .expect("run");

    let status = MigrationRunner::default().run(&conn).expect("apply 0083");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0083_VERSION.to_string()]
    );

    // 1. workflow_run_node_telemetry allows attempt 1 and attempt 2, rejects duplicate (run, node, attempt) & bad outcome
    conn.execute(
        "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, outcome, started_at, finished_at)
         VALUES (100, 'n0', 1, 'rework', 1, 2)",
        [],
    )
    .expect("attempt 1");
    conn.execute(
        "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, outcome, started_at, finished_at)
         VALUES (100, 'n0', 2, 'succeeded', 3, 4)",
        [],
    )
    .expect("attempt 2");
    assert!(
        conn.execute(
            "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, outcome, started_at, finished_at)
             VALUES (100, 'n0', 1, 'succeeded', 1, 2)",
            [],
        )
        .is_err(),
        "UNIQUE(run_id, node_id, attempt) must reject duplicate"
    );
    assert!(
        conn.execute(
            "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, outcome, started_at, finished_at)
             VALUES (100, 'n0', 3, 'invalid_outcome', 1, 2)",
            [],
        )
        .is_err(),
        "outcome CHECK constraint must reject invalid outcome"
    );

    // 2. workflow_run_evals enforces UNIQUE(run_id) & score bounds
    conn.execute(
        "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
         VALUES (100, 1, 1, 85, 1, '[]', '[]', 'ok', 5)",
        [],
    )
    .expect("eval insert");
    assert!(
        conn.execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (100, 1, 1, 90, 1, '[]', '[]', 'dup', 6)",
            [],
        )
        .is_err(),
        "run_id UNIQUE must reject duplicate"
    );

    // 3. retro_reports enforces scope CHECK
    conn.execute(
        "INSERT INTO retro_reports (project_id, workflow_definition_id, run_id, scope, dimensions_json, summary, created_at)
         VALUES (1, 1, 100, 'single_run', '[]', 'ok', 7)",
        [],
    )
    .expect("retro single_run");
    conn.execute(
        "INSERT INTO retro_reports (project_id, workflow_definition_id, run_id, scope, dimensions_json, summary, created_at)
         VALUES (1, 1, NULL, 'workflow_aggregate', '[]', 'ok', 8)",
        [],
    )
    .expect("retro workflow_aggregate");
    assert!(
        conn.execute(
            "INSERT INTO retro_reports (project_id, scope, dimensions_json, summary, created_at)
             VALUES (1, 'bad_scope', '[]', 'bad', 9)",
            [],
        )
        .is_err(),
        "scope CHECK must reject invalid scope"
    );

    // 4. Cascade delete cleans telemetry and eval when run is deleted
    conn.execute("DELETE FROM workflow_runs WHERE id = ?1", params![100])
        .expect("delete run");
    let tel_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workflow_run_node_telemetry WHERE run_id = 100",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let eval_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workflow_run_evals WHERE run_id = 100",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!((tel_count, eval_count), (0, 0));
}
