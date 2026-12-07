use std::path::Path;

use super::service::ProjectService;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::features::agent_session::AgentSessionService;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::window_mode::WindowMode;

#[derive(Clone, Copy)]
pub(super) enum ProjectRemovalAction {
    Remove,
    Delete,
}

impl ProjectRemovalAction {
    pub(super) fn event_reason(self) -> &'static str {
        match self {
            Self::Remove => "removed",
            Self::Delete => "deleted",
        }
    }
}

pub(super) fn ensure_project_window_not_open<F>(
    state: &AppState,
    project_id: i64,
    has_live_window: F,
) -> Result<(), CommandError>
where
    F: FnOnce() -> bool,
{
    if state.running_window_mode() == WindowMode::Multi && has_live_window() {
        return Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Project is open in another window and cannot be removed or deleted.",
        )
        .with_reason("projectWindowOpen")
        .with_detail(
            ErrorDetail::new("ProjectWindow").with_value("projectId", project_id.to_string()),
        ));
    }
    Ok(())
}

pub(super) fn reconcile_and_check_running_turn(
    data_dir: &Path,
    project_id: i64,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
) -> Result<(), CommandError> {
    AgentSessionService::reconcile_unrecoverable_running_sessions_in_data_dir(
        data_dir,
        project_id,
        pty_sessions,
        agent_sessions,
    )?;
    if ProjectService::has_active_running_turn_in_data_dir(data_dir, project_id)? {
        return Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Project has an active running session.",
        )
        .with_reason("projectRunningTurnActive")
        .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)));
    }
    Ok(())
}

pub(super) fn perform_project_removal(
    data_dir: &Path,
    project_id: i64,
    action: ProjectRemovalAction,
) -> Result<(), CommandError> {
    match action {
        ProjectRemovalAction::Remove => {
            ProjectService::remove_project_from_list_in_data_dir(data_dir, project_id)
        }
        ProjectRemovalAction::Delete => {
            ProjectService::delete_project_in_data_dir(data_dir, project_id)
        }
    }
}

#[cfg(test)]
pub(super) fn execute_project_removal_with_guard<F>(
    data_dir: &Path,
    state: &AppState,
    project_id: i64,
    action: ProjectRemovalAction,
    has_live_window: F,
) -> Result<(), CommandError>
where
    F: FnOnce() -> bool,
{
    ensure_project_window_not_open(state, project_id, has_live_window)?;
    reconcile_and_check_running_turn(
        data_dir,
        project_id,
        &state.pty_sessions,
        &state.agent_sessions,
    )?;
    state.terminate_project_runtime(project_id);
    perform_project_removal(data_dir, project_id, action)?;
    state.forget_project_window(project_id);
    Ok(())
}
