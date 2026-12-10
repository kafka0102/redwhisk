use std::fs;
use std::path::Path;
use std::sync::Arc;

use rusqlite::params;
use tempfile::TempDir;

use super::commands_guard::{execute_project_removal_with_guard, ProjectRemovalAction};
use super::ProjectService;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::app_state::AppState;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandErrorCode;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
};

fn create_project(data_dir: &Path, repos_dir: &Path, name: &str) -> i64 {
    let repo_dir = repos_dir.join(name);
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
    ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: name.to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            confirm_completion_action: None,
            pr_target: None,
            pr_draft: None,
            completion_action: None,
            issue_source: CreateProjectIssueSourceInput::default(),
        },
    )
    .expect("create project")
    .id
}

fn seed_profile(data_dir: &Path, project_id: i64, profile_id: i64) {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![profile_id, project_id],
        )
        .expect("insert profile");
}

fn seed_session(
    data_dir: &Path,
    session_id: i64,
    project_id: i64,
    profile_id: i64,
    status: &str,
    is_turn_running: bool,
    del: i64,
) {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, provider_session_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at,
               started_at, del, display_mode, is_turn_running
             ) VALUES (
               ?1, ?2, ?1, ?3, 'provider-1', ?4, 'none',
               '/tmp/repo', 'codex', '', '/tmp/session.log', 1,
               1, ?6, 'json', ?5
             )",
            params![
                session_id,
                project_id,
                profile_id,
                status,
                i64::from(is_turn_running),
                del,
            ],
        )
        .expect("insert session");
}

#[test]
fn guard_allows_delete_after_ghost_reconcile_and_cleans_storage_and_runtime() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_project(data_dir.path(), repos_dir.path(), "delete-ghost");
    seed_profile(data_dir.path(), project_id, 201);
    seed_session(data_dir.path(), 701, project_id, 201, "running", true, 0);
    seed_session(data_dir.path(), 702, project_id, 201, "running", false, 0);

    let runtime_log_dir = data_dir
        .path()
        .join("session-logs")
        .join("runtime")
        .join(format!("project-{project_id}"));
    fs::create_dir_all(&runtime_log_dir).expect("create runtime log dir");
    fs::write(runtime_log_dir.join("s.jsonl"), b"log").expect("write log");

    let state = AppState::new(LocalDataService::new());
    let idle_handle = Arc::new(RecordingStubHandle::new());
    state.agent_sessions.register(
        project_id,
        702,
        Arc::clone(&idle_handle) as Arc<dyn AgentSessionHandle>,
    );

    execute_project_removal_with_guard(
        data_dir.path(),
        &state,
        project_id,
        ProjectRemovalAction::Delete,
    )
    .expect("delete project should reconcile ghost and terminate idle runtime");

    assert_eq!(idle_handle.shutdown_count(), 1);
    assert!(!state.agent_sessions.contains(702));
    assert!(!runtime_log_dir.exists());

    let missing_err = execute_project_removal_with_guard(
        data_dir.path(),
        &state,
        project_id,
        ProjectRemovalAction::Delete,
    )
    .expect_err("deleted project must return ProjectNotFound");
    assert_eq!(missing_err.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn has_active_running_turn_by_project_filters_deleted_non_running_and_idle_turns() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_project(data_dir.path(), repos_dir.path(), "turn-filter");
    seed_profile(data_dir.path(), project_id, 301);

    seed_session(data_dir.path(), 801, project_id, 301, "running", true, 1);
    seed_session(data_dir.path(), 802, project_id, 301, "stopped", true, 0);
    seed_session(data_dir.path(), 803, project_id, 301, "running", false, 0);

    let db = DatabaseConfig::new(data_dir.path())
        .open()
        .expect("open db");
    let repo = ProjectRepository::new(&db.connection);
    assert!(!repo
        .has_active_running_turn_by_project(project_id)
        .expect("query"));

    seed_session(data_dir.path(), 804, project_id, 301, "running", true, 0);
    assert!(repo
        .has_active_running_turn_by_project(project_id)
        .expect("query with active standalone turn"));
}
