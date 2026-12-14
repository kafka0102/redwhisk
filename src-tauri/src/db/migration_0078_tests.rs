use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0078_VERSION: &str = "0078_workflow_run_events_user_steer";

#[test]
fn migration_0078_preserves_legacy_events_allows_user_steer_and_rejects_invalid_types() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&[MIGRATION_0078_VERSION])
        .run(&connection)
        .expect("run 0001..0077 migrations");

    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Issue 1', '', 'running', '[]', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, del)
             VALUES (9001, 'Codex-9001', 'codex', 'codex', 'global', NULL, 0)",
            [],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO agent_teams (id, name, description, is_default, enable_leader, max_dispatch_rounds, del, created_at, updated_at)
             VALUES (9001, 'Team-9001', '', 0, 1, 6, 0, 1, 1)",
            [],
        )
        .expect("insert team");
    connection
        .execute(
            "INSERT INTO workflow_definitions (id, name, default_team_id, template_key, is_default, nodes_json, del, created_at, updated_at)
             VALUES (9001, 'WF-9001', 9001, NULL, 0, '[]', 0, 1, 1)",
            [],
        )
        .expect("insert workflow");
    connection
        .execute(
            "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, started_at, finished_at, updated_at)
             VALUES (100, 1, 10, 9001, 9001, 'WF-9001', 'Team-9001', '{}', 'running', 1, 'n0', NULL, NULL, 'current_branch', NULL, 'main', 1000, NULL, 1000)",
            [],
        )
        .expect("insert workflow_run");
    connection
        .execute(
            "INSERT INTO workflow_run_events (seq, run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (1, 100, 10, 1, 'n0', 'node_started', 1, 0, '{\"legacy\":true}', 1001)",
            [],
        )
        .expect("insert legacy event");

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0078 migration");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0078_VERSION.to_string()]
    );

    let legacy: (String, String) = connection
        .query_row(
            "SELECT event_type, payload_json FROM workflow_run_events WHERE seq = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("legacy row preserved");
    assert_eq!(legacy.0, "node_started");
    assert_eq!(legacy.1, "{\"legacy\":true}");

    connection
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (100, 10, 1, 'n0', 'user_steer', 1, 0, '{\"message\":\"hi\"}', 1002)",
            [],
        )
        .expect("insert user_steer event");

    let user_steer_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM workflow_run_events WHERE run_id = 100 AND event_type = 'user_steer'",
            [],
            |row| row.get(0),
        )
        .expect("count user_steer events");
    assert_eq!(user_steer_count, 1);

    let invalid = connection.execute(
        "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
         VALUES (100, 10, 1, 'n0', 'unknown_event', 1, 0, '{}', 1003)",
        [],
    );
    assert!(invalid.is_err(), "invalid event_type must fail CHECK");

    for index in [
        "idx_workflow_run_events_run_seq",
        "idx_workflow_run_events_issue_seq",
    ] {
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                params![index],
                |row| row.get(0),
            )
            .expect("query index");
        assert_eq!(count, 1, "index {index} must exist after 0078");
    }
}
