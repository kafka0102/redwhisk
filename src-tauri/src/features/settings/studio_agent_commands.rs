use tauri::State;

use super::commands::prepare_settings_data_dir_for_hooks;
use super::studio_agent_service::{
    discover_local_agent_clis_in_data_dir, get_agent_profile_delete_impact_in_data_dir,
};
use crate::app_state::AppState;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::studio_agent::{
    AgentProfileDeleteImpact, DiscoverLocalAgentClisResponse, GetAgentProfileDeleteImpactInput,
};

#[tauri::command]
pub async fn discover_local_agent_clis(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<DiscoverLocalAgentClisResponse, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || discover_local_agent_clis_in_data_dir(data_dir))
        .await
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to discover local agent CLIs.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
}

#[tauri::command]
pub async fn get_agent_profile_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetAgentProfileDeleteImpactInput,
) -> Result<AgentProfileDeleteImpact, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_agent_profile_delete_impact_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to inspect agent profile delete impact.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}
