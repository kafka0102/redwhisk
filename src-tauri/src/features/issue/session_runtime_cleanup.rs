use std::path::Path;

use serde::Serialize;
use tauri::Emitter;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::connection::{open_initialized, DatabaseConfig, DATABASE_FILE_NAME};
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionStatus;
use crate::types::delete_progress::DeleteProgressPhase;
use crate::types::issue::{DeleteIssueResult, IssueRecord};

use super::delete_progress::{DeleteProgressSink, DeleteStepPlan};
use super::time::current_epoch_millis_for_db;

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

pub(super) fn list_issue_session_snapshots_in_data_dir(
    data_dir: &Path,
    issue_id: i64,
) -> Vec<(i64, AgentSessionStatus)> {
    if !data_dir.join(DATABASE_FILE_NAME).exists() {
        return Vec::new();
    }
    let Ok(database) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return Vec::new();
    };
    AgentSessionMultiRepository::new(&database.connection)
        .list_non_deleted_by_issue_id(issue_id)
        .map(|sessions| {
            sessions
                .into_iter()
                .map(|session| (session.id, session.status))
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn shutdown_issue_sessions_after_status_change_in_data_dir(
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    previous_sessions: &[(i64, AgentSessionStatus)],
    previous_issue: Option<&IssueRecord>,
    issue: &IssueRecord,
) -> Vec<(i64, &'static str)> {
    let current_sessions = list_issue_session_snapshots_in_data_dir(data_dir, issue.id);
    if previous_sessions.is_empty() && current_sessions.is_empty() {
        return shutdown_issue_session_after_status_change(
            pty_sessions,
            agent_sessions,
            project_terminals,
            previous_issue,
            issue,
        )
        .into_iter()
        .collect();
    }

    let mut events = Vec::new();
    for (session_id, prev_status) in previous_sessions {
        let current_status = current_sessions
            .iter()
            .find(|(id, _)| id == session_id)
            .map(|(_, status)| status);
        match (prev_status, current_status) {
            (_, None) => {
                shutdown_runtime_session(
                    pty_sessions,
                    agent_sessions,
                    project_terminals,
                    *session_id,
                );
                events.push((*session_id, "session_updated"));
            }
            (prev, Some(AgentSessionStatus::Closed)) if *prev != AgentSessionStatus::Closed => {
                shutdown_runtime_session(
                    pty_sessions,
                    agent_sessions,
                    project_terminals,
                    *session_id,
                );
                events.push((*session_id, "session_closed"));
            }
            (AgentSessionStatus::Running, Some(AgentSessionStatus::Stopped)) => {
                shutdown_runtime_session(
                    pty_sessions,
                    agent_sessions,
                    project_terminals,
                    *session_id,
                );
                events.push((*session_id, "session_updated"));
            }
            _ => {}
        }
    }
    for (session_id, status) in &current_sessions {
        if *status == AgentSessionStatus::Closed && !events.iter().any(|(id, _)| id == session_id) {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, *session_id);
            events.push((*session_id, "session_closed"));
        }
    }
    events
}

pub(super) fn shutdown_closed_issue_sessions_in_data_dir(
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    issue: &IssueRecord,
) -> Vec<i64> {
    let current_sessions = list_issue_session_snapshots_in_data_dir(data_dir, issue.id);
    if current_sessions.is_empty() {
        return shutdown_closed_issue_session(
            pty_sessions,
            agent_sessions,
            project_terminals,
            issue,
        )
        .into_iter()
        .collect();
    }

    let mut closed_ids = Vec::new();
    for (session_id, status) in current_sessions {
        if status == AgentSessionStatus::Closed {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            closed_ids.push(session_id);
        }
    }
    closed_ids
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

pub(super) fn has_cleanup_sessions(result: &DeleteIssueResult) -> bool {
    result.linked_session_id.is_some() || !result.cleanup_session_ids.is_empty()
}

pub(super) fn has_existing_worktree_cleanup(result: &DeleteIssueResult) -> bool {
    result
        .worktree_cleanup
        .as_ref()
        .is_some_and(|cleanup| Path::new(&cleanup.workspace_path).exists())
}

pub(super) struct IssueRuntimeCleanupContext<'a> {
    pub(super) data_dir: &'a Path,
    pub(super) project_id: i64,
    pub(super) pty_sessions: &'a PtySessionManager,
    pub(super) agent_sessions: &'a AgentSessionRegistry,
    pub(super) project_terminals: &'a ProjectTerminalRegistry,
}

pub(super) fn cleanup_deleted_issue_runtime_with_emitters_and_progress(
    ctx: IssueRuntimeCleanupContext<'_>,
    result: &DeleteIssueResult,
    plan: Option<&DeleteStepPlan>,
    progress: Option<&DeleteProgressSink<'_>>,
    on_cleaning_storage: Option<impl FnOnce()>,
    mut on_workspace_roots_updated: impl FnMut(&Path, i64),
    mut on_session_list_changed: impl FnMut(i64, Option<i64>, &'static str),
) -> CleanupDeletedIssueRuntimeOutcome {
    let outcome = cleanup_deleted_issue_runtime_core_with_progress(
        &ctx,
        result,
        plan,
        progress,
        on_cleaning_storage,
    );

    if outcome.worktree_cleaned {
        on_workspace_roots_updated(ctx.data_dir, ctx.project_id);
    }

    if outcome.emit_session_list_changed {
        on_session_list_changed(ctx.project_id, result.linked_session_id, "session_deleted");
    }

    outcome
}

#[cfg(test)]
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

#[cfg(test)]
pub(super) fn cleanup_deleted_issue_runtime_core(
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    result: &DeleteIssueResult,
) -> CleanupDeletedIssueRuntimeOutcome {
    let ctx = IssueRuntimeCleanupContext {
        data_dir,
        project_id: 0,
        pty_sessions,
        agent_sessions,
        project_terminals,
    };
    cleanup_deleted_issue_runtime_core_with_progress(&ctx, result, None, None, None::<fn()>)
}

fn cleanup_deleted_issue_runtime_core_with_progress(
    ctx: &IssueRuntimeCleanupContext<'_>,
    result: &DeleteIssueResult,
    plan: Option<&DeleteStepPlan>,
    progress: Option<&DeleteProgressSink<'_>>,
    on_cleaning_storage: Option<impl FnOnce()>,
) -> CleanupDeletedIssueRuntimeOutcome {
    let emit_session_list_changed = has_cleanup_sessions(result);
    if emit_session_list_changed {
        if let Some(plan) = plan {
            plan.emit(progress, DeleteProgressPhase::StoppingRuntime, None);
        }
        if let Some(session_id) = result.linked_session_id {
            shutdown_runtime_session(
                ctx.pty_sessions,
                ctx.agent_sessions,
                ctx.project_terminals,
                session_id,
            );
        }

        for &session_id in &result.cleanup_session_ids {
            if result.linked_session_id != Some(session_id) {
                shutdown_runtime_session(
                    ctx.pty_sessions,
                    ctx.agent_sessions,
                    ctx.project_terminals,
                    session_id,
                );
            }
        }
    }

    let mut worktree_cleaned = false;
    if let Some(cleanup) = result.worktree_cleanup.as_ref() {
        if Path::new(&cleanup.workspace_path).exists() {
            if let Some(plan) = plan {
                plan.emit(
                    progress,
                    DeleteProgressPhase::CleaningWorktree,
                    Some(cleanup.workspace_branch.clone()),
                );
            }
            let _ = crate::git::worktree::cleanup_worktree(
                &cleanup.repo_path,
                &cleanup.workspace_path,
                &cleanup.workspace_branch,
            );
        }
        if !Path::new(&cleanup.workspace_path).exists() {
            worktree_cleaned = true;
            if ctx.data_dir.join(DATABASE_FILE_NAME).exists() {
                if let (Ok(database), Ok(now_ms)) = (
                    open_initialized(&DatabaseConfig::new(ctx.data_dir)),
                    current_epoch_millis_for_db(),
                ) {
                    if let Ok(tx) = database.connection.unchecked_transaction() {
                        if WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
                            &tx,
                            &cleanup.workspace_path,
                            now_ms,
                        )
                        .is_ok()
                        {
                            let _ = tx.commit();
                        }
                    }
                }
            }
        }
    }

    if let Some(plan) = plan {
        plan.emit(progress, DeleteProgressPhase::CleaningStorage, None);
    }
    crate::features::agent_session::remove_session_log_file(
        result.linked_session_log_path.as_deref(),
    );
    for extra_log_path in &result.cleanup_session_log_paths {
        crate::features::agent_session::remove_session_log_file(Some(extra_log_path.as_str()));
    }
    for &session_id in &result.cleanup_session_ids {
        crate::features::agent_session::remove_session_attachments_dir(ctx.data_dir, session_id);
    }
    if let Some(extra_storage_cleanup) = on_cleaning_storage {
        extra_storage_cleanup();
    }

    CleanupDeletedIssueRuntimeOutcome {
        worktree_cleaned,
        emit_session_list_changed,
    }
}

#[cfg(test)]
#[path = "session_runtime_cleanup_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_runtime_cleanup_worktree_tests.rs"]
mod worktree_tests;
