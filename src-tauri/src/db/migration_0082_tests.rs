use rusqlite::Connection;

use crate::db::migrations::MigrationRunner;

const MIGRATION_0082_VERSION: &str = "0082_directives_and_plan_revisions";

#[test]
fn migration_0082_adds_directive_columns_and_plan_revisions_table_preserving_legacy_runs() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0082_VERSION])
        .run(&conn)
        .expect("run migrations before 0082");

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

    let status = MigrationRunner::default().run(&conn).expect("apply 0082");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0082_VERSION.to_string()]
    );

    let (rounds_used, last_pair, consecutive): (i64, Option<String>, i64) = conn
        .query_row(
            "SELECT directive_rounds_used, last_directive_pair, consecutive_pair_rounds FROM workflow_runs WHERE id = 100",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .expect("directive columns");
    assert_eq!((rounds_used, last_pair, consecutive), (0, None, 0));

    conn.execute(
        "INSERT INTO workflow_plan_revisions (run_id, base_revision, proposed_by_name, reason, operations_json, status, created_at)
         VALUES (100, 1, 'Leader', 'Add check', '[]', 'pending_approval', 10)",
        [],
    )
    .expect("valid plan revision insert");

    assert!(conn
        .execute(
            "INSERT INTO workflow_plan_revisions (run_id, base_revision, proposed_by_name, reason, operations_json, status, created_at)
             VALUES (100, 1, 'Leader', 'Bad status', '[]', 'bogus', 10)",
            [],
        )
        .is_err());
}
