use std::path::Path;

use tauri::{Emitter, State};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::features::project::commands::emit_project_list_changed;
use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;
use crate::features::workflow::engine::runtime_service::WorkflowEngineService;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{
    ChildIssueListResponse, CreateChildIssueInput, IssueRecord, IssueStatus, ListChildIssuesInput,
};
use crate::types::issue_mirror::{
    IssueSyncChangedEvent, IssueSyncOutcome, ISSUE_SYNC_CHANGED_EVENT,
};

use super::child_issue_service::{create_child_issue_in_data_dir, list_child_issues_in_data_dir};
use super::commands::prepare_issue_data_dir;

#[tauri::command]
pub async fn create_child_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateChildIssueInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let outbox_worker = state.outbox_worker.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let created = create_child_issue_in_data_dir(&data_dir, input)?;
        outbox_worker.notify();
        emit_child_issue_sync_changed(&app_handle, created.project_id);
        emit_project_list_changed(&app_handle, created.project_id, "issue_activity");
        Ok(created)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to save child issue.",
        )
        .with_reason("saveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn list_child_issues(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListChildIssuesInput,
) -> Result<ChildIssueListResponse, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || list_child_issues_in_data_dir(&data_dir, input))
        .await
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to query child issues.",
            )
            .with_reason("queryFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
}

pub(crate) fn sync_child_barrier_if_terminal(
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    workflow_runtime: &WorkflowRuntimeManager,
    issue: &IssueRecord,
) {
    if issue.parent_issue_id.is_none()
        || !matches!(
            issue.status,
            IssueStatus::Completed | IssueStatus::Cancelled
        )
    {
        return;
    }
    let svc = WorkflowEngineService::new(
        data_dir,
        pty_sessions,
        agent_sessions,
        broadcaster,
        workflow_runtime,
    );
    let _ = svc.sync_child_issue_stage_barrier_for_child(issue.id);
}

fn emit_child_issue_sync_changed(app: &tauri::AppHandle, project_id: i64) {
    let _ = app.emit(
        ISSUE_SYNC_CHANGED_EVENT,
        IssueSyncChangedEvent {
            project_id,
            outcome: IssueSyncOutcome::Synced,
        },
    );
}
