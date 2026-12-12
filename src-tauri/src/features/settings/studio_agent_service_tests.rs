use rusqlite::{params, Connection};

use super::studio_agent_service::{
    discover_local_agent_clis_in_data_dir, discover_local_agent_clis_with_prober,
    get_agent_profile_delete_impact_in_connection, LocalAgentCliProbeOutput,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::AgentType;
use crate::types::errors::CommandErrorCode;
use crate::types::studio_agent::{
    AgentProfileProbeStatus, DiscoveredLocalAgentCli, GetAgentProfileDeleteImpactInput,
};

fn setup_studio_agent_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open in-memory database");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn insert_profile(
    connection: &Connection,
    id: i64,
    name: &str,
    agent_type: &str,
    command: &str,
    del: i64,
    display_order: Option<i64>,
) {
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id,
               mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
             ) VALUES (?1, ?2, ?3, ?4, 'global', NULL, 'full-access', 1, '', '', ?5, 'json', 1, ?6)",
            params![id, name, agent_type, command, del, display_order],
        )
        .expect("insert profile");
}

fn insert_project(connection: &Connection, id: i64) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, 'Repo', '/tmp/repo', 0, 0)",
            params![id],
        )
        .expect("insert project");
}

fn insert_session(
    connection: &Connection,
    id: i64,
    project_id: i64,
    profile_id: i64,
    status: &str,
    del: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, del
             ) VALUES (
               ?1, ?2, ?1, ?3, ?4, 'none',
               '/tmp/repo', 'codex', '', '/tmp/s.log',
               0, 0, ?5
             )",
            params![id, project_id, profile_id, status, del],
        )
        .expect("insert session");
}

#[test]
fn discover_local_agent_clis_probes_visible_profiles_excludes_deepseek_and_finds_unconfigured() {
    let connection = setup_studio_agent_db();
    insert_profile(&connection, 1, "Codex", "codex", "codex", 0, Some(1));
    insert_profile(
        &connection,
        2,
        "Broken Claude",
        "claude",
        "/bad/claude",
        0,
        Some(2),
    );
    insert_profile(
        &connection,
        3,
        "Hidden DeepSeek",
        "deepseek",
        "dsh",
        0,
        Some(3),
    );
    insert_profile(
        &connection,
        4,
        "Deleted OpenCode",
        "opencode",
        "opencode",
        1,
        None,
    );

    let before_rows: Vec<(i64, i64, Option<i64>)> = connection
        .prepare("SELECT id, del, display_order FROM agent_profiles ORDER BY id ASC")
        .expect("prepare")
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("collect");

    let response =
        discover_local_agent_clis_with_prober(&connection, |agent_type, command| {
            match (agent_type, command) {
                (AgentType::Codex, "codex") => Ok(LocalAgentCliProbeOutput {
                    command: "/usr/local/bin/codex".to_string(),
                    version: Some("codex-cli 0.2.0".to_string()),
                }),
                (AgentType::Claude, "/bad/claude") => {
                    Err("Agent command is unavailable.".to_string())
                }
                (AgentType::OpenCode, "opencode") => Ok(LocalAgentCliProbeOutput {
                    command: "/opt/homebrew/bin/opencode".to_string(),
                    version: Some("opencode 1.1.0".to_string()),
                }),
                (AgentType::Antigravity, "agy") => Ok(LocalAgentCliProbeOutput {
                    command: "/usr/local/bin/agy".to_string(),
                    version: None,
                }),
                _ => Err("not installed".to_string()),
            }
        })
        .expect("discover");

    assert_eq!(
        response.profile_statuses,
        vec![
            AgentProfileProbeStatus {
                profile_id: 1,
                available: true,
                version: Some("codex-cli 0.2.0".to_string()),
                error_message: None,
            },
            AgentProfileProbeStatus {
                profile_id: 2,
                available: false,
                version: None,
                error_message: Some("Agent command is unavailable.".to_string()),
            },
        ]
    );

    assert_eq!(
        response.unconfigured_clis,
        vec![
            DiscoveredLocalAgentCli {
                agent_type: AgentType::OpenCode,
                display_name: "OpenCode".to_string(),
                command: "/opt/homebrew/bin/opencode".to_string(),
                version: Some("opencode 1.1.0".to_string()),
            },
            DiscoveredLocalAgentCli {
                agent_type: AgentType::Antigravity,
                display_name: "Antigravity".to_string(),
                command: "/usr/local/bin/agy".to_string(),
                version: None,
            },
        ]
    );

    let after_rows: Vec<(i64, i64, Option<i64>)> = connection
        .prepare("SELECT id, del, display_order FROM agent_profiles ORDER BY id ASC")
        .expect("prepare")
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("collect");
    assert_eq!(after_rows, before_rows, "discovery must not mutate DB");
}

