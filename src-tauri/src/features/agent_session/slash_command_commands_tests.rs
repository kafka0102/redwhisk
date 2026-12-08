use std::fs;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_slash_command::{
    AgentSlashCommand, AgentSlashCommandAvailability, AgentSlashCommandSource,
    ListAgentSlashCommandsInput,
};
use crate::types::errors::CommandErrorCode;

use super::slash_command_commands::list_agent_slash_commands_in_connection;
use super::slash_command_commands_edge_tests::{seed_profile, seed_project, seed_session};
use super::tui_start_tests::open_db;

struct StubLiveCommandsHandle {
    commands: Vec<AgentSlashCommand>,
}

impl AgentSessionHandle for StubLiveCommandsHandle {
    fn send_message(
        &self,
        _t: String,
        _a: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _id: &str,
        _d: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _m: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _e: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _m: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        None
    }
    fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        self.commands.clone()
    }
}

#[test]
fn list_agent_slash_commands_codex_draft_vs_session() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    fs::create_dir_all(&repo_dir).expect("repo dir");
    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir.to_string_lossy());
    seed_profile(&db.connection, 10, "codex", None);
    seed_session(&db.connection, 100, 1, 10, &repo_dir.to_string_lossy());

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let draft_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(10),
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("codex draft commands");
    assert_eq!(draft_res.availability, AgentSlashCommandAvailability::Ready);
    let draft_names: Vec<&str> = draft_res.commands.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(draft_names, vec!["review"]);

    let session_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(100),
            agent_profile_id: None,
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("codex session commands");
    assert_eq!(
        session_res.availability,
        AgentSlashCommandAvailability::Ready
    );
    let session_names: Vec<&str> = session_res
        .commands
        .iter()
        .map(|c| c.name.as_str())
        .collect();
    assert_eq!(session_names, vec!["compact", "review"]);
}

#[test]
fn list_agent_slash_commands_claude_merges_custom_and_builtin_commands() {
    let temp = tempdir().expect("temp");
    let home = temp.path().join("home");
    let repo_dir = temp.path().join("repo");
    let worktree_dir = temp.path().join("worktree");
    fs::create_dir_all(home.join(".claude/commands")).expect("user dir");
    fs::create_dir_all(&repo_dir).expect("repo dir");
    fs::create_dir_all(worktree_dir.join(".claude/commands")).expect("wt dir");
    fs::write(home.join(".claude/commands/ship.md"), "User ship\n").expect("write user ship");
    fs::write(
        worktree_dir.join(".claude/commands/ship.md"),
        "Worktree ship\n",
    )
    .expect("write wt ship");

    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir.to_string_lossy());
    seed_profile(&db.connection, 15, "claude", None);

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(15),
            workspace_path: Some(worktree_dir.to_string_lossy().into_owned()),
        },
        Some(&home),
    )
    .expect("claude commands");
    assert_eq!(res.availability, AgentSlashCommandAvailability::Ready);
    let ship = res
        .commands
        .iter()
        .find(|cmd| cmd.name == "ship")
        .expect("ship command");
    assert_eq!(ship.source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(ship.description.as_deref(), Some("Worktree ship"));
    assert!(res.commands.iter().any(|cmd| cmd.name == "compact"));
}

