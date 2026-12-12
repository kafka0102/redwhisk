use std::path::Path;

use tauri::State;

use super::commands::prepare_project_data_dir;
use super::issue_source::{
    get_project_issue_source_settings_in_data_dir, inspect_project_issue_connection_in_data_dir,
    update_project_issue_source_settings_in_data_dir,
};
use crate::app_state::AppState;
use crate::types::errors::CommandError;
use crate::types::project_issue_source::{
    ProjectIssueSourceSettings, UpdateProjectIssueSourceSettingsInput,
};

#[tauri::command]
pub fn get_project_issue_source_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<ProjectIssueSourceSettings, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    get_project_issue_source_settings_in_data_dir(data_dir, project_id)
}

#[tauri::command]
pub fn update_project_issue_source_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateProjectIssueSourceSettingsInput,
) -> Result<ProjectIssueSourceSettings, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    update_project_issue_source_settings_with_emit(&data_dir, input, |project_id, reason| {
        super::commands::emit_project_list_changed(&app, project_id, reason);
    })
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
    let data_dir = prepare_project_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        inspect_project_issue_connection_in_data_dir(data_dir, project_id)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            crate::types::errors::CommandErrorCode::ProjectPersistenceFailed,
            "Failed to inspect the issue connection.",
        )
        .with_reason("joinFailed")
        .with_detail(
            crate::types::errors::ErrorDetail::new("Cause")
                .with_value("message", error.to_string()),
        )
    })?
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;

    use serde_json::json;
    use tempfile::TempDir;

    use super::update_project_issue_source_settings_with_emit;
    use crate::features::project::ProjectService;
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
}
