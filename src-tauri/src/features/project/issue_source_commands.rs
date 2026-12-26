use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use tauri::State;

use super::commands::resolve_project_data_dir;
use super::issue_source::{
    get_project_issue_source_settings_in_data_dir, inspect_project_issue_connection_in_data_dir,
    update_project_issue_source_settings_in_data_dir,
};
use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_issue_source::{
    ProjectIssueSourceSettings, UpdateProjectIssueSourceSettingsInput,
};

#[tauri::command]
pub async fn get_project_issue_source_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<ProjectIssueSourceSettings, CommandError> {
    run_issue_source_settings_blocking(
        &app,
        &state,
        "loadFailed",
        "loadFailed",
        "Failed to load project issue source settings.",
        move |data_dir| get_project_issue_source_settings_in_data_dir(data_dir, project_id),
    )
    .await
}

#[tauri::command]
pub async fn update_project_issue_source_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateProjectIssueSourceSettingsInput,
) -> Result<ProjectIssueSourceSettings, CommandError> {
    let app_handle = app.clone();
    run_issue_source_settings_blocking(
        &app,
        &state,
        "saveFailed",
        "saveFailed",
        "Failed to save project issue source settings.",
        move |data_dir| {
            update_project_issue_source_settings_with_emit(
                &data_dir,
                input,
                |project_id, reason| {
                    super::commands::emit_project_list_changed(&app_handle, project_id, reason);
                },
            )
        },
    )
    .await
}

fn update_project_issue_source_settings_with_emit(
    data_dir: &Path,
    input: UpdateProjectIssueSourceSettingsInput,
    emit_project_list_changed: impl FnOnce(i64, &str),
) -> Result<ProjectIssueSourceSettings, CommandError> {
    let updated = update_project_issue_source_settings_in_data_dir(data_dir, input)?;
    emit_project_list_changed(updated.project_id, "issue_source_settings");
    Ok(updated)
}

#[tauri::command]
pub async fn inspect_project_issue_connection(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<ProjectIssueSourceSettings, CommandError> {
    run_issue_source_settings_blocking(
        &app,
        &state,
        "loadFailed",
        "joinFailed",
        "Failed to inspect the issue connection.",
        move |data_dir| inspect_project_issue_connection_in_data_dir(data_dir, project_id),
    )
    .await
}

fn issue_source_settings_persistence_error(
    reason: &'static str,
    message: &'static str,
    cause: impl Into<String>,
) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectPersistenceFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

async fn run_issue_source_settings_blocking_in_data_dir<T, F>(
    local_data: Arc<RwLock<LocalDataService>>,
    data_dir: PathBuf,
    lock_reason: &'static str,
    join_reason: &'static str,
    message: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, || {
            issue_source_settings_persistence_error(
                lock_reason,
                message,
                "local_data mutex poisoned",
            )
        })?;
        task(data_dir)
    })
    .await
    .map_err(|error| {
        issue_source_settings_persistence_error(join_reason, message, error.to_string())
    })?
}

