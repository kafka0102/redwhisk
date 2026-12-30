use std::path::Path;

use serde_json::json;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::event_repository::EventRepository;
use crate::features::issue::{DeleteProgressSink, DeleteStepPlan};
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::{
    AgentSessionKind, AgentSessionStatus, DeleteAgentSessionInput, DeleteAgentSessionResult,
    WorkspaceMode, WorktreeOwner,
};
use crate::types::delete_progress::DeleteProgressPhase;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_event::SessionEventType;

use super::log_path::{remove_session_attachments_dir, remove_session_log_file};
use super::service::{agent_session_database_error, current_epoch_millis, AgentSessionService};
use super::worktree_cleanup_gate;

impl AgentSessionService<'_> {
    pub fn delete_standalone_session_with_runtime(
        &self,
        input: DeleteAgentSessionInput,
        pty_sessions: Option<&PtySessionManager>,
        agent_registry: Option<&AgentSessionRegistry>,
    ) -> Result<DeleteAgentSessionResult, CommandError> {
        self.delete_standalone_session_with_all_runtimes(input, pty_sessions, agent_registry, None)
    }

    pub fn delete_standalone_session_with_all_runtimes(
        &self,
        input: DeleteAgentSessionInput,
        pty_sessions: Option<&PtySessionManager>,
        agent_registry: Option<&AgentSessionRegistry>,
        project_terminals: Option<&ProjectTerminalRegistry>,
    ) -> Result<DeleteAgentSessionResult, CommandError> {
        self.delete_standalone_session_with_all_runtimes_and_progress(
            input,
            pty_sessions,
            agent_registry,
            project_terminals,
            None,
        )
    }

    pub(crate) fn delete_standalone_session_with_all_runtimes_and_progress(
        &self,
        input: DeleteAgentSessionInput,
        pty_sessions: Option<&PtySessionManager>,
        agent_registry: Option<&AgentSessionRegistry>,
        project_terminals: Option<&ProjectTerminalRegistry>,
        progress: Option<&DeleteProgressSink<'_>>,
    ) -> Result<DeleteAgentSessionResult, CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;
        if let Some(issue_id) = session.issue_id {
            let sibling_non_deleted_count =
                AgentSessionMultiRepository::new(self.issue_repository.connection())
                    .count_sibling_non_deleted_by_issue_id(issue_id, session.id)
                    .map_err(agent_session_database_error)?;
            if session.session_kind == AgentSessionKind::SingleExecution
                && session.status != AgentSessionStatus::Closed
                && sibling_non_deleted_count == 0
            {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Agent Sessions linked to an Issue cannot be deleted from the Sessions view.",
                )
                .with_reason("linkedSessionCannotDelete")
                .with_detail(
                    ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
                ));
            }
        }

        let managed_worktree = session.workspace_mode == WorkspaceMode::Worktree
            && session.worktree_owner == WorktreeOwner::Redwhisk;
        let cleanup_target: Option<(&str, &str)> = if input.delete_worktree && managed_worktree {
            if let Some(workspace_path) = session.workspace_path.as_deref() {
                let conn = self.issue_repository.connection();
                let other_refs = worktree_cleanup_gate::count_other_active_refs(
                    conn,
                    workspace_path,
                    &[input.session_id],
                )?;
                if other_refs == 0 {
                    worktree_cleanup_gate::ensure_no_running_turn_in_workspace(
                        conn,
                        input.project_id,
                        workspace_path,
                        &[],
                        "standaloneWorktreeTurnRunning",
                    )?;
                    session
                        .workspace_branch
                        .as_deref()
                        .map(|branch| (workspace_path, branch))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        let has_runtime = pty_sessions.is_some_and(|p| p.contains(input.session_id))
            || agent_registry.is_some_and(|r| r.contains(input.session_id))
            || (pty_sessions.is_some()
                && project_terminals
                    .is_some_and(|t| t.has_temporary_sessions_for_agent_session(input.session_id)));
        let plan = DeleteStepPlan::standalone_session(
            input.project_id,
            input.session_id,
            has_runtime,
            cleanup_target.is_some(),
        );

        if has_runtime {
            plan.emit(progress, DeleteProgressPhase::StoppingRuntime, None);
            if let Some(pty) = pty_sessions {
                if pty.contains(input.session_id) {
                    let _ = pty.kill_and_wait(input.session_id);
                }
                if let Some(terminals) = project_terminals {
                    ProjectTerminalService::close_temporary_terminals_for_agent_session(
                        terminals,
                        pty,
                        input.session_id,
                    );
                }
            }
            if let Some(registry) = agent_registry {
                if let Some(handle) = registry.unregister(input.session_id) {
                    handle.shutdown();
                }
            }
        }

        let mut cleaned_workspace_path: Option<&str> = None;
        if let Some((workspace_path, workspace_branch)) = cleanup_target {
            plan.emit(
                progress,
                DeleteProgressPhase::CleaningWorktree,
                Some(workspace_branch.to_string()),
            );
            let project = self.project_by_id(input.project_id)?;
            worktree_cleanup_gate::cleanup_worktree_disk_or_branch(
                &project.repo_path,
                workspace_path,
                workspace_branch,
            )?;
            cleaned_workspace_path = Some(workspace_path);
        }

        plan.emit(progress, DeleteProgressPhase::DeletingRecord, None);
        let deleted_at = current_epoch_millis()?;
        let transaction =
            crate::db::transaction::begin_immediate_transaction(self.issue_repository.connection())
                .map_err(agent_session_database_error)?;
        let deleted = AgentSessionRepository::soft_delete_in_transaction(
            &transaction,
            input.session_id,
            deleted_at,
        )
        .map_err(agent_session_database_error)?;
        if deleted {
            let payload = json!({
                "sessionId": input.session_id,
                "issueId": session.issue_id,
                "reason": "session_deleted",
            })
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                input.session_id,
                SessionEventType::SessionClosed,
                &payload,
                deleted_at,
            )
            .map_err(agent_session_database_error)?;
            if let Some(workspace_path) = cleaned_workspace_path {
                worktree_cleanup_gate::mark_worktree_cleaned_in_transaction(
                    &transaction,
                    workspace_path,
                    deleted_at,
                )
                .map_err(agent_session_database_error)?;
            }
        }
        transaction.commit().map_err(agent_session_database_error)?;

        if !deleted {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to delete Agent Session.",
            )
            .with_reason("deleteFailed")
            .with_detail(
                ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
            ));
        }

        plan.emit(progress, DeleteProgressPhase::CleaningStorage, None);
        remove_session_log_file(Some(session.log_path.as_str()));
        remove_session_log_file(session.runtime_log_path.as_deref());
        if let Some(data_dir) = infer_disk_data_dir(self.issue_repository.connection()) {
            remove_session_attachments_dir(data_dir, input.session_id);
            let _ = crate::agent_skill::materialization::rollback_session_materialization(
                data_dir,
                input.session_id,
            );
            super::storage_cleanup::invalidate_and_prune_project_sessions(
                self.issue_repository.connection(),
                data_dir,
                input.project_id,
                deleted_at,
            );
        }
        crate::db::connection::reclaim_incremental_pages(
            self.issue_repository.connection(),
            crate::db::connection::DEFAULT_INCREMENTAL_VACUUM_PAGES,
        );
        Ok(DeleteAgentSessionResult {
            session_id: input.session_id,
        })
    }
}

fn infer_disk_data_dir(connection: &rusqlite::Connection) -> Option<&Path> {
    connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent())
}

#[cfg(test)]
#[path = "standalone_delete_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "standalone_delete_cleanup_tests.rs"]
mod cleanup_tests;

#[cfg(test)]
#[path = "standalone_delete_progress_tests.rs"]
mod standalone_delete_progress_tests;

#[cfg(test)]
#[path = "standalone_delete_progress_edge_tests.rs"]
mod standalone_delete_progress_edge_tests;
