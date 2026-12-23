use tauri::Emitter;

use super::workspace::SessionWorkspaceService;
use crate::types::errors::CommandError;
use crate::types::session_workspace::ProjectWorkspaceInput;
use crate::types::workspace_remote_progress::WorkspaceRemoteProgressEvent;

pub const WORKSPACE_REMOTE_PROGRESS_EVENT: &str = "workspace-remote-progress";

pub(crate) fn emit_workspace_remote_progress(
    app: &tauri::AppHandle,
    event: &WorkspaceRemoteProgressEvent,
) {
    let _ = app.emit(WORKSPACE_REMOTE_PROGRESS_EVENT, event);
}

pub(crate) fn run_pull_with_progress(
    app: &tauri::AppHandle,
    service: SessionWorkspaceService<'_>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let emit = |event: WorkspaceRemoteProgressEvent| emit_workspace_remote_progress(app, &event);
    service.pull_with_progress(input, Some(&emit))
}

pub(crate) fn run_push_with_progress(
    app: &tauri::AppHandle,
    service: SessionWorkspaceService<'_>,
    input: ProjectWorkspaceInput,
) -> Result<(), CommandError> {
    let emit = |event: WorkspaceRemoteProgressEvent| emit_workspace_remote_progress(app, &event);
    service.push_with_progress(input, Some(&emit))
}