async fn run_issue_source_settings_blocking<T, F>(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    lock_reason: &'static str,
    join_reason: &'static str,
    message: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    let data_dir = resolve_project_data_dir(app)?;
    run_issue_source_settings_blocking_in_data_dir(
        state.local_data.clone(),
        data_dir,
        lock_reason,
        join_reason,
        message,
        task,
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;
    use std::sync::{Arc, RwLock};

    use serde_json::json;
    use tempfile::TempDir;

    use super::{
        get_project_issue_source_settings_in_data_dir,
        run_issue_source_settings_blocking_in_data_dir,
        update_project_issue_source_settings_with_emit,
    };
    use crate::features::project::ProjectService;
    use crate::local_data_service::LocalDataService;
    use crate::types::errors::CommandErrorCode;
    use crate::types::project::{
        CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
    };
    use crate::types::project_issue_source::{
        IssueSourceMode, UpdateProjectIssueSourceSettingsInput,
    };

    fn create_project(data_dir: &std::path::Path, repos: &TempDir) -> i64 {
        let repo_path = repos.path().join("app");
        fs::create_dir_all(&repo_path).expect("repo dir");
        assert!(Command::new("git")
            .arg("init")
            .arg(&repo_path)
            .status()
            .expect("git init")
            .success());
        ProjectService::create_project_in_data_dir(
            data_dir,
            CreateProjectInput {
                name: "App".to_string(),
                repo_path: repo_path.to_string_lossy().to_string(),
                worktree_location: ProjectWorktreeLocation::RepoSibling,
                worktree_setup_command: String::new(),
                completion_action: None,
                pr_target: None,
                pr_draft: None,
                confirm_completion_action: None,
                issue_source: CreateProjectIssueSourceInput::default(),
            },
        )
        .expect("create project")
        .id
    }

    #[test]
    fn update_project_issue_source_settings_emits_project_list_changed_on_success() {
        let data_dir = TempDir::new().expect("data dir");
        let repos = TempDir::new().expect("repos");
        let project_id = create_project(data_dir.path(), &repos);
        let input: UpdateProjectIssueSourceSettingsInput = serde_json::from_value(json!({
            "projectId": project_id,
            "issueSourceMode": "mixed",
        }))
        .expect("input");

        let mut emitted = Vec::new();
        let updated =
            update_project_issue_source_settings_with_emit(data_dir.path(), input, |id, reason| {
                emitted.push((id, reason.to_string()));
            })
            .expect("update should succeed");

        assert_eq!(updated.issue_source_mode, IssueSourceMode::Mixed);
        assert_eq!(
            emitted,
            vec![(project_id, "issue_source_settings".to_string())]
        );
    }

    #[test]
    fn update_project_issue_source_settings_does_not_emit_on_failure() {
        let data_dir = TempDir::new().expect("data dir");
        let repos = TempDir::new().expect("repos");
        let project_id = create_project(data_dir.path(), &repos);

        let invalid_input: UpdateProjectIssueSourceSettingsInput = serde_json::from_value(json!({
            "projectId": project_id,
            "issueSourceMode": "invalid_mode",
        }))
        .expect("invalid input");
        let mut emitted = Vec::new();
        let invalid_err = update_project_issue_source_settings_with_emit(
            data_dir.path(),
            invalid_input,
            |id, reason| {
                emitted.push((id, reason.to_string()));
            },
        )
        .expect_err("update_project_issue_source_settings must fail on invalid mode");
        assert_eq!(invalid_err.code, CommandErrorCode::ProjectValidationFailed);
        assert!(emitted.is_empty(), "failure must not emit event");

        let missing_input: UpdateProjectIssueSourceSettingsInput = serde_json::from_value(json!({
            "projectId": 999_999,
            "issueSourceMode": "remote",
        }))
        .expect("missing input");
        let missing_err = update_project_issue_source_settings_with_emit(
            data_dir.path(),
            missing_input,
            |id, reason| {
                emitted.push((id, reason.to_string()));
            },
        )
        .expect_err("update_project_issue_source_settings must fail on missing project");
        assert_eq!(missing_err.code, CommandErrorCode::ProjectNotFound);
        assert!(emitted.is_empty(), "missing project must not emit event");
    }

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

    #[test]
    fn run_issue_source_settings_blocking_initializes_local_data_and_handles_missing_project() {
        let data_dir = TempDir::new().expect("data dir");
        let repos = TempDir::new().expect("repos");
        let local_data = Arc::new(RwLock::new(LocalDataService::new()));

        let missing_err =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                Arc::clone(&local_data),
                data_dir.path().to_path_buf(),
                "loadFailed",
                "loadFailed",
                "Failed to load project issue source settings.",
                |dir| get_project_issue_source_settings_in_data_dir(dir, 999_999),
            ))
            .expect_err("missing project must fail after initializing db");
        assert_eq!(missing_err.code, CommandErrorCode::ProjectNotFound);
        assert!(local_data
            .read()
            .expect("lock")
            .is_initialized(data_dir.path()));

        let project_id = create_project(data_dir.path(), &repos);
        let input: UpdateProjectIssueSourceSettingsInput = serde_json::from_value(json!({
            "projectId": project_id,
            "issueSourceMode": "remote",
        }))
        .expect("input");
        let updated =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                Arc::clone(&local_data),
                data_dir.path().to_path_buf(),
                "saveFailed",
                "saveFailed",
                "Failed to save project issue source settings.",
                move |dir| update_project_issue_source_settings_with_emit(&dir, input, |_, _| {}),
            ))
            .expect("update should succeed");
        assert_eq!(updated.issue_source_mode, IssueSourceMode::Remote);

        let loaded =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                local_data,
                data_dir.path().to_path_buf(),
                "loadFailed",
                "loadFailed",
                "Failed to load project issue source settings.",
                move |dir| get_project_issue_source_settings_in_data_dir(dir, project_id),
            ))
            .expect("load should succeed");
        assert_eq!(loaded.issue_source_mode, IssueSourceMode::Remote);
    }

    #[test]
    fn run_issue_source_settings_blocking_maps_poisoned_lock_and_join_panic() {
        let data_dir = TempDir::new().expect("data dir");
        let poisoned = poisoned_local_data();

        let lock_err =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                poisoned,
                data_dir.path().to_path_buf(),
                "loadFailed",
                "loadFailed",
                "Failed to load project issue source settings.",
                |_| Ok(()),
            ))
            .expect_err("poisoned lock must fail");
        assert_eq!(lock_err.code, CommandErrorCode::ProjectPersistenceFailed);
        assert_eq!(lock_err.reason.as_deref(), Some("loadFailed"));
        assert_eq!(
            lock_err.message,
            "Failed to load project issue source settings."
        );

        let local_data = Arc::new(RwLock::new(LocalDataService::new()));
        let join_err =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                Arc::clone(&local_data),
                data_dir.path().to_path_buf(),
                "saveFailed",
                "saveFailed",
                "Failed to save project issue source settings.",
                |_| -> Result<(), _> { panic!("boom inside issue source settings") },
            ))
            .expect_err("blocking panic must fail");
        assert_eq!(join_err.code, CommandErrorCode::ProjectPersistenceFailed);
        assert_eq!(join_err.reason.as_deref(), Some("saveFailed"));

        let inspect_join_err =
            tauri::async_runtime::block_on(run_issue_source_settings_blocking_in_data_dir(
                local_data,
                data_dir.path().to_path_buf(),
                "loadFailed",
                "joinFailed",
                "Failed to inspect the issue connection.",
                |_| -> Result<(), _> { panic!("boom inside inspect") },
            ))
            .expect_err("inspect blocking panic must map to joinFailed");
        assert_eq!(
            inspect_join_err.code,
            CommandErrorCode::ProjectPersistenceFailed
        );
        assert_eq!(inspect_join_err.reason.as_deref(), Some("joinFailed"));
        assert_eq!(
            inspect_join_err.message,
            "Failed to inspect the issue connection."
        );
    }
}
