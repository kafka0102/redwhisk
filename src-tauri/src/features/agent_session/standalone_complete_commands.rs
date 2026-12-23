use tauri::State;

use super::commands::{
    build_agent_session_service, emit_agent_session_list_changed,
    open_initialized_agent_session_database, prepare_agent_session_data_dir,
};
use crate::app_state::AppState;
use crate::features::issue::emit_completion_progress;
use crate::logging::CommandResultExt;
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, CompleteStandaloneAgentSessionResult,
    DetectStandaloneAgentCommitCompletionInput, DetectStandaloneAgentCommitCompletionResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_completion::CompleteIssueFlowAction;

#[tauri::command]
pub async fn complete_standalone_agent_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CompleteStandaloneAgentSessionInput,
) -> Result<CompleteStandaloneAgentSessionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let project_id = input.project_id;
    let session_id = input.session_id;
    let event_data_dir = data_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        let emit_progress = |event| emit_completion_progress(&app, &event);
        let result = service.complete_standalone_agent_session_with_progress(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
            Some(&project_terminals),
            Some(&emit_progress),
        )?;
        if result.action == CompleteIssueFlowAction::Completed {
            emit_agent_session_list_changed(&app, project_id, Some(session_id), "session_closed");
            if result.worktree_cleaned {
                super::workspace_commands::emit_code_workspace_roots_updated(
                    &app,
                    &event_data_dir,
                    project_id,
                );
            }
        }
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to complete standalone Agent Session.",
        )
        .with_reason("completeFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("complete_standalone_agent_session")
}

#[tauri::command]
pub async fn detect_standalone_agent_commit_completion(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DetectStandaloneAgentCommitCompletionInput,
) -> Result<DetectStandaloneAgentCommitCompletionResult, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    let agent_sessions = state.agent_sessions.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        service.detect_standalone_agent_commit_completion(&data_dir, input, &agent_sessions)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to detect standalone Agent Session commit.",
        )
        .with_reason("detectCommitFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("detect_standalone_agent_commit_completion")
}
