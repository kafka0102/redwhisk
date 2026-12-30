use std::path::Path;

use rusqlite::params;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::delete_progress::DeleteProgressPhase;
use crate::types::errors::CommandError;
use crate::types::issue::{DeleteIssueInput, DeleteIssueResult};

use super::archive::{cleanup_deleted_issue_disk_and_reclaim, open_issue_database};
use super::delete_progress::{emit_delete_progress, DeleteProgressSink, DeleteStepPlan};
use super::service::{redwhisk_worktree_cleanup_from_session, IssueService};
use super::session_runtime_cleanup::{
    cleanup_deleted_issue_runtime_with_emitters_and_progress,
    emit_agent_session_list_changed_from_issue, has_cleanup_sessions,
    has_existing_worktree_cleanup, IssueRuntimeCleanupContext,
};
use super::sync_delete_host::{delete_host_issue, execute_host_delete, resolve_host_delete_target};

pub(super) struct PreparedIssueDelete {
    pub(super) result: DeleteIssueResult,
    pub(super) final_plan: DeleteStepPlan,
    pub(super) cleanup_runtime_log_paths: Vec<String>,
    pub(super) storage_cleaned: bool,
}

fn estimate_issue_delete_shape(
    connection: &rusqlite::Connection,
    repo_path: &str,
    issue_id: i64,
) -> (bool, bool) {
    let active_sessions = AgentSessionMultiRepository::new(connection)
        .list_non_deleted_by_issue_id(issue_id)
        .unwrap_or_default();
    let has_sessions = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_sessions WHERE issue_id = ?1)",
            params![issue_id],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false);

    let mut candidate = active_sessions
        .iter()
        .find_map(|session| redwhisk_worktree_cleanup_from_session(repo_path, session));
    if candidate.is_none() {
        candidate = AgentSessionRepository::new(connection)
            .find_latest_worktree_session_by_issue_id(issue_id)
            .ok()
            .flatten()
            .and_then(|session| redwhisk_worktree_cleanup_from_session(repo_path, &session));
    }

    let has_worktree = candidate.is_some_and(|cleanup| {
        if !Path::new(&cleanup.workspace_path).exists() {
            return false;
        }
        let excluded_ids: Vec<i64> = active_sessions.iter().map(|s| s.id).collect();
        WorktreeRefcountRepository::new(connection)
            .count_other_active_refs_by_workspace_path(&cleanup.workspace_path, &excluded_ids)
            .map(|count| count == 0)
            .unwrap_or(false)
    });

    (has_sessions, has_worktree)
}

