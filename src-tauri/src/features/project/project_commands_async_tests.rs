use std::fs;
use std::process::Command;
use std::sync::{Arc, RwLock};

use tempfile::TempDir;

use super::run_project_blocking_in_data_dir;
use crate::features::project::ProjectService;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandErrorCode;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
    UpdateProjectSettingsInput,
};

fn poisoned_local_data() -> Arc<RwLock<LocalDataService>> {
    let shared = Arc::new(RwLock::new(LocalDataService::new()));
    let cloned = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = cloned.write().expect("lock to poison");
        panic!("intentional poison");
    })
    .join();
    shared
}

fn create_git_repo(dir: &std::path::Path) -> String {
    fs::create_dir_all(dir).expect("repo dir");
    assert!(Command::new("git")
        .arg("init")
        .arg(dir)
        .status()
        .expect("git init")
        .success());
    dir.to_string_lossy().to_string()
}

#[test]
fn run_project_blocking_in_data_dir_initializes_shared_local_data_and_reuses_cache() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo_path = create_git_repo(&repos.path().join("demo"));
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));

    let created = tauri::async_runtime::block_on(run_project_blocking_in_data_dir(
        Arc::clone(&local_data),
        data_dir.path().to_path_buf(),
        {
            let repo_path = repo_path.clone();
            move |dir| {
                ProjectService::create_project_in_data_dir(
                    dir,
                    CreateProjectInput {
                        name: "Demo".to_string(),
                        repo_path,
                        worktree_location: ProjectWorktreeLocation::RepoSibling,
                        worktree_setup_command: String::new(),
                        completion_action: None,
                        pr_target: None,
                        pr_draft: None,
                        confirm_completion_action: None,
                        issue_source: CreateProjectIssueSourceInput::default(),
                    },
                )
            }
        },
    ))
    .expect("create_project via blocking helper should succeed");

    assert_eq!(created.name, "Demo");
    assert!(local_data
        .read()
        .expect("lock")
        .is_initialized(data_dir.path()));

    let updated = tauri::async_runtime::block_on(run_project_blocking_in_data_dir(
        Arc::clone(&local_data),
        data_dir.path().to_path_buf(),
        move |dir| {
            ProjectService::update_project_settings_in_data_dir(
                dir,
                UpdateProjectSettingsInput {
                    project_id: created.id,
                    name: "Demo Renamed".to_string(),
                    repo_path,
                    worktree_location: ProjectWorktreeLocation::RepoSibling,
                    worktree_setup_command: String::new(),
                    completion_action: None,
                    pr_target: None,
                    pr_draft: None,
                    confirm_completion_action: None,
                    default_workflow_id: None,
                },
            )
        },
    ))
    .expect("update_project_settings via blocking helper should reuse cache and succeed");

    assert_eq!(updated.name, "Demo Renamed");
}

#[test]
fn run_project_blocking_in_data_dir_maps_poisoned_lock_and_join_panic() {
    let data_dir = TempDir::new().expect("data dir");
    let poisoned = poisoned_local_data();

    let lock_err = tauri::async_runtime::block_on(run_project_blocking_in_data_dir(
        poisoned,
        data_dir.path().to_path_buf(),
        |_| Ok(()),
    ))
    .expect_err("poisoned lock should fail");
    assert_eq!(lock_err.code, CommandErrorCode::ProjectPersistenceFailed);
    assert_eq!(lock_err.message, "Project persistence failed.");
    assert_eq!(lock_err.reason.as_deref(), Some("saveFailed"));

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let join_err = tauri::async_runtime::block_on(run_project_blocking_in_data_dir(
        local_data,
        data_dir.path().to_path_buf(),
        |_| -> Result<(), _> { panic!("boom inside project blocking") },
    ))
    .expect_err("blocking panic should map to JoinError");
    assert_eq!(join_err.code, CommandErrorCode::ProjectPersistenceFailed);
    assert_eq!(join_err.message, "Project operation failed.");
    assert_eq!(join_err.reason.as_deref(), Some("joinFailed"));
}
