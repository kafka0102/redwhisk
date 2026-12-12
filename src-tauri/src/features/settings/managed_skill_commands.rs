use tauri::State;

use super::commands::prepare_settings_data_dir_for_hooks;
use crate::agent_skill::managed::installer::{
    install_skill_from_git_in_data_dir, install_skill_from_zip_in_data_dir,
    update_managed_skill_in_data_dir,
};
use crate::agent_skill::managed::lifecycle::{
    get_saved_agent_skill_delete_impact_in_data_dir, read_saved_agent_skill_content_in_data_dir,
    update_managed_skill_content_in_data_dir,
};
use crate::app_state::AppState;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::{
    GetSavedAgentSkillDeleteImpactInput, InstallSkillFromGitInput, InstallSkillFromZipInput,
    InstallSkillResult, ReadSavedAgentSkillContentInput, SavedAgentSkillContentResponse,
    SavedAgentSkillDeleteImpact, UpdateManagedSkillContentInput, UpdateManagedSkillContentResult,
    UpdateManagedSkillInput, UpdateManagedSkillResult,
};

#[tauri::command]
pub async fn install_skill_from_git(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: InstallSkillFromGitInput,
) -> Result<InstallSkillResult, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        install_skill_from_git_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to install skill from git repository.", error))?
}

#[tauri::command]
pub async fn install_skill_from_zip(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: InstallSkillFromZipInput,
) -> Result<InstallSkillResult, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        install_skill_from_zip_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to install skill from ZIP archive.", error))?
}

#[tauri::command]
pub async fn update_managed_skill(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateManagedSkillInput,
) -> Result<UpdateManagedSkillResult, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || update_managed_skill_in_data_dir(data_dir, input))
        .await
        .map_err(|error| join_error("Failed to update managed skill.", error))?
}

#[tauri::command]
pub async fn read_saved_agent_skill_content(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ReadSavedAgentSkillContentInput,
) -> Result<SavedAgentSkillContentResponse, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_saved_agent_skill_content_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to read saved agent skill content.", error))?
}

#[tauri::command]
pub async fn update_managed_skill_content(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateManagedSkillContentInput,
) -> Result<UpdateManagedSkillContentResult, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        update_managed_skill_content_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to update managed skill content.", error))?
}

#[tauri::command]
pub async fn get_saved_agent_skill_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetSavedAgentSkillDeleteImpactInput,
) -> Result<SavedAgentSkillDeleteImpact, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_saved_agent_skill_delete_impact_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to inspect saved agent skill delete impact.", error))?
}

fn join_error(message: &str, error: tauri::Error) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
