use std::path::{Path, PathBuf};

use tauri::State;

use super::engine::runtime_manager::WorkflowRuntimeManager;
use super::engine::runtime_service::WorkflowEngineService;
use super::gate_mcp::socket::{
    socket_file_identity, workflow_gate_socket_path, WorkflowGateSocketServer,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::app_state::AppState;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow_run::{
    CancelWorkflowRunInput, CompleteWorkflowInteractiveNodeInput, DecideWorkflowGateInput,
    GetWorkflowRunInput, ListWorkflowRunEventsInput, ListWorkflowRunsInput,
    PromoteSessionToWorkflowInput, StartWorkflowRunInput, SteerWorkflowRunNodeInput,
    SteerWorkflowRunNodeResponse, WorkflowRunDetail, WorkflowRunEventListResponse,
    WorkflowRunListResponse,
};

#[tauri::command]
pub async fn start_workflow_run(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: StartWorkflowRunInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().start_workflow_run(input))
        .await
        .map_err(|e| join_error("Failed to start workflow run.", e))?
}

#[tauri::command]
pub async fn list_workflow_runs(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: Option<ListWorkflowRunsInput>,
) -> Result<WorkflowRunListResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    let input = input.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || ctx.service().list_workflow_runs(input))
        .await
        .map_err(|e| join_error("Failed to list workflow runs.", e))?
}

#[tauri::command]
pub async fn get_workflow_run(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetWorkflowRunInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().get_workflow_run(input.run_id))
        .await
        .map_err(|e| join_error("Failed to get workflow run.", e))?
}

#[tauri::command]
pub async fn list_workflow_run_events(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListWorkflowRunEventsInput,
) -> Result<WorkflowRunEventListResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().list_workflow_run_events(input))
        .await
        .map_err(|e| join_error("Failed to list workflow run events.", e))?
}

#[tauri::command]
pub async fn complete_workflow_interactive_node(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CompleteWorkflowInteractiveNodeInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        ctx.service()
            .complete_interactive_node(input.run_id, &input.node_id, input.summary)
    })
    .await
    .map_err(|e| join_error("Failed to complete interactive workflow node.", e))?
}

#[tauri::command]
pub async fn decide_workflow_gate(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DecideWorkflowGateInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().decide_workflow_gate(input))
        .await
        .map_err(|e| join_error("Failed to apply workflow gate decision.", e))?
}

#[tauri::command]
pub async fn cancel_workflow_run(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CancelWorkflowRunInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        ctx.service()
            .cancel_workflow_run(input.run_id, input.reason)
    })
    .await
    .map_err(|e| join_error("Failed to cancel workflow run.", e))?
}

#[tauri::command]
pub async fn promote_session_to_workflow(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PromoteSessionToWorkflowInput,
) -> Result<WorkflowRunDetail, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || ctx.service().promote_session_to_workflow(input))
        .await
        .map_err(|e| join_error("Failed to promote session to workflow.", e))?
}

#[tauri::command]
pub async fn steer_workflow_run_node(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SteerWorkflowRunNodeInput,
) -> Result<SteerWorkflowRunNodeResponse, CommandError> {
    let ctx = prepare_ctx(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        ctx.service().steer_run_node(input, &ctx.agent_skills)
    })
    .await
    .map_err(|e| join_error("Failed to steer workflow run node.", e))?
}

struct RuntimeCommandContext {
    data_dir: PathBuf,
    pty_sessions: PtySessionManager,
    agent_registry: AgentSessionRegistry,
    broadcaster: AgentEventBroadcaster,
    runtime: WorkflowRuntimeManager,
    agent_skills: AgentSkillIndex,
}

impl RuntimeCommandContext {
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
) -> Result<RuntimeCommandContext, CommandError> {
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
    Ok(RuntimeCommandContext {
        data_dir,
        pty_sessions: state.pty_sessions.clone(),
        agent_registry: state.agent_sessions.clone(),
        broadcaster: state.agent_event_broadcaster.clone(),
        runtime: state.workflow_runtime.clone(),
        agent_skills: state.agent_skills.clone(),
    })
}

