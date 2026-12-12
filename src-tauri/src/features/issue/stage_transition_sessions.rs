use std::path::Path;

use rusqlite::{Connection, Transaction};
use serde_json::{json, Value};

use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{reclaim_incremental_pages, DEFAULT_INCREMENTAL_VACUUM_PAGES};
use crate::db::event_repository::EventRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::features::agent_session::cleanup_backlog_session_storage;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_event::SessionEventType;

use super::validation::issue_database_error;

pub(super) struct ReturnedSessionCleanup {
    pub(super) session_id: i64,
    pub(super) log_path: String,
    pub(super) runtime_log_path: Option<String>,
}

/// 退回 `backlog` / `planning` 时关闭全部运行中会话并软删该 Issue 下全部未删会话（同步释放租约）。
pub(super) fn cleanup_issue_sessions_for_return_in_transaction(
    transaction: &Transaction<'_>,
    issue_id: i64,
    updated_at: i64,
    session_close_reason: &str,
    close_err: (&'static str, &'static str),
    remove_err: (&'static str, &'static str),
) -> Result<Vec<ReturnedSessionCleanup>, CommandError> {
    let sessions = AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(
        transaction,
        issue_id,
    )
    .map_err(issue_database_error)?;
    let mut cleanups = Vec::with_capacity(sessions.len());

    for session in sessions {
        if session.status == AgentSessionStatus::Running {
            let closed_session = AgentSessionRepository::mark_terminated_in_transaction(
                transaction,
                session.id,
                AgentSessionStatus::Closed,
                updated_at,
            )
            .map_err(issue_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueValidationFailed, close_err.1)
                    .with_reason(close_err.0)
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", session.id),
                    )
            })?;

            let session_event_payload = json!({
                "sessionId": closed_session.id,
                "issueId": closed_session.issue_id,
                "status": "closed",
                "reason": session_close_reason,
                "logPath": closed_session.log_path,
            })
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                transaction,
                closed_session.id,
                SessionEventType::SessionClosed,
                &session_event_payload,
                updated_at,
            )
            .map_err(issue_database_error)?;
        }

        let deleted =
            AgentSessionRepository::soft_delete_in_transaction(transaction, session.id, updated_at)
                .map_err(issue_database_error)?;
        if !deleted {
            return Err(
                CommandError::new(CommandErrorCode::IssueValidationFailed, remove_err.1)
                    .with_reason(remove_err.0)
                    .with_detail(
                        ErrorDetail::new("AgentSession").with_value("sessionId", session.id),
                    ),
            );
        }

        cleanups.push(ReturnedSessionCleanup {
            session_id: session.id,
            log_path: session.log_path,
            runtime_log_path: session.runtime_log_path,
        });
    }

    Ok(cleanups)
}

/// 事务提交后清理退回阶段全部已软删会话的日志与附件目录并回收空闲页。
pub(super) fn cleanup_returned_sessions_after_commit(
    data_dir: &Path,
    connection: &Connection,
    sessions: &[ReturnedSessionCleanup],
) {
    if sessions.is_empty() {
        return;
    }
    let repo = AgentSessionRepository::new(connection);
    for session in sessions {
        let runtime_log_path = session.runtime_log_path.clone().or_else(|| {
            repo.find_runtime_log_path_for_cleanup(session.session_id)
                .ok()
                .flatten()
        });
        cleanup_backlog_session_storage(
            data_dir,
            session.session_id,
            (!session.log_path.is_empty()).then_some(session.log_path.as_str()),
            runtime_log_path.as_deref(),
        );
    }
    reclaim_incremental_pages(connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
}

/// 切入 `blocked` 时暂停全部 `running` 会话为 `stopped`（保留日志与 Worktree 租约）。
pub(super) fn pause_running_sessions_for_blocked_in_transaction(
    transaction: &Transaction<'_>,
    issue_id: i64,
    updated_at: i64,
) -> Result<(), CommandError> {
    let sessions = AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(
        transaction,
        issue_id,
    )
    .map_err(issue_database_error)?;

    for session in sessions {
        if session.status != AgentSessionStatus::Running {
            continue;
        }
        let stopped_session = AgentSessionRepository::mark_terminated_in_transaction(
            transaction,
            session.id,
            AgentSessionStatus::Stopped,
            updated_at,
        )
        .map_err(issue_database_error)?
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "Failed to pause linked agent session when marking issue blocked.",
            )
            .with_reason("blockedPauseSessionFailed")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
        })?;

        let session_event_payload = json!({
            "sessionId": stopped_session.id,
            "issueId": stopped_session.issue_id,
            "status": "stopped",
            "exitCode": Value::Null,
            "reason": "status_menu_blocked",
            "logPath": stopped_session.log_path,
        })
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            transaction,
            stopped_session.id,
            SessionEventType::SessionExited,
            &session_event_payload,
            updated_at,
        )
        .map_err(issue_database_error)?;
    }

    Ok(())
}

/// 切入 `cancelled` 时将全部非 `closed` 会话收敛为 `closed`（保留记录与日志，释放 Worktree 租约）。
pub(super) fn close_sessions_for_cancelled_in_transaction(
    transaction: &Transaction<'_>,
    issue_id: i64,
    updated_at: i64,
) -> Result<Vec<i64>, CommandError> {
    let sessions = AgentSessionMultiRepository::list_non_deleted_by_issue_id_in_transaction(
        transaction,
        issue_id,
    )
    .map_err(issue_database_error)?;
    let mut closed_ids = Vec::new();

    for session in sessions {
        if session.status == AgentSessionStatus::Closed {
            continue;
        }
        let closed_session =
            if session.status == AgentSessionStatus::Running && session.closed_at.is_none() {
                AgentSessionRepository::mark_terminated_in_transaction(
                    transaction,
                    session.id,
                    AgentSessionStatus::Closed,
                    updated_at,
                )
                .map_err(issue_database_error)?
            } else {
                IssueStageRepository::close_non_closed_session_in_transaction(
                    transaction,
                    session.id,
                    updated_at,
                )
                .map_err(issue_database_error)?
            }
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::IssueValidationFailed,
                    "Failed to close linked agent session when cancelling issue.",
                )
                .with_reason("cancelledCloseSessionFailed")
                .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session.id))
            })?;

        let session_event_payload = json!({
            "sessionId": closed_session.id,
            "issueId": closed_session.issue_id,
            "status": "closed",
            "reason": "status_menu_cancelled",
            "logPath": closed_session.log_path,
        })
        .to_string();
        EventRepository::insert_session_event_in_transaction(
            transaction,
            closed_session.id,
            SessionEventType::SessionClosed,
            &session_event_payload,
            updated_at,
        )
        .map_err(issue_database_error)?;
        closed_ids.push(closed_session.id);
    }

    Ok(closed_ids)
}
