use std::path::Path;

use serde_json::json;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::event_repository::EventRepository;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::git::worktree::{cleanup_worktree, prune_and_delete_branch_if_exists};
use crate::types::agent_session::{
    DeleteAgentSessionInput, DeleteAgentSessionResult, WorkspaceMode, WorktreeOwner,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_event::SessionEventType;

use super::log_path::{remove_session_attachments_dir, remove_session_log_file};
use super::service::{agent_session_database_error, current_epoch_millis, AgentSessionService};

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
        let session = self.find_project_session(input.project_id, input.session_id)?;
        if session.issue_id.is_some() {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Agent Sessions linked to an Issue cannot be deleted from the Sessions view.",
            )
            .with_reason("linkedSessionCannotDelete")
            .with_detail(
                ErrorDetail::new("AgentSession").with_value("sessionId", input.session_id),
            ));
        }

        let managed_worktree = session.workspace_mode == WorkspaceMode::Worktree
            && session.worktree_owner == WorktreeOwner::Redwhisk;
        if input.delete_worktree && managed_worktree {
            if let Some(workspace_path) = session.workspace_path.as_deref() {
                let running =
                    AgentSessionStandaloneRepository::new(self.issue_repository.connection())
                        .find_running_turn_by_workspace_path(input.project_id, workspace_path)
                        .map_err(agent_session_database_error)?;
                if running.is_some() {
                    return Err(CommandError::new(
                        CommandErrorCode::AgentSessionValidationFailed,
                        "Cannot delete the worktree while a turn is running in this workspace.",
                    )
                    .with_reason("standaloneWorktreeTurnRunning")
                    .with_detail(
                        ErrorDetail::new("Worktree").with_value("workspacePath", workspace_path),
                    ));
                }
            }
        }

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

        if input.delete_worktree && managed_worktree {
            if let (Some(workspace_path), Some(workspace_branch)) = (
                session.workspace_path.as_deref(),
                session.workspace_branch.as_deref(),
            ) {
                let project = self.project_by_id(input.project_id)?;
                let cleanup_res = if Path::new(workspace_path).exists() {
                    cleanup_worktree(&project.repo_path, workspace_path, workspace_branch)
                } else {
                    prune_and_delete_branch_if_exists(&project.repo_path, workspace_branch)
                };
                cleanup_res.map_err(|error| {
                    CommandError::new(
                        CommandErrorCode::AgentSessionStartFailed,
                        "Failed to delete worktree.",
                    )
                    .with_reason("worktreeDeleteFailed")
                    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
                })?;
            }
        }

        let deleted_at = current_epoch_millis()?;
        let transaction = self
            .issue_repository
            .connection()
            .unchecked_transaction()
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

        remove_session_log_file(Some(session.log_path.as_str()));
        remove_session_log_file(session.runtime_log_path.as_deref());
        if let Some(data_dir) = infer_disk_data_dir(self.issue_repository.connection()) {
            remove_session_attachments_dir(data_dir, input.session_id);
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