fn join_error(message: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionPersistenceFailed, message)
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(crate) fn bootstrap_workflow_runtime(
    app_handle: tauri::AppHandle,
    state: &AppState,
    data_dir: PathBuf,
) {
    state.workflow_runtime.set_app_handle(app_handle);
    state
        .workflow_runtime
        .set_outbox_worker(state.outbox_worker.clone());
    let gate_token = state.workflow_runtime.get_or_init_gate_token().to_string();
    let sock_path = workflow_gate_socket_path(&data_dir);
    let sock_data_dir = data_dir.clone();
    let sock_pty = state.pty_sessions.clone();
    let sock_reg = state.agent_sessions.clone();
    let sock_bc = state.agent_event_broadcaster.clone();
    let sock_rt = state.workflow_runtime.clone();
    match WorkflowGateSocketServer::bind_with_handler(&sock_path, gate_token, move |req| {
        let svc =
            WorkflowEngineService::new(&sock_data_dir, &sock_pty, &sock_reg, &sock_bc, &sock_rt);
        svc.handle_gate_socket_request(req)
    }) {
        Ok(server) => {
            let id = socket_file_identity(&sock_path);
            state
                .workflow_runtime
                .set_socket_server(Some(server), id.map(|gid| (sock_path, gid)));
        }
        Err(err) => {
            eprintln!("[workflow-gate] failed to bind workflow-gate.sock: {err}");
        }
    }

    let lc_data_dir = data_dir.clone();
    let lc_pty = state.pty_sessions.clone();
    let lc_reg = state.agent_sessions.clone();
    let lc_bc = state.agent_event_broadcaster.clone();
    let lc_rt = state.workflow_runtime.clone();
    state
        .agent_event_broadcaster
        .register_turn_lifecycle_hook(move |evt| {
            let evt = evt.clone();
            let dd = lc_data_dir.clone();
            let pty = lc_pty.clone();
            let reg = lc_reg.clone();
            let bc = lc_bc.clone();
            let rt = lc_rt.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let svc = WorkflowEngineService::new(&dd, &pty, &reg, &bc, &rt);
                svc.handle_agent_turn_lifecycle(&evt);
            });
        });

    let tool_counter = state.workflow_runtime.tool_counter().clone();
    state.agent_event_broadcaster.register_stream_event_hook(
        move |_project_id, session_id, event| {
            tool_counter.record_stream_event_if_tracked(session_id, event);
        },
    );

    let term_data_dir = data_dir;
    let term_pty = state.pty_sessions.clone();
    let term_reg = state.agent_sessions.clone();
    let term_bc = state.agent_event_broadcaster.clone();
    let term_rt = state.workflow_runtime.clone();
    crate::features::agent_session::termination_hooks::register_termination_hook(
        move |hook_dir, session_id, exit_status| {
            if hook_dir != term_data_dir {
                return;
            }
            let dd = term_data_dir.clone();
            let pty = term_pty.clone();
            let reg = term_reg.clone();
            let bc = term_bc.clone();
            let rt = term_rt.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let svc = WorkflowEngineService::new(&dd, &pty, &reg, &bc, &rt);
                svc.handle_agent_process_exited(session_id, exit_status.exit_code);
            });
        },
    );
}

pub(crate) fn recover_workflow_runs_on_startup(state: &AppState, data_dir: &Path) {
    let svc = WorkflowEngineService::new(
        data_dir,
        &state.pty_sessions,
        &state.agent_sessions,
        &state.agent_event_broadcaster,
        &state.workflow_runtime,
    );
    if let Err(err) = svc.recover_runs_on_startup() {
        eprintln!("[workflow] startup recovery failed: {err:?}");
    }
}
