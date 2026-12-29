use std::path::{Path, PathBuf};

use serde_json::json;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::event_repository::EventRepository;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionRecord;
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionResult;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_completion::CompleteIssueFlowAction;
use crate::types::session_event::SessionEventType;

use super::archive_rollback_guard::ArchiveRollbackGuard;
use super::async_archive::{
    build_standalone_plain_archive_path, enqueue_async_json_archive_compression,
    is_plain_jsonl_path, stage_json_session_archive_sync,
};
use super::codex_session_id_capture::resolve_codex_home;
use super::log_path::{
    build_standalone_session_archive, is_archived_issue_log_path, IssueSessionArchive,
};
use super::service::{agent_session_database_error, current_epoch_millis, AgentSessionService};
use super::standalone_complete::{project_standalone_result, StandaloneCompleteCtx};
use super::tui_provider_session_capture::prepare_tui_archive_source_with_backfill;

impl AgentSessionService<'_> {
    pub(super) fn finish_standalone_completion(
        &self,
        ctx: &StandaloneCompleteCtx<'_>,
        pty_sessions: &PtySessionManager,
        agent_sessions: &AgentSessionRegistry,
        project_terminals: Option<&ProjectTerminalRegistry>,
        worktree_cleaned: bool,
    ) -> Result<CompleteStandaloneAgentSessionResult, CommandError> {
        shutdown_standalone_runtime_sessions(
            pty_sessions,
            agent_sessions,
            project_terminals,
            ctx.session.id,
        );

        let archive = self.build_archive_for_standalone_session(ctx.data_dir, ctx.session)?;
        let archive_path = archive.archive_path.clone();
        let latest_output = archive.latest_output.clone();
        let archive_guard = ArchiveRollbackGuard::new(Some(archive));
        let completed_at = current_epoch_millis()?;

        let transaction =
            crate::db::transaction::begin_immediate_transaction(self.issue_repository.connection())
                .map_err(agent_session_database_error)?;
        let completed_session = AgentSessionRepository::mark_completed_in_transaction(
            &transaction,
            ctx.session.id,
            completed_at,
            &archive_path,
            latest_output.as_deref(),
        )
        .map_err(agent_session_database_error)?;

        let Some(updated_session) = completed_session else {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to mark standalone Agent Session as completed.",
            )
            .with_reason("completeFailed")
            .with_detail(
                ErrorDetail::new("AgentSession").with_value("sessionId", ctx.session.id),
            ));
        };

        let payload = json!({
            "sessionId": updated_session.id,
            "issueId": updated_session.issue_id,
            "status": "closed",
            "reason": "standalone_session_completed",
            "logPath": archive_path,
        })
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            &transaction,
            updated_session.id,
            SessionEventType::SessionClosed,
            &payload,
            completed_at,
        )
        .map_err(agent_session_database_error)?;

        if worktree_cleaned {
            super::standalone_complete_git::mark_standalone_worktree_cleaned_in_transaction(
                &transaction,
                ctx.session.workspace_path.as_deref(),
                completed_at,
            )
            .map_err(agent_session_database_error)?;
        }

        transaction.commit().map_err(agent_session_database_error)?;
        if let Some(archive) = archive_guard.defuse() {
            super::storage_cleanup::cleanup_completed_session_storage(
                ctx.data_dir,
                ctx.session.id,
                &ctx.session.display_mode,
                &archive.runtime_path,
                &archive.archive_path,
            );
            super::storage_cleanup::invalidate_and_prune_project_sessions(
                self.issue_repository.connection(),
                ctx.data_dir,
                ctx.session.project_id,
                completed_at,
            );
            if ctx.session.display_mode != "tui" && is_plain_jsonl_path(&archive.archive_path) {
                let _ = enqueue_async_json_archive_compression(
                    ctx.data_dir,
                    ctx.session.id,
                    ctx.session.project_id,
                    &archive.archive_path,
                    ctx.session.provider_session_id.as_deref(),
                );
            }
        }

        Ok(project_standalone_result(
            ctx,
            CompleteIssueFlowAction::Completed,
            "Standalone session completed.",
            None,
            None,
            Some(archive_path),
            worktree_cleaned,
        ))
    }

    fn build_archive_for_standalone_session(
        &self,
        data_dir: &Path,
        session: &AgentSessionRecord,
    ) -> Result<IssueSessionArchive, CommandError> {
        if is_archived_issue_log_path(data_dir, &session.log_path) {
            return Ok(IssueSessionArchive {
                session_id: session.id,
                display_mode: session.display_mode.clone(),
                archive_path: session.log_path.clone(),
                runtime_path: session.log_path.clone(),
                staged_from_runtime_path: None,
                latest_output: session.latest_output.clone(),
            });
        }
        if session.display_mode != "tui" {
            let plain =
                build_standalone_plain_archive_path(data_dir, session.project_id, session.number)?;
            return stage_json_session_archive_sync(
                plain,
                &session.log_path,
                session.id,
                &session.display_mode,
            );
        }
        let agent_type = self
            .agent_profile_repository
            .find_profile_by_id(session.agent_profile_id)
            .map_err(agent_session_database_error)?
            .map(|profile| profile.agent_type);
        let user_home = production_grok_user_home(data_dir);
        let source = prepare_tui_archive_source_with_backfill(
            &self.agent_session_repository,
            session,
            agent_type,
            resolve_codex_home(),
            user_home.as_deref(),
            None,
        );
        build_standalone_session_archive(
            data_dir,
            session.project_id,
            session.number,
            session.id,
            &session.log_path,
            &session.display_mode,
            source.as_log_source(),
        )
    }
}

fn shutdown_standalone_runtime_sessions(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: Option<&ProjectTerminalRegistry>,
    session_id: i64,
) {
    if pty_sessions.contains(session_id) {
        let _ = pty_sessions.kill_and_wait(session_id);
    }
    if let Some(terminals) = project_terminals {
        ProjectTerminalService::close_temporary_terminals_for_agent_session(
            terminals,
            pty_sessions,
            session_id,
        );
    }
    if let Some(handle) = agent_sessions.unregister(session_id) {
        handle.shutdown();
    }
}

fn production_grok_user_home(data_dir: &Path) -> Option<PathBuf> {
    if data_dir.file_name().and_then(|name| name.to_str())
        != Some(crate::local_data_path::REDWHISK_DATA_DIR_NAME)
    {
        return None;
    }
    data_dir.parent().map(Path::to_path_buf)
}
