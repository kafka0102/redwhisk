use std::fs;

use rusqlite::params;
use tempfile::tempdir;

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::DeleteAgentSessionInput;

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
