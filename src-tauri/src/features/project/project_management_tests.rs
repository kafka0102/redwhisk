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
    SetProjectGlobalVisibilityInput, SetProjectPinnedInput,
};

fn create_test_project(data_dir: &Path, repos_dir: &Path, name: &str) -> i64 {
    let repo_dir = repos_dir.join(name);
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
    let created = ProjectService::create_project_in_data_dir(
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
    .expect("create project");
    assert!(!created.hidden_in_all);
    assert!(created.pinned_at.is_none());
    assert!(created.last_issue_activity_at.is_none());
    created.id
}

fn seed_issue_activity(data_dir: &Path, project_id: i64, timestamp_ms: i64) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");
    ProjectRepository::new(&database.connection)
        .touch_issue_activity(project_id, timestamp_ms)
        .expect("touch_issue_activity");
}

#[test]
fn set_project_global_visibility_persists_without_changing_activity_or_pin() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");
    seed_issue_activity(data_dir.path(), project_id, 12_345);
    let pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id,
            pinned: true,
        },
    )
    .expect("pin project");
    let pinned_at = pinned.pinned_at.expect("pinned timestamp");

    let hidden = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: true,
        },
    )
    .expect("set_project_global_visibility true");
    assert!(hidden.hidden_in_all);
    assert_eq!(hidden.pinned_at, Some(pinned_at));
    assert_eq!(hidden.last_issue_activity_at, Some(12_345));

    let shown = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: false,
        },
    )
    .expect("set_project_global_visibility false");
    assert!(!shown.hidden_in_all);
    assert_eq!(shown.pinned_at, Some(pinned_at));
    assert_eq!(shown.last_issue_activity_at, Some(12_345));
}

#[test]
fn set_project_global_visibility_rejects_missing_and_removed_projects() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    let missing_error = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id: 999_999,
            hidden_in_all: true,
        },
    )
    .expect_err("set_project_global_visibility must fail for missing project");
    assert_eq!(missing_error.code, CommandErrorCode::ProjectNotFound);

    ProjectService::remove_project_from_list_in_data_dir(data_dir.path(), project_id)
        .expect("remove project");
    let removed_error = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: true,
        },
    )
    .expect_err("set_project_global_visibility must fail for removed project");
    assert_eq!(removed_error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn set_project_pinned_uses_monotonic_timestamps_and_preserves_activity_and_visibility() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let first_id = create_test_project(data_dir.path(), repos_dir.path(), "first");
    let second_id = create_test_project(data_dir.path(), repos_dir.path(), "second");
    seed_issue_activity(data_dir.path(), first_id, 55_555);
    ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id: first_id,
            hidden_in_all: true,
        },
    )
    .expect("hide first project");

    let first_pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: first_id,
            pinned: true,
        },
    )
    .expect("pin first");
    let second_pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: second_id,
            pinned: true,
        },
    )
    .expect("pin second");

    let first_pinned_at = first_pinned.pinned_at.expect("first pinned_at");
    let second_pinned_at = second_pinned.pinned_at.expect("second pinned_at");
    assert!(
        second_pinned_at > first_pinned_at,
        "later pin must receive strictly larger pinned_at even in the same millisecond"
    );
    assert!(first_pinned.hidden_in_all);
    assert_eq!(first_pinned.last_issue_activity_at, Some(55_555));
    assert!(second_pinned.last_issue_activity_at.is_none());

    let listed = ProjectService::list_projects_in_data_dir(data_dir.path()).expect("list projects");
    assert_eq!(
        listed
            .projects
            .iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        vec![second_id, first_id]
    );
    assert!(listed.projects[1].hidden_in_all);
    assert_eq!(listed.projects[1].pinned_at, Some(first_pinned_at));
    assert_eq!(listed.projects[1].last_issue_activity_at, Some(55_555));

    let unpinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: second_id,
            pinned: false,
        },
    )
    .expect("unpin second");
    assert!(unpinned.pinned_at.is_none());
    assert!(unpinned.last_issue_activity_at.is_none());

    let listed_after_unpin =
        ProjectService::list_projects_in_data_dir(data_dir.path()).expect("list after unpin");
    assert_eq!(
        listed_after_unpin
            .projects
            .iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        vec![first_id, second_id]
    );
}

#[test]
fn set_project_pinned_rejects_missing_and_removed_projects() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    let missing_error = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: 999_999,
            pinned: true,
        },
    )
    .expect_err("set_project_pinned must fail for missing project");
    assert_eq!(missing_error.code, CommandErrorCode::ProjectNotFound);

    ProjectService::remove_project_from_list_in_data_dir(data_dir.path(), project_id)
        .expect("remove project");
    let removed_error = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id,
            pinned: true,
        },
    )
    .expect_err("set_project_pinned must fail for removed project");
    assert_eq!(removed_error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn touch_issue_activity_advances_monotonically() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    seed_issue_activity(data_dir.path(), project_id, 5_000);
    seed_issue_activity(data_dir.path(), project_id, 8_000);
    seed_issue_activity(data_dir.path(), project_id, 3_000);

    let loaded =
        ProjectService::project_summary_in_data_dir(data_dir.path(), project_id).expect("summary");
    assert_eq!(loaded.last_issue_activity_at, Some(8_000));
}

fn seed_agent_profile_for_project(data_dir: &Path, project_id: i64, profile_id: i64) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");
    database
        .connection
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

