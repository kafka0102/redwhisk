use std::fs;

use rusqlite::params;
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::features::project::ProjectService;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::DeleteAgentSessionInput;
use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
use crate::types::project_terminal::{
    CreateTemporaryProjectTerminalInput, ReadProjectTerminalInput,
};

#[test]
fn delete_standalone_session_removes_log_replay_and_attachments() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");

    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/repo', 1, 1)",
            [],
        )
        .expect("insert project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert profile");

    let log_path = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .join("standalone.jsonl");
    let replay_path = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .join("standalone.jsonl");
    let attachment_file = data_dir
        .join("agent-attachments")
        .join("55")
        .join("preview.png");
    let other_attachment = data_dir
        .join("agent-attachments")
        .join("56")
        .join("keep.png");

    for path in [&log_path, &replay_path, &attachment_file, &other_attachment] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"data").expect("write");
    }

    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
               55, 1, NULL, 'Standalone', 101, 'p-55',
               'closed', 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?1, ?2,
               1, 2, 1, 3, 0
             )",
            params![
                log_path.to_string_lossy().to_string(),
                replay_path.to_string_lossy().to_string(),
            ],
        )
        .expect("insert standalone session");

    let service = AgentSessionService::new(
        IssueRepository::new(&database.connection),
        ProjectRepository::new(&database.connection),
        AgentProfileRepository::new(&database.connection),
        AgentSessionRepository::new(&database.connection),
    );

    service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: 55,
                delete_worktree: false,
            },
            None,
            None,
        )
        .expect("delete standalone session");

    assert!(!log_path.exists(), "log_path must be deleted");
    assert!(!replay_path.exists(), "runtime_log_path must be deleted");
    assert!(
        !data_dir.join("agent-attachments").join("55").exists(),
        "session attachments dir must be deleted"
    );
    assert!(
        other_attachment.is_file(),
        "sibling session attachments must remain"
    );
}

#[test]
fn delete_standalone_session_closes_associated_temporary_terminals() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let repo_dir = temp.path().join("repo");
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");

    let project = ProjectService::create_project_in_data_dir(
        &data_dir,
        CreateProjectInput {
            name: "repo".to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            ..Default::default()
        },
    )
    .expect("create project");

    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");

    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex', 'codex', 'codex', 'project', ?1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![project.id],
        )
        .expect("insert profile");

    let log_path = data_dir.join("standalone.jsonl");
    fs::write(&log_path, b"").expect("write log");
    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
               77, ?1, NULL, 'Standalone', 101, 'p-77',
               'stopped', 'none', ?2, 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?3, NULL,
               1, 2, 1, 3, 0
             )",
            params![
                project.id,
                repo_dir.to_string_lossy().to_string(),
                log_path.to_string_lossy().to_string(),
            ],
        )
        .expect("insert standalone session");

    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let registry = ProjectTerminalRegistry::new();
    let created = ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
        &data_dir,
        CreateTemporaryProjectTerminalInput {
            project_id: project.id,
            agent_session_id: 77,
        },
        &registry,
        &pty,
    )
    .expect("create temporary terminal");
    assert!(pty.contains(created.session_id));

    let service = AgentSessionService::new(
        IssueRepository::new(&database.connection),
        ProjectRepository::new(&database.connection),
        AgentProfileRepository::new(&database.connection),
        AgentSessionRepository::new(&database.connection),
    );
    service
        .delete_standalone_session_with_all_runtimes(
            DeleteAgentSessionInput {
                project_id: project.id,
                session_id: 77,
                delete_worktree: false,
            },
            Some(&pty),
            None,
            Some(&registry),
        )
        .expect("delete standalone session");

    assert!(!pty.contains(created.session_id));
    let snapshot_err = ProjectTerminalService::read_terminal_snapshot(
        ReadProjectTerminalInput {
            project_id: project.id,
            session_id: created.session_id,
            max_bytes: Some(1024),
        },
        &registry,
        &pty,
    )
    .expect_err("deleted standalone session terminal must be removed");
    assert_eq!(snapshot_err.reason.as_deref(), Some("terminalNotFound"));
}