impl IssueService<'_> {
    pub(super) fn prepare_delete_issue_with_progress<F>(
        &self,
        input: DeleteIssueInput,
        progress: Option<&DeleteProgressSink<'_>>,
        host_delete: F,
    ) -> Result<PreparedIssueDelete, CommandError>
    where
        F: FnOnce(&str, i64, &str) -> Result<(), CommandError>,
    {
        let project = self.require_project(input.project_id)?;
        let host_target = if input.sync_delete_host {
            Some(resolve_host_delete_target(
                self.issue_repository.connection(),
                input.project_id,
                input.issue_id,
            )?)
        } else {
            None
        };

        let (estimated_sessions, estimated_worktree) = estimate_issue_delete_shape(
            self.issue_repository.connection(),
            &project.repo_path,
            input.issue_id,
        );
        let initial_plan = DeleteStepPlan::issue(
            input.project_id,
            input.issue_id,
            host_target.is_some(),
            estimated_sessions,
            estimated_worktree,
        );

        if let Some((program, number)) = host_target {
            initial_plan.emit(
                progress,
                DeleteProgressPhase::DeletingRemoteHost,
                Some(format!("#{number}")),
            );
            host_delete(program, number, &project.repo_path)?;
        }

        initial_plan.emit(progress, DeleteProgressPhase::DeletingRecord, None);
        let (result, cleanup_runtime_log_paths) =
            self.delete_issue_local_tx(&project.repo_path, input.project_id, input.issue_id)?;

        let actual_has_sessions = has_cleanup_sessions(&result);
        let actual_has_worktree = has_existing_worktree_cleanup(&result);
        let final_plan = DeleteStepPlan::issue(
            input.project_id,
            input.issue_id,
            host_target.is_some(),
            actual_has_sessions,
            actual_has_worktree,
        );

        // worktree_cleanup always implies at least one agent_sessions row (actual_has_sessions == true).
        let storage_cleaned = if !actual_has_sessions {
            final_plan.emit(progress, DeleteProgressPhase::CleaningStorage, None);
            cleanup_deleted_issue_disk_and_reclaim(
                self.issue_repository.connection(),
                &cleanup_runtime_log_paths,
                &result.cleanup_session_ids,
            );
            true
        } else {
            false
        };

        Ok(PreparedIssueDelete {
            result,
            final_plan,
            cleanup_runtime_log_paths,
            storage_cleaned,
        })
    }

    pub(crate) fn delete_issue_with_progress(
        &self,
        input: DeleteIssueInput,
        progress: Option<&DeleteProgressSink<'_>>,
    ) -> Result<DeleteIssueResult, CommandError> {
        if progress.is_none() {
            let project = self.require_project(input.project_id)?;
            if input.sync_delete_host {
                delete_host_issue(
                    self.issue_repository.connection(),
                    &project.repo_path,
                    input.project_id,
                    input.issue_id,
                )?;
            }
            let (result, cleanup_runtime_log_paths) =
                self.delete_issue_local_tx(&project.repo_path, input.project_id, input.issue_id)?;
            cleanup_deleted_issue_disk_and_reclaim(
                self.issue_repository.connection(),
                &cleanup_runtime_log_paths,
                &result.cleanup_session_ids,
            );
            return Ok(result);
        }

        let prepared =
            self.prepare_delete_issue_with_progress(input, progress, execute_host_delete)?;
        if !prepared.storage_cleaned {
            prepared
                .final_plan
                .emit(progress, DeleteProgressPhase::CleaningStorage, None);
            cleanup_deleted_issue_disk_and_reclaim(
                self.issue_repository.connection(),
                &prepared.cleanup_runtime_log_paths,
                &prepared.result.cleanup_session_ids,
            );
        }
        Ok(prepared.result)
    }
}

pub(super) fn run_delete_issue_command(
    app: &tauri::AppHandle,
    data_dir: &Path,
    input: DeleteIssueInput,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
) -> Result<DeleteIssueResult, CommandError> {
    let sink = |event| emit_delete_progress(app, &event);
    let ctx = IssueRuntimeCleanupContext {
        data_dir,
        project_id: input.project_id,
        pty_sessions,
        agent_sessions,
        project_terminals,
    };
    run_delete_issue_command_with_emitters(
        ctx,
        input,
        Some(&sink),
        execute_host_delete,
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
    )
}

pub(super) fn run_delete_issue_command_with_emitters<F>(
    ctx: IssueRuntimeCleanupContext<'_>,
    input: DeleteIssueInput,
    progress: Option<&DeleteProgressSink<'_>>,
    host_delete: F,
    on_workspace_roots_updated: impl FnMut(&Path, i64),
    on_session_list_changed: impl FnMut(i64, Option<i64>, &'static str),
) -> Result<DeleteIssueResult, CommandError>
where
    F: FnOnce(&str, i64, &str) -> Result<(), CommandError>,
{
    let database = open_issue_database(ctx.data_dir)?;
    let prepared =
        {
            let issue_repository = IssueRepository::new(&database.connection);
            let project_repository = ProjectRepository::new(&database.connection);
            IssueService::new(issue_repository, project_repository)
                .prepare_delete_issue_with_progress(input, progress, host_delete)?
        };

    if !prepared.storage_cleaned {
        let connection = &database.connection;
        let runtime_log_paths = &prepared.cleanup_runtime_log_paths;
        let cleanup_session_ids = &prepared.result.cleanup_session_ids;
        cleanup_deleted_issue_runtime_with_emitters_and_progress(
            ctx,
            &prepared.result,
            Some(&prepared.final_plan),
            progress,
            Some(|| {
                cleanup_deleted_issue_disk_and_reclaim(
                    connection,
                    runtime_log_paths,
                    cleanup_session_ids,
                );
            }),
            on_workspace_roots_updated,
            on_session_list_changed,
        );
    }

    Ok(prepared.result)
}
