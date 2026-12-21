use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0085_VERSION: &str = "0085_agent_sessions_startup_model_display_name";

#[test]
fn migration_0085_adds_nullable_startup_model_display_name_losslessly_and_is_idempotent() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0085_VERSION])
        .run(&conn)
        .expect("run migrations before 0085");

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
        [],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
         VALUES (1, 'Antigravity', 'antigravity', 'agy', 'global')",
        [],
    )
    .expect("insert agent profile");
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path,
            startup_model, last_active_at, started_at
         ) VALUES (
            10, 1, 1, 1, 'stopped', 'none',
            '/tmp/redwhisk', 'agy', '', '/tmp/10.log',
            'gemini-pro-orchestrator-neon', 100, 100
         )",
        [],
    )
    .expect("insert legacy agent session");

    let status = MigrationRunner::default()
        .run(&conn)
        .expect("apply 0085 migration");
    assert_eq!(status.applied_versions, vec![MIGRATION_0085_VERSION]);

    let legacy: (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT startup_model, startup_model_display_name FROM agent_sessions WHERE id = 10",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("read legacy session");
    assert_eq!(legacy.0.as_deref(), Some("gemini-pro-orchestrator-neon"));
    assert_eq!(legacy.1, None);

    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path,
            startup_model, startup_model_display_name, last_active_at, started_at
         ) VALUES (
            11, 1, 2, 1, 'running', 'none',
            '/tmp/redwhisk', 'agy', '', '/tmp/11.log',
            'gemini-pro-orchestrator-neon', ?1, 200, 200
         )",
        params!["Orchestrator (Neon)"],
    )
    .expect("insert new session with display name");
    let inserted: Option<String> = conn
        .query_row(
            "SELECT startup_model_display_name FROM agent_sessions WHERE id = 11",
            [],
            |row| row.get(0),
        )
        .expect("read new session display name");
    assert_eq!(inserted.as_deref(), Some("Orchestrator (Neon)"));

    let rerun = MigrationRunner::default()
        .run(&conn)
        .expect("rerun migrations idempotently");
    assert!(rerun.applied_versions.is_empty());
}