fn seed_agent_session_turn_state(
    data_dir: &Path,
    session_id: i64,
    project_id: i64,
    profile_id: i64,
    status: &str,
    is_turn_running: bool,
) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");
    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, provider_session_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at,
               started_at, del, display_mode, is_turn_running
             ) VALUES (
               ?1, ?2, ?1, ?3, 'provider-1', ?4, 'none',
               '/tmp/repo', 'codex', '', '/tmp/session.log', 1,
               1, 0, 'json', ?5
             )",
            params![
                session_id,
                project_id,
                profile_id,
                status,
                i64::from(is_turn_running),
            ],
        )
        .expect("insert session");
}

#[test]
fn project_management_blocks_remove_and_delete_when_running_turn_is_active() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "active-turn");
    seed_agent_profile_for_project(data_dir.path(), project_id, 101);
    seed_agent_session_turn_state(data_dir.path(), 501, project_id, 101, "running", true);

    let state = AppState::new(LocalDataService::new());
    let handle = Arc::new(RecordingStubHandle::new());
    state.agent_sessions.register(
        project_id,
        501,
        Arc::clone(&handle) as Arc<dyn AgentSessionHandle>,
    );

    let remove_err = execute_project_removal_with_guard(
        data_dir.path(),
        &state,
        project_id,
        ProjectRemovalAction::Remove,
    )
    .expect_err("active running turn must block project removal");
    assert_eq!(remove_err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(
        remove_err.reason.as_deref(),
        Some("projectRunningTurnActive")
    );
    assert_eq!(handle.shutdown_count(), 0);
    assert!(state.agent_sessions.contains(501));

    let delete_err = execute_project_removal_with_guard(
        data_dir.path(),
        &state,
        project_id,
        ProjectRemovalAction::Delete,
    )
    .expect_err("active running turn must block project deletion");
    assert_eq!(delete_err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(
        delete_err.reason.as_deref(),
        Some("projectRunningTurnActive")
    );
    assert_eq!(handle.shutdown_count(), 0);
    assert!(state.agent_sessions.contains(501));
    assert!(ProjectService::project_summary_in_data_dir(data_dir.path(), project_id).is_ok());
}

#[test]
fn project_management_reconciles_ghost_running_session_and_terminates_idle_runtime() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "ghost-turn");
    seed_agent_profile_for_project(data_dir.path(), project_id, 101);
    // 幽灵 running turn：未注册在 pty_sessions / agent_sessions 中，经对账后应置为 stopped
    seed_agent_session_turn_state(data_dir.path(), 601, project_id, 101, "running", true);
    // 空闲 running 会话：is_turn_running = 0，应允许移除并被 terminate_project_runtime 清理
    seed_agent_session_turn_state(data_dir.path(), 602, project_id, 101, "running", false);

    let state = AppState::new(LocalDataService::new());
    let idle_handle = Arc::new(RecordingStubHandle::new());
    state.agent_sessions.register(
        project_id,
        602,
        Arc::clone(&idle_handle) as Arc<dyn AgentSessionHandle>,
    );

    execute_project_removal_with_guard(
        data_dir.path(),
        &state,
        project_id,
        ProjectRemovalAction::Remove,
    )
    .expect("ghost running turn reconciled and idle session terminated");

    assert_eq!(idle_handle.shutdown_count(), 1);
    assert!(!state.agent_sessions.contains(602));
    let db = DatabaseConfig::new(data_dir.path())
        .open()
        .expect("open db");
    let converged: (String, i64, Option<i64>) = db
        .connection
        .query_row(
            "SELECT status, is_turn_running, closed_at FROM agent_sessions WHERE id = 602",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .expect("read converged session 602");
    assert_eq!(converged.0, "stopped");
    assert_eq!(converged.1, 0);
    assert!(converged.2.is_some());
    let removed_err = ProjectService::project_summary_in_data_dir(data_dir.path(), project_id)
        .expect_err("project should be removed");
    assert_eq!(removed_err.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn remove_project_from_list_stops_remaining_running_sessions_for_project_only() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let removed_pid = create_test_project(data_dir.path(), repos_dir.path(), "to-remove");
    let other_pid = create_test_project(data_dir.path(), repos_dir.path(), "other");
    seed_agent_profile_for_project(data_dir.path(), removed_pid, 201);
    seed_agent_profile_for_project(data_dir.path(), other_pid, 202);
    seed_agent_session_turn_state(data_dir.path(), 701, removed_pid, 201, "running", true);
    seed_agent_session_turn_state(data_dir.path(), 702, other_pid, 202, "running", true);

    ProjectService::remove_project_from_list_in_data_dir(data_dir.path(), removed_pid)
        .expect("remove project");

    let db = DatabaseConfig::new(data_dir.path())
        .open()
        .expect("open db");
    let removed_row: (String, i64, Option<i64>) = db
        .connection
        .query_row(
            "SELECT status, is_turn_running, closed_at FROM agent_sessions WHERE id = 701",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .expect("removed row");
    assert_eq!(removed_row.0, "stopped");
    assert_eq!(removed_row.1, 0);
    assert!(removed_row.2.is_some());

    let other_row: (String, i64) = db
        .connection
        .query_row(
            "SELECT status, is_turn_running FROM agent_sessions WHERE id = 702",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("other row");
    assert_eq!(other_row, ("running".to_string(), 1));
}
