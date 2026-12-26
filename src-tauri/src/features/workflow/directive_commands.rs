use std::path::PathBuf;

use tauri::State;

use super::engine::runtime_manager::WorkflowRuntimeManager;
use super::engine::runtime_service::WorkflowEngineService;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow_directive::{
    DecideWorkflowPlanRevisionInput, DecideWorkflowPlanRevisionResponse,
    DispatchWorkflowDirectiveInput, DispatchWorkflowDirectiveResponse,
    ListWorkflowPlanRevisionsInput, WorkflowPlanRevisionListResponse,
};

#[tauri::command]
pub async fn dispatch_workflow_directive(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DispatchWorkflowDirectiveInput,
) -> Result<DispatchWorkflowDirectiveResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().dispatch_workflow_directive(input))
        .await
        .map_err(|e| join_error("Failed to dispatch workflow directive.", e))?
}

#[tauri::command]
pub async fn decide_workflow_plan_revision(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DecideWorkflowPlanRevisionInput,
) -> Result<DecideWorkflowPlanRevisionResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().decide_workflow_plan_revision(input))
        .await
        .map_err(|e| join_error("Failed to decide workflow plan revision.", e))?
}

#[tauri::command]
pub async fn list_workflow_plan_revisions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListWorkflowPlanRevisionsInput,
) -> Result<WorkflowPlanRevisionListResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let revisions = ctx.service().list_workflow_plan_revisions(input.run_id)?;
        Ok(WorkflowPlanRevisionListResponse { revisions })
    })
    .await
    .map_err(|e| join_error("Failed to list workflow plan revisions.", e))?
}

struct DirectiveCommandContext {
    data_dir: PathBuf,
    pty_sessions: PtySessionManager,
    agent_registry: AgentSessionRegistry,
    broadcaster: AgentEventBroadcaster,
    runtime: WorkflowRuntimeManager,
}

impl DirectiveCommandContext {
    fn service(&self) -> WorkflowEngineService<'_> {
        WorkflowEngineService::new(
            &self.data_dir,
            &self.pty_sessions,
            &self.agent_registry,
            &self.broadcaster,
            &self.runtime,
        )
    }
}

fn prepare_ctx(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<DirectiveCommandContext, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to resolve application data directory.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    crate::local_data_service::initialize_shared_local_data(&state.local_data, &data_dir, || {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to acquire local data lock.",
        )
    })?;
    Ok(DirectiveCommandContext {
        data_dir,
        pty_sessions: state.pty_sessions.clone(),
        agent_registry: state.agent_sessions.clone(),
        broadcaster: state.agent_event_broadcaster.clone(),
        runtime: state.workflow_runtime.clone(),
    })
}

fn join_error(message: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionPersistenceFailed, message)
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
