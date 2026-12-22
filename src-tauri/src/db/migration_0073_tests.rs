use rusqlite::{params, Connection};

use super::super::migrations::MigrationRunner;

#[test]
fn issues_seven_stage_status_migration_preserves_legacy_rows_and_enforces_seven_stages() {
    let connection = Connection::open_in_memory().expect("open database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&["0073_issues_seven_stage_status"])
        .run(&connection)
        .expect("run migrations before 0073");

    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    for (idx, status) in ["backlog", "running", "review", "completed"]
        .iter()
        .enumerate()
    {
        let id = (idx + 10) as i64;
        let number = (idx + 1) as i64;
        connection
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                 VALUES (?1, 1, ?2, ?3, '', ?4, 1, 1, 0)",
                params![id, number, format!("Legacy {status}"), status],
            )
            .expect("insert legacy issue");
    }
    connection
        .execute(
            "INSERT INTO issue_actions (issue_id, action_type, payload_json, created_at)
             VALUES (10, 'issue_created', '{}', 1)",
            [],
        )
        .expect("insert legacy issue action");
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global')",
            [],
        )
        .expect("insert agent profile");
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                last_active_at, started_at, number
             ) VALUES (100, 1, 11, 1, 'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/100.log', 1, 1, 1)",
            [],
        )
        .expect("insert legacy agent session");
    connection
        .execute(
            "INSERT INTO issue_external_refs (
                issue_id, project_id, provider, host, repo, external_id, external_number,
                external_url, remote_state, remote_updated_at, synced_at, sync_status
             ) VALUES (
                12, 1, 'github', 'github.com', 'acme/redwhisk', 'GH_12', 12,
                'https://github.com/acme/redwhisk/issues/12', 'open', 10, 10, 'synced'
             )",
            [],
        )
        .expect("insert legacy external ref");

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0073 migration");
    assert_eq!(
        status.applied_versions,
        vec!["0073_issues_seven_stage_status".to_string()]
    );

    let legacy_issue_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM issues WHERE del = 0", [], |row| {
            row.get(0)
        })
        .expect("count legacy issues");
    assert_eq!(legacy_issue_count, 4);

    let child_counts: (i64, i64, i64) = (
        connection
            .query_row("SELECT COUNT(*) FROM issue_actions", [], |r| r.get(0))
            .expect("count issue_actions"),
        connection
            .query_row("SELECT COUNT(*) FROM agent_sessions", [], |r| r.get(0))
            .expect("count agent_sessions"),
        connection
            .query_row("SELECT COUNT(*) FROM issue_external_refs", [], |r| r.get(0))
            .expect("count issue_external_refs"),
    );
    assert_eq!(child_counts, (1, 1, 1));

    for (idx, new_status) in ["planning", "blocked", "cancelled"].iter().enumerate() {
        let id = (idx + 20) as i64;
        let number = (idx + 10) as i64;
        connection
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                 VALUES (?1, 1, ?2, ?3, '', ?4, 2, 2, 0)",
                params![id, number, format!("Stage {new_status}"), new_status],
            )
            .expect("insert new seven-stage status");
    }

    let invalid_insert = connection.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (99, 1, 99, 'Invalid stage', '', 'invalid_status', 2, 2, 0)",
        [],
    );
    assert!(
        invalid_insert.is_err(),
        "invalid status must still fail CHECK constraint"
    );
}
