use std::path::PathBuf;

use tauri::State;

use super::service::{
    delete_agent_team_in_data_dir, duplicate_agent_team_in_data_dir,
    get_agent_team_delete_impact_in_data_dir, get_agent_team_in_data_dir,
    get_team_member_delete_impact_in_data_dir, list_agent_teams_in_data_dir,
    save_agent_team_in_data_dir, set_default_agent_team_in_data_dir,
};
use crate::app_state::AppState;
use crate::types::agent_team::{
    AgentTeamDeleteImpact, AgentTeamListResponse, AgentTeamRecord, DeleteAgentTeamInput,
    DuplicateAgentTeamInput, GetAgentTeamDeleteImpactInput, GetAgentTeamInput,
    GetTeamMemberDeleteImpactInput, SaveAgentTeamInput, SetDefaultAgentTeamInput,
    TeamMemberDeleteImpact,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[tauri::command]
pub async fn list_agent_teams(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AgentTeamListResponse, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || list_agent_teams_in_data_dir(data_dir))
        .await
        .map_err(|error| join_error("Failed to list agent teams.", error))?
}

#[tauri::command]
pub async fn get_agent_team(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || get_agent_team_in_data_dir(data_dir, input))
        .await
        .map_err(|error| join_error("Failed to load agent team.", error))?
}

#[tauri::command]
pub async fn save_agent_team(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || save_agent_team_in_data_dir(data_dir, input))
        .await
        .map_err(|error| join_error("Failed to save agent team.", error))?
}

#[tauri::command]
pub async fn duplicate_agent_team(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DuplicateAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || duplicate_agent_team_in_data_dir(data_dir, input))
        .await
        .map_err(|error| join_error("Failed to duplicate agent team.", error))?
}

#[tauri::command]
pub async fn set_default_agent_team(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetDefaultAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        set_default_agent_team_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to set default agent team.", error))?
}

#[tauri::command]
pub async fn get_agent_team_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetAgentTeamDeleteImpactInput,
) -> Result<AgentTeamDeleteImpact, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_agent_team_delete_impact_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to inspect agent team delete impact.", error))?
}

#[tauri::command]
pub async fn delete_agent_team(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteAgentTeamInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || delete_agent_team_in_data_dir(data_dir, input))
        .await
        .map_err(|error| join_error("Failed to delete agent team.", error))?
}

#[tauri::command]
pub async fn get_team_member_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetTeamMemberDeleteImpactInput,
) -> Result<TeamMemberDeleteImpact, CommandError> {
    let data_dir = prepare_agent_team_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_team_member_delete_impact_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to inspect team member delete impact.", error))?
}

fn prepare_agent_team_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to resolve application data directory.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to acquire local data lock.",
            )
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    Ok(data_dir)
}

fn join_error(message: &str, error: tauri::Error) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
