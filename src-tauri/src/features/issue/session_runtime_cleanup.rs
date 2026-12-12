use std::path::Path;

use serde::Serialize;
use tauri::Emitter;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionStatus;
use crate::types::issue::{DeleteIssueResult, IssueRecord};

const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueAgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

pub(super) fn emit_agent_session_list_changed_from_issue(
    app: &tauri::AppHandle,
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
) {
    let _ = app.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        IssueAgentSessionListChangedPayload {
            project_id,
            session_id,
            reason,
        },
    );
}

pub(super) fn shutdown_issue_session_after_status_change(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    previous_issue: Option<&IssueRecord>,
    issue: &IssueRecord,
) -> Option<(i64, &'static str)> {
    if issue.linked_session_status == Some(AgentSessionStatus::Closed) {
        if let Some(session_id) = issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some((session_id, "session_closed"));
        }
        return None;
    }

    let previous_issue = previous_issue?;
    if previous_issue.linked_session_status == Some(AgentSessionStatus::Running)
        && issue.linked_session_status == Some(AgentSessionStatus::Stopped)
    {
        if let Some(session_id) = issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some((session_id, "session_updated"));
        }
    }

    if issue.linked_session_id.is_none() {
        if let Some(session_id) = previous_issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some((session_id, "session_updated"));
        }
    }

    None
}

pub(super) fn shutdown_closed_issue_session(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    issue: &IssueRecord,
) -> Option<i64> {
    if issue.linked_session_status == Some(AgentSessionStatus::Closed) {
        if let Some(session_id) = issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some(session_id);
        }
    }
    None
}

pub(crate) fn shutdown_runtime_session(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    session_id: i64,
) {
    if pty_sessions.contains(session_id) {
        let _ = pty_sessions.kill(session_id);
    }

    if let Some(handle) = agent_sessions.unregister(session_id) {
        handle.shutdown();
    }

    ProjectTerminalService::close_temporary_terminals_for_agent_session(
        project_terminals,
        pty_sessions,
        session_id,
    );
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct CleanupDeletedIssueRuntimeOutcome {
    pub(super) worktree_cleaned: bool,
    pub(super) emit_session_list_changed: bool,
}

pub(super) fn cleanup_deleted_issue_runtime(
    app: &tauri::AppHandle,
    data_dir: &Path,
    project_id: i64,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    result: &DeleteIssueResult,
) {
    cleanup_deleted_issue_runtime_with_emitters(
        data_dir,
        project_id,
        pty_sessions,
        agent_sessions,
        project_terminals,
        result,
        |event_data_dir, event_project_id| {
            crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
                app,
                event_data_dir,
                event_project_id,
            );
        },
        |event_project_id, session_id, reason| {
            emit_agent_session_list_changed_from_issue(app, event_project_id, session_id, reason);
        },
    );
}

#[allow(clippy::too_many_arguments)]
pub(super) fn cleanup_deleted_issue_runtime_with_emitters(
    data_dir: &Path,
    project_id: i64,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    result: &DeleteIssueResult,
    mut on_workspace_roots_updated: impl FnMut(&Path, i64),
    mut on_session_list_changed: impl FnMut(i64, Option<i64>, &'static str),
) -> CleanupDeletedIssueRuntimeOutcome {
    let outcome = cleanup_deleted_issue_runtime_core(
        data_dir,
        pty_sessions,
        agent_sessions,
        project_terminals,
        result,
    );

    if outcome.worktree_cleaned {
        on_workspace_roots_updated(data_dir, project_id);
    }

    if outcome.emit_session_list_changed {
        on_session_list_changed(project_id, result.linked_session_id, "session_deleted");
    }

    outcome
}

pub(super) fn cleanup_deleted_issue_runtime_core(
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    result: &DeleteIssueResult,
) -> CleanupDeletedIssueRuntimeOutcome {
    if let Some(session_id) = result.linked_session_id {
        shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
    }

    for &session_id in &result.cleanup_session_ids {
        ProjectTerminalService::close_temporary_terminals_for_agent_session(
            project_terminals,
            pty_sessions,
            session_id,
        );
    }

    crate::features::agent_session::remove_session_log_file(
        result.linked_session_log_path.as_deref(),
    );
    for extra_log_path in &result.cleanup_session_log_paths {
        crate::features::agent_session::remove_session_log_file(Some(extra_log_path.as_str()));
    }
    for &session_id in &result.cleanup_session_ids {
        crate::features::agent_session::remove_session_attachments_dir(data_dir, session_id);
    }

    let mut worktree_cleaned = false;
    if let Some(cleanup) = result.worktree_cleanup.as_ref() {
        if Path::new(&cleanup.workspace_path).exists() {
            let _ = crate::git::worktree::cleanup_worktree(
                &cleanup.repo_path,
                &cleanup.workspace_path,
                &cleanup.workspace_branch,
            );
        }
        worktree_cleaned = true;
    }

    CleanupDeletedIssueRuntimeOutcome {
        worktree_cleaned,
        emit_session_list_changed: result.linked_session_id.is_some()
            || !result.cleanup_session_ids.is_empty(),
    }
}

#[cfg(test)]
#[path = "session_runtime_cleanup_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_runtime_cleanup_worktree_tests.rs"]
mod worktree_tests;
