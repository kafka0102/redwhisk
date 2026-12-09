use std::fs;

use rusqlite::params;
use tempfile::tempdir;

use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_slash_command::{
    AgentSlashCommandAvailability, AgentSlashCommandSource, ListAgentSlashCommandsInput,
};
use crate::types::errors::CommandErrorCode;

use super::slash_command_commands::list_agent_slash_commands_in_connection;
use super::tui_start_tests::open_db;

pub(super) fn seed_project(connection: &rusqlite::Connection, project_id: i64, repo_path: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, 'Demo', ?2, 1, 1)",
            params![project_id, repo_path],
        )
        .expect("insert project");
}

pub(super) fn seed_profile(
    connection: &rusqlite::Connection,
    profile_id: i64,
    agent_type: &str,
    project_id: Option<i64>,
) {
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, 'Profile', ?2, ?2, 'global', ?3, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![profile_id, agent_type, project_id],
        )
        .expect("insert profile");
}

pub(super) fn seed_session(
    connection: &rusqlite::Connection,
    session_id: i64,
    project_id: i64,
    profile_id: i64,
    working_dir: &str,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               ?1, ?2, ?1, NULL, 'Test', 'user', ?3,
               'running', 'none', ?4, 'codex', '',
               '/tmp/session.jsonl', 'json', 1, 1, 1, 0
             )",
            params![session_id, project_id, profile_id, working_dir],
        )
        .expect("insert session");
}

#[test]
fn list_agent_slash_commands_resolves_workspace_fallback_chain() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let session_wt = temp.path().join("session-wt");
    let explicit_wt = temp.path().join("explicit-wt");
    fs::create_dir_all(repo_dir.join(".claude/commands")).expect("repo cmds");
    fs::create_dir_all(session_wt.join(".claude/commands")).expect("session wt cmds");
    fs::create_dir_all(explicit_wt.join(".claude/commands")).expect("explicit wt cmds");

    fs::write(repo_dir.join(".claude/commands/which.md"), "From repo\n").expect("write repo");
    fs::write(
        session_wt.join(".claude/commands/which.md"),
        "From session worktree\n",
    )
    .expect("write session wt");
    fs::write(
        explicit_wt.join(".claude/commands/which.md"),
        "From explicit workspacePath\n",
    )
    .expect("write explicit wt");

    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir.to_string_lossy());
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               20, 'Claude', 'claude', 'claude', 'global', NULL, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert claude profile");
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, workspace_path, command_snapshot, prompt_snapshot,
               log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               200, 1, 1, NULL, 'Claude Session', 'user', 20,
               'running', 'none', ?1, ?2, 'claude', '',
               '/tmp/claude.jsonl', 'json', 1, 1, 1, 0
             )",
            params![
                repo_dir.to_string_lossy().to_string(),
                session_wt.to_string_lossy().to_string()
            ],
        )
        .expect("insert session");

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    // Blank workspace_path falls back to session.workspace_path (ahead of working_dir).
    let session_wt_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(200),
            agent_profile_id: None,
            workspace_path: Some("   ".into()),
        },
        None,
    )
    .expect("session workspace fallback");
    assert_eq!(
        session_wt_res.availability,
        AgentSlashCommandAvailability::Ready
    );
    let which = session_wt_res
        .commands
        .iter()
        .find(|c| c.name == "which")
        .expect("which");
    assert_eq!(which.source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(which.description.as_deref(), Some("From session worktree"));

    // Explicit non-blank workspace_path overrides session.workspace_path.
    let explicit_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(200),
            agent_profile_id: None,
            workspace_path: Some(explicit_wt.to_string_lossy().into_owned()),
        },
        None,
    )
    .expect("explicit workspace override");
    let which_explicit = explicit_res
        .commands
        .iter()
        .find(|c| c.name == "which")
        .expect("which");
    assert_eq!(
        which_explicit.description.as_deref(),
        Some("From explicit workspacePath")
    );
}

#[test]
fn list_agent_slash_commands_rejects_deleted_cross_project_profile_and_missing_project() {
    let temp = tempdir().expect("temp");
    let repo_1 = temp.path().join("repo-1");
    let repo_2 = temp.path().join("repo-2");
    fs::create_dir_all(&repo_1).expect("repo 1");
    fs::create_dir_all(&repo_2).expect("repo 2");
    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_1.to_string_lossy());
    seed_project(&db.connection, 2, &repo_2.to_string_lossy());

    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               30, 'Deleted', 'codex', 'codex', 'global', NULL, 'full-access', 1,
               '', '', 1, 'json', 1
             )",
            [],
        )
        .expect("insert deleted profile");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               31, 'OtherProject', 'codex', 'codex', 'project', 2, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert project 2 profile");

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let err_missing_project = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 999,
            session_id: None,
            agent_profile_id: Some(31),
            workspace_path: None,
        },
        None,
    )
    .expect_err("list_agent_slash_commands must reject missing project");
    assert_eq!(err_missing_project.code, CommandErrorCode::ProjectNotFound);

    let err_deleted_profile = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(30),
            workspace_path: None,
        },
        None,
    )
    .expect_err("list_agent_slash_commands must reject deleted profile");
    assert_eq!(
        err_deleted_profile.reason.as_deref(),
        Some("profileDeleted")
    );

    let err_wrong_project_profile = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(31),
            workspace_path: None,
        },
        None,
    )
    .expect_err("list_agent_slash_commands must reject cross-project profile");
    assert_eq!(
        err_wrong_project_profile.reason.as_deref(),
        Some("profileNotInProject")
    );
}
