use tauri::{Emitter, State};

use super::commands::{
    build_agent_session_service, emit_agent_session_list_changed, prepare_agent_session_data_dir,
};
use crate::agent::provider_factory::DefaultAgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::logging::CommandResultExt;
use crate::types::agent_session::{
    StandaloneSessionStartProgressEvent, StartStandaloneAgentSessionInput,
    StartStandaloneAgentSessionResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub const STANDALONE_SESSION_START_PROGRESS_EVENT: &str = "standalone-session-start-progress";

#[tauri::command]
pub async fn start_standalone_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: StartStandaloneAgentSessionInput,
) -> Result<StartStandaloneAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let agent_event_broadcaster = state.agent_event_broadcaster.clone();
    let project_id = input.project_id;
    let event_data_dir = data_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let database = crate::db::connection::DatabaseConfig::new(&data_dir)
            .open()
            .map_err(CommandError::from)?;
        crate::db::migrations::MigrationRunner::default()
            .run(&database.connection)
            .map_err(|error| {
                CommandError::new(
                    CommandErrorCode::AgentSessionPersistenceFailed,
                    "Agent Session startup failed.",
                )
                .with_reason("startFailed")
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })?;
        let service = build_agent_session_service(&database.connection);
        let app_for_progress = app.clone();
        let progress = move |event: StandaloneSessionStartProgressEvent| {
            emit_standalone_session_start_progress(&app_for_progress, &event);
        };
        let result = service.start_standalone_agent_session_with_runtime_progress(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
            &agent_event_broadcaster,
            &DefaultAgentSessionProviderFactory,
            Some(&progress),
        )?;
        emit_agent_session_list_changed(
            &app,
            project_id,
            Some(result.session_id),
            "session_started",
        );
        crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
            &app,
            &event_data_dir,
            project_id,
        );
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Agent Session startup failed.",
        )
        .with_reason("startFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("start_standalone_agent_session")
}

fn emit_standalone_session_start_progress(
    app: &tauri::AppHandle,
    event: &StandaloneSessionStartProgressEvent,
) {
    let _ = app.emit(STANDALONE_SESSION_START_PROGRESS_EVENT, event);
}

pub(super) fn shutdown_runtime_sessions(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    session_ids: &[i64],
) {
    for session_id in session_ids {
        if pty_sessions.contains(*session_id) {
            let _ = pty_sessions.kill(*session_id);
        }
        if let Some(handle) = agent_sessions.unregister(*session_id) {
            handle.shutdown();
        }
        ProjectTerminalService::close_temporary_terminals_for_agent_session(
            project_terminals,
            pty_sessions,
            *session_id,
        );
    }
}
