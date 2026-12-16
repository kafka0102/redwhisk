use std::path::Path;

use tauri::State;

use super::commands::{
    open_agent_session_database_at, open_initialized_agent_session_database,
    prepare_agent_session_data_dir,
};
use super::launch_preference::read_last_used_agent_launch_from_connection;
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::agent_launch_preference::LastUsedAgentLaunchPreference;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

/// 查询全局最近一次成功启动的 Agent 配置与模型偏好。
#[tauri::command]
pub async fn get_last_used_agent_launch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<LastUsedAgentLaunchPreference, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        read_last_used_agent_launch_from_connection(&database.connection)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to read last used agent launch preference.",
        )
        .with_reason("lastUsedAgentLaunchReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("get_last_used_agent_launch")
}

pub fn get_last_used_agent_launch_in_data_dir(
    data_dir: impl AsRef<Path>,
) -> Result<LastUsedAgentLaunchPreference, CommandError> {
    let database = open_agent_session_database_at(data_dir.as_ref())?;
    read_last_used_agent_launch_from_connection(&database.connection)
}
