use std::path::Path;

use rusqlite::Connection;
use tauri::{Manager, State};

use super::commands::{build_agent_session_service, open_agent_session_database};
use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::slash_commands::discover_slash_commands;
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::agent_slash_command::{
    ListAgentSlashCommandsInput, ListAgentSlashCommandsResponse,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

/// 查询当前 Agent 会话或 Draft 所选 Profile 的可用原生斜杠命令。
#[tauri::command]
pub async fn list_agent_slash_commands(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentSlashCommandsInput,
) -> Result<ListAgentSlashCommandsResponse, CommandError> {
    let agent_sessions = state.agent_sessions.clone();
    let command_cache = state.agent_slash_commands.clone();
    let home_dir = app.path().home_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let database = open_agent_session_database(&app)?;
        list_agent_slash_commands_in_connection(
            &database.connection,
            &agent_sessions,
            &command_cache,
            input,
            home_dir.as_deref(),
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to query agent slash commands.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_agent_slash_commands")
}

pub fn list_agent_slash_commands_in_connection(
    connection: &Connection,
    sessions: &AgentSessionRegistry,
    cache: &AgentSlashCommandCache,
    input: ListAgentSlashCommandsInput,
    home_dir: Option<&Path>,
) -> Result<ListAgentSlashCommandsResponse, CommandError> {
    let service = build_agent_session_service(connection);

    if let Some(session_id) = input.session_id {
        let session = service.find_project_session_record(input.project_id, session_id)?;
        let (agent_type, _) = service.find_session_agent_identity(input.project_id, session_id)?;
        let workspace_path = resolve_workspace_path(
            input.workspace_path.as_deref(),
            session.workspace_path.as_deref(),
            &session.working_dir,
        );
        let live_commands = sessions
            .get(session_id)
            .map(|handle| handle.available_slash_commands());
        return Ok(discover_slash_commands(
            &agent_type,
            input.project_id,
            true,
            Some(Path::new(workspace_path)),
            home_dir,
            live_commands,
            cache,
        ));
    }

    if let Some(agent_profile_id) = input.agent_profile_id {
        let project = service.project_by_id(input.project_id)?;
        let profile =
            service.find_profile_for_models_query(Some(input.project_id), agent_profile_id)?;
        let workspace_path =
            resolve_workspace_path(input.workspace_path.as_deref(), None, &project.repo_path);
        return Ok(discover_slash_commands(
            &profile.agent_type,
            input.project_id,
            false,
            Some(Path::new(workspace_path)),
            home_dir,
            None,
            cache,
        ));
    }

    Err(CommandError::new(
        CommandErrorCode::AgentSessionValidationFailed,
        "Either sessionId or agentProfileId is required.",
    ))
}

fn resolve_workspace_path<'a>(
    input_workspace: Option<&'a str>,
    session_workspace: Option<&'a str>,
    fallback_dir: &'a str,
) -> &'a str {
    input_workspace
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .or_else(|| {
            session_workspace
                .map(str::trim)
                .filter(|path| !path.is_empty())
        })
        .unwrap_or(fallback_dir)
}