#[test]
fn list_agent_slash_commands_acp_live_cache_pending_and_opencode_unsupported() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    fs::create_dir_all(&repo_dir).expect("repo dir");
    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir.to_string_lossy());
    seed_profile(&db.connection, 11, "antigravity", None);
    seed_profile(&db.connection, 12, "opencode", None);
    seed_session(&db.connection, 101, 1, 11, &repo_dir.to_string_lossy());

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let pending_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(11),
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("pending antigravity");
    assert_eq!(
        pending_res.availability,
        AgentSlashCommandAvailability::PendingConnection
    );
    assert!(pending_res.commands.is_empty());

    cache.update(
        AgentType::Antigravity,
        1,
        vec![AgentSlashCommand {
            name: "review".to_string(),
            description: Some("Review".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        }],
    );

    let cached_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(11),
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("cached antigravity");
    assert_eq!(
        cached_res.availability,
        AgentSlashCommandAvailability::Ready
    );
    assert_eq!(cached_res.commands.len(), 1);
    assert_eq!(
        cached_res.commands[0].source,
        AgentSlashCommandSource::CachedSession
    );

    // Live handle overrides cache when non-empty.
    sessions.register(
        1,
        101,
        Arc::new(StubLiveCommandsHandle {
            commands: vec![AgentSlashCommand {
                name: "live_plan".to_string(),
                description: None,
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        }),
    );
    let live_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(101),
            agent_profile_id: None,
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("live antigravity");
    assert_eq!(live_res.availability, AgentSlashCommandAvailability::Ready);
    assert_eq!(live_res.commands[0].name, "live_plan");
    assert_eq!(
        live_res.commands[0].source,
        AgentSlashCommandSource::LiveSession
    );

    let opencode_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(12),
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect("opencode unsupported");
    assert_eq!(
        opencode_res.availability,
        AgentSlashCommandAvailability::Unsupported
    );
    assert!(opencode_res.commands.is_empty());
}

#[test]
fn list_agent_slash_commands_rejects_missing_target_or_unknown_ids() {
    let temp = tempdir().expect("temp");
    let repo_dir_1 = temp.path().join("repo-1");
    let repo_dir_2 = temp.path().join("repo-2");
    fs::create_dir_all(&repo_dir_1).expect("repo dir 1");
    fs::create_dir_all(&repo_dir_2).expect("repo dir 2");
    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir_1.to_string_lossy());
    seed_project(&db.connection, 2, &repo_dir_2.to_string_lossy());
    seed_profile(&db.connection, 10, "codex", None);
    seed_session(&db.connection, 100, 2, 10, &repo_dir_2.to_string_lossy());

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let err_missing_target = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: None,
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect_err("list_agent_slash_commands must reject missing session_id and agent_profile_id");
    assert_eq!(
        err_missing_target.code,
        CommandErrorCode::AgentSessionValidationFailed
    );

    let err_unknown_session = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(999),
            agent_profile_id: None,
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect_err("list_agent_slash_commands must reject unknown session_id");
    assert_eq!(err_unknown_session.code, CommandErrorCode::IssueNotFound);
    assert_eq!(
        err_unknown_session.reason.as_deref(),
        Some("sessionNotFound")
    );

    let err_wrong_project = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(100),
            agent_profile_id: None,
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect_err("list_agent_slash_commands must reject session from other project");
    assert_eq!(
        err_wrong_project.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        err_wrong_project.reason.as_deref(),
        Some("sessionNotInProject")
    );

    let err_unknown_profile = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(999),
            workspace_path: None,
        },
        Some(temp.path()),
    )
    .expect_err("list_agent_slash_commands must reject unknown agent_profile_id");
    assert_eq!(
        err_unknown_profile.code,
        CommandErrorCode::AgentProfileValidationFailed
    );
    assert_eq!(
        err_unknown_profile.reason.as_deref(),
        Some("profileNotFound")
    );
}

#[test]
fn list_agent_slash_commands_falls_back_to_project_repo_and_session_working_dir() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let wt_dir = temp.path().join("wt");
    fs::create_dir_all(repo_dir.join(".claude/commands")).expect("repo cmds");
    fs::create_dir_all(wt_dir.join(".claude/commands")).expect("wt cmds");
    fs::write(
        repo_dir.join(".claude/commands/fallback-repo.md"),
        "Repo fallback\n",
    )
    .expect("write repo fallback");
    fs::write(
        wt_dir.join(".claude/commands/fallback-wt.md"),
        "Working dir fallback\n",
    )
    .expect("write wt fallback");

    let db = open_db(temp.path());
    seed_project(&db.connection, 1, &repo_dir.to_string_lossy());
    seed_profile(&db.connection, 20, "claude", None);
    seed_session(&db.connection, 201, 1, 20, &wt_dir.to_string_lossy());

    let sessions = AgentSessionRegistry::new();
    let cache = AgentSlashCommandCache::new();

    let draft_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: None,
            agent_profile_id: Some(20),
            workspace_path: None,
        },
        None,
    )
    .expect("draft falls back to project.repo_path");
    assert!(draft_res.commands.iter().any(|c| c.name == "fallback-repo"));
    assert!(!draft_res.commands.iter().any(|c| c.name == "fallback-wt"));

    let session_res = list_agent_slash_commands_in_connection(
        &db.connection,
        &sessions,
        &cache,
        ListAgentSlashCommandsInput {
            project_id: 1,
            session_id: Some(201),
            agent_profile_id: None,
            workspace_path: None,
        },
        None,
    )
    .expect("session without workspace_path falls back to session.working_dir");
    assert!(session_res.commands.iter().any(|c| c.name == "fallback-wt"));
    assert!(!session_res
        .commands
        .iter()
        .any(|c| c.name == "fallback-repo"));
}
