use std::path::Path;

use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value};

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{
    open_initialized, reclaim_incremental_pages, DatabaseConfig, DATABASE_FILE_NAME,
    DEFAULT_INCREMENTAL_VACUUM_PAGES,
};
use crate::db::event_repository::EventRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::cleanup_backlog_session_storage;
use crate::features::project::commands::emit_project_list_changed;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::features::workflow::engine::runtime_events::emit_workflow_run_updated;
use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;
use crate::secret_store::SecretStore;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{AdvanceIssueStatusInput, IssueRecord};
use crate::types::session_event::SessionEventType;
use crate::types::workflow_run::{
    WorkflowRunEventRecord, WorkflowRunEventType, WorkflowRunListFilter, WorkflowRunStatus,
};

use super::completion::progress::CompletionProgressSink;
use super::service::IssueService;
use super::session_runtime_cleanup::{
    emit_agent_session_list_changed_from_issue, list_issue_session_snapshots_in_data_dir,
    shutdown_issue_sessions_after_status_change_in_data_dir,
};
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

/// Issue 取消或退回 `backlog` / `planning` 时同步将关联活跃 `workflow_runs` 置为 `cancelled` 并记录 `run_finished`。
pub(super) fn cancel_active_workflow_runs_for_issue_in_transaction(
    transaction: &Transaction<'_>,
    issue_id: i64,
    reason: &str,
    updated_at: i64,
) -> Result<Vec<i64>, CommandError> {
    let mut stmt = transaction
        .prepare(
            "SELECT id, project_id
             FROM workflow_runs
             WHERE issue_id = ?1 AND status IN ('running', 'waiting_approval', 'failed')",
        )
        .map_err(issue_database_error)?;
    let active_runs = stmt
        .query_map(params![issue_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(issue_database_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(issue_database_error)?;
    drop(stmt);

    if active_runs.is_empty() {
        return Ok(Vec::new());
    }

    let payload = json!({
        "status": "cancelled",
        "reason": reason,
    })
    .to_string();
    let mut cancelled_ids = Vec::with_capacity(active_runs.len());
    for (run_id, project_id) in active_runs {
        transaction
            .execute(
                "UPDATE workflow_runs
                 SET status = 'cancelled', active_node_id = NULL, finished_at = ?1, updated_at = ?1
                 WHERE id = ?2",
                params![updated_at, run_id],
            )
            .map_err(issue_database_error)?;
        transaction
            .execute(
                "UPDATE workflow_run_nodes
                 SET finished_at = ?1, updated_at = ?1
                 WHERE run_id = ?2 AND status = 'running'",
                params![updated_at, run_id],
            )
            .map_err(issue_database_error)?;
        transaction
            .execute(
                "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
                 VALUES (?1, ?2, ?3, NULL, 'run_finished', 0, 0, ?4, ?5)",
                params![run_id, issue_id, project_id, payload, updated_at],
            )
            .map_err(issue_database_error)?;
        let seq = transaction.last_insert_rowid();
        let cancel_event = WorkflowRunEventRecord {
            seq,
            run_id,
            issue_id,
            project_id,
            node_id: None,
            event_type: WorkflowRunEventType::RunFinished,
            attempt: 0,
            rework_count: 0,
            payload: json!({
                "status": "cancelled",
                "reason": reason,
            }),
            created_at: updated_at,
        };
        super::progress_sync::sync_workflow_progress_in_transaction(
            transaction,
            run_id,
            &[cancel_event],
            updated_at,
        )?;
        cancelled_ids.push(run_id);
    }
    Ok(cancelled_ids)
}

fn list_active_workflow_run_ids_in_data_dir(data_dir: &Path, issue_id: i64) -> Vec<i64> {
    if !data_dir.join(DATABASE_FILE_NAME).exists() {
        return Vec::new();
    }
    let Ok(db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return Vec::new();
    };
    WorkflowRunRepository::new(&db.connection)
        .list_runs(&WorkflowRunListFilter {
            issue_id: Some(issue_id),
            statuses: Some(vec![
                WorkflowRunStatus::Running,
                WorkflowRunStatus::WaitingApproval,
                WorkflowRunStatus::Failed,
            ]),
            ..Default::default()
        })
        .map(|runs| runs.into_iter().map(|r| r.id).collect())
        .unwrap_or_default()
}

fn cancel_runs_after_issue_status_change(
    app: Option<&tauri::AppHandle>,
    data_dir: &Path,
    workflow_runtime: &WorkflowRuntimeManager,
    issue_id: i64,
    previous_active_run_ids: &[i64],
) {
    if previous_active_run_ids.is_empty() {
        return;
    }
    let Ok(db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return;
    };
    let Ok(runs) = WorkflowRunRepository::new(&db.connection).list_runs(&WorkflowRunListFilter {
        issue_id: Some(issue_id),
        statuses: Some(vec![WorkflowRunStatus::Cancelled]),
        ..Default::default()
    }) else {
        return;
    };
    for run in runs {
        if previous_active_run_ids.contains(&run.id) {
            workflow_runtime.cancel_run_scripts(run.id);
            emit_workflow_run_updated(app, Some(workflow_runtime), &run);
            if let Some(app_handle) = app {
                super::emit_issue_timeline_changed(app_handle, Some(issue_id), None);
            }
            workflow_runtime.notify_outbox_worker();
        }
    }
}

#[cfg(test)]
pub(crate) fn advance_issue_status_with_runtime_cleanup(
    app: Option<&tauri::AppHandle>,
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    workflow_runtime: &WorkflowRuntimeManager,
    input: AdvanceIssueStatusInput,
) -> Result<IssueRecord, CommandError> {
    advance_issue_status_with_runtime_cleanup_with_secrets_and_progress(
        app,
        data_dir,
        pty_sessions,
        agent_sessions,
        project_terminals,
        workflow_runtime,
        &crate::secret_store::InMemorySecretStore::new(),
        input,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn advance_issue_status_with_runtime_cleanup_with_secrets_and_progress(
    app: Option<&tauri::AppHandle>,
    data_dir: &Path,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    workflow_runtime: &WorkflowRuntimeManager,
    secret_store: &dyn SecretStore,
    input: AdvanceIssueStatusInput,
    on_progress: Option<&CompletionProgressSink<'_>>,
) -> Result<IssueRecord, CommandError> {
    let previous_issue = IssueService::list_issues_in_data_dir(data_dir, input.project_id)?
        .issues
        .into_iter()
        .find(|issue| issue.id == input.issue_id);
    let previous_sessions = list_issue_session_snapshots_in_data_dir(data_dir, input.issue_id);
    let previous_active_run_ids =
        list_active_workflow_run_ids_in_data_dir(data_dir, input.issue_id);
    let issue = IssueService::advance_issue_status_in_data_dir_with_secrets_and_progress(
        data_dir.to_path_buf(),
        input,
        secret_store,
        on_progress,
    )?;

    cancel_runs_after_issue_status_change(
        app,
        data_dir,
        workflow_runtime,
        issue.id,
        &previous_active_run_ids,
    );

    let status_changed = previous_issue.as_ref().map(|prev| &prev.status) != Some(&issue.status);
    let session_changes = shutdown_issue_sessions_after_status_change_in_data_dir(
        data_dir,
        pty_sessions,
        agent_sessions,
        project_terminals,
        &previous_sessions,
        previous_issue.as_ref(),
        &issue,
    );
    if let Some(app_handle) = app {
        for (session_id, reason) in session_changes {
            emit_agent_session_list_changed_from_issue(
                app_handle,
                issue.project_id,
                Some(session_id),
                reason,
            );
        }
        if status_changed {
            emit_project_list_changed(app_handle, issue.project_id, "issue_activity");
        }
    }

    Ok(issue)
}