#[test]
fn discover_local_agent_clis_fails_when_data_dir_is_not_a_directory() {
    let temp = tempfile::tempdir().expect("tempdir");
    let invalid_data_dir = temp.path().join("not-a-dir");
    std::fs::write(&invalid_data_dir, b"occupied").expect("write marker file");

    let error = discover_local_agent_clis_in_data_dir(&invalid_data_dir)
        .expect_err("discover_local_agent_clis must fail when data_dir is a file");
    assert_eq!(error.code, CommandErrorCode::LocalDataInitializationFailed);
}

#[test]
fn get_agent_profile_delete_impact_rejects_missing_or_deleted_profile() {
    let connection = setup_studio_agent_db();
    insert_profile(&connection, 10, "Deleted", "codex", "codex", 1, Some(1));

    let missing_err = get_agent_profile_delete_impact_in_connection(
        &connection,
        GetAgentProfileDeleteImpactInput { id: 999 },
    )
    .expect_err("get_agent_profile_delete_impact missing profile must error");
    assert_eq!(
        missing_err.code,
        CommandErrorCode::AgentProfileValidationFailed
    );
    assert_eq!(missing_err.reason.as_deref(), Some("profileNotFound"));

    let deleted_err = get_agent_profile_delete_impact_in_connection(
        &connection,
        GetAgentProfileDeleteImpactInput { id: 10 },
    )
    .expect_err("get_agent_profile_delete_impact soft-deleted profile must error");
    assert_eq!(
        deleted_err.code,
        CommandErrorCode::AgentProfileValidationFailed
    );
    assert_eq!(deleted_err.reason.as_deref(), Some("profileNotFound"));
}

#[test]
fn get_agent_profile_delete_impact_computes_last_profile_ignoring_deepseek_and_counts_only_running_sessions(
) {
    let connection = setup_studio_agent_db();
    insert_project(&connection, 1);
    insert_profile(&connection, 1, "Codex", "codex", "codex", 0, Some(1));
    insert_profile(
        &connection,
        2,
        "Hidden DeepSeek",
        "deepseek",
        "dsh",
        0,
        Some(2),
    );
    insert_session(&connection, 101, 1, 1, "running", 0);
    insert_session(&connection, 102, 1, 1, "running", 0);
    insert_session(&connection, 103, 1, 1, "closed", 0);
    insert_session(&connection, 104, 1, 1, "stopped", 0);
    insert_session(&connection, 105, 1, 1, "running", 1);
    insert_session(&connection, 106, 1, 2, "running", 0);

    let impact_last = get_agent_profile_delete_impact_in_connection(
        &connection,
        GetAgentProfileDeleteImpactInput { id: 1 },
    )
    .expect("impact for single visible profile");
    assert_eq!(impact_last.profile_id, 1);
    assert!(impact_last.is_last_profile);
    assert_eq!(impact_last.active_session_count, 2);
    assert!(impact_last.team_member_refs.is_empty());

    insert_profile(&connection, 3, "Claude", "claude", "claude", 0, Some(3));
    let impact_two = get_agent_profile_delete_impact_in_connection(
        &connection,
        GetAgentProfileDeleteImpactInput { id: 1 },
    )
    .expect("impact when two visible profiles exist");
    assert!(!impact_two.is_last_profile);
    assert_eq!(impact_two.active_session_count, 2);
}
