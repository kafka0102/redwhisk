use tauri::State;

use super::commands::{
    build_agent_session_service, open_initialized_agent_session_database,
    prepare_agent_session_data_dir,
};
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::agent_session_original::{
    OpenOriginalAgentSessionInput, OpenOriginalAgentSessionResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[tauri::command]
pub async fn open_original_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OpenOriginalAgentSessionInput,
) -> Result<OpenOriginalAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        service.open_original_agent_session(&data_dir, input, &project_terminals, &pty_sessions)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to open the original Agent session.",
        )
        .with_reason("originalSessionSpawnFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("open_original_agent_session")
}
