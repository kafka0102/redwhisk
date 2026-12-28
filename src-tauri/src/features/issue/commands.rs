use tauri::Emitter;
use tauri::State;

use super::child_issue_commands::sync_child_barrier_if_terminal;
use super::completion::progress::emit_completion_progress;
use super::cross_project_board::{load_issue_board_for_scope_in_data_dir, IssueBoardQuery};
use super::detail_read::read_issue_detail_in_data_dir;
use super::github_issue_mirror::IssueBoardListResponse;
use super::outbox_worker::emit_issue_detail_changed;
use super::service::IssueService;
use super::session_runtime_cleanup::{
    cleanup_deleted_issue_runtime, emit_agent_session_list_changed_from_issue,
    shutdown_closed_issue_sessions_in_data_dir,
};
use super::stage_transition_sessions::advance_issue_status_with_runtime_cleanup_with_secrets_and_progress;
#[cfg(test)]
pub use super::sync_service::sync_project_issues_in_data_dir;
pub use super::sync_service::{
    get_issue_sync_status_in_data_dir, sync_project_issues_in_data_dir_with_secrets,
};
use crate::app_state::AppState;
use crate::features::agent_session::AgentSessionService;
use crate::features::project::commands::emit_project_list_changed;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{
    AdvanceIssueStatusInput, AgentCommitCompletionPreview, CompleteIssueCleanInput,
    CompleteIssueManualInput, CreateIssueInput, DeleteIssueInput, DeleteIssueResult,
    DeleteIssueWorktreeInput, DeleteIssueWorktreeResult, DetectAgentCommitCompletionInput,
    DetectAgentCommitCompletionResult, ExportIssueAttachmentInput, GetIssueSummaryInput,
    GetIssueTimelineInput, GetIssueWorktreeStatusInput, IssueAttachmentPreview, IssueRecord,
    IssueStatus, IssueSummaryRecord, IssueTimelineResponse, IssueWorktreeStatusResult,
    MarkIssueReviewInput, PrepareAgentCommitCompletionInput, PreviewIssueAttachmentInput,
    SaveIssueAttachmentDraftInput, SaveIssueAttachmentDraftResult, SendAgentCommitPromptInput,
    SendAgentCommitPromptResult, UpdateIssueInput,
};
use crate::types::issue_completion::{CompleteIssueFlowInput, CompleteIssueFlowResult};
use crate::types::issue_detail::RetryIssueCompletionWritebackInput;
use crate::types::issue_detail::{GetIssueDetailInput, IssueDetailRecord};
use crate::types::issue_mirror::{
    IssueSyncChangedEvent, IssueSyncOutcome, IssueSyncResult, IssueSyncStatus,
    ISSUE_SYNC_CHANGED_EVENT,
};

#[tauri::command]
pub async fn list_issues(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
    status: Option<IssueStatus>,
    per_status_limit: Option<i64>,
    source_filter: Option<String>,
) -> Result<IssueBoardListResponse, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let response = tauri::async_runtime::spawn_blocking(move || {
        load_issue_board_for_scope_in_data_dir(
            &data_dir,
            project_id,
            &pty_sessions,
            &agent_sessions,
            IssueBoardQuery {
                source_filter: source_filter.as_deref(),
                status,
                limit,
                offset,
                per_status_limit,
            },
        )
    })
    .await
    .map_err(|e| issue_join_err("Failed to query issues.", "queryFailed", e))??;
    Ok(response)
}

#[tauri::command]
pub async fn sync_project_issues(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
    full_sync: Option<bool>,
) -> Result<IssueSyncResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    let full_sync = full_sync.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let result = sync_project_issues_in_data_dir_with_secrets(
            &data_dir,
            project_id,
            &*secret_store,
            full_sync,
        )?;
        emit_issue_sync_changed(
            &app,
            &IssueSyncChangedEvent {
                project_id,
                outcome: result.outcome,
            },
        );
        Ok(result)
    })
    .await
    .map_err(|e| issue_join_err("Failed to sync GitHub issues.", "syncFailed", e))?
}

#[tauri::command]
pub async fn get_issue_sync_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<IssueSyncStatus, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_issue_sync_status_in_data_dir(&data_dir, project_id)
    })
    .await
    .map_err(|e| issue_join_err("Failed to read GitHub issue sync status.", "queryFailed", e))?
}

pub(super) fn emit_issue_sync_changed(app: &tauri::AppHandle, event: &IssueSyncChangedEvent) {
    let _ = app.emit(ISSUE_SYNC_CHANGED_EVENT, event);
}

#[tauri::command]
pub async fn create_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateIssueInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let created = IssueService::create_issue_in_data_dir(data_dir, input)?;
        emit_issue_sync_changed(
            &app_handle,
            &IssueSyncChangedEvent {
                project_id: created.project_id,
                outcome: IssueSyncOutcome::Synced,
            },
        );
        emit_project_list_changed(&app_handle, created.project_id, "issue_activity");
        Ok(created)
    })
    .await
    .map_err(|e| issue_join_err("Failed to save issue.", "saveFailed", e))?
}

#[tauri::command]
pub async fn update_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateIssueInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let updated = IssueService::update_issue_in_data_dir(data_dir, input)?;
        emit_project_list_changed(&app, updated.project_id, "issue_activity");
        Ok(updated)
    })
    .await
    .map_err(|e| issue_join_err("Failed to save issue.", "saveFailed", e))?
}

#[tauri::command]
pub async fn preview_issue_attachment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PreviewIssueAttachmentInput,
) -> Result<IssueAttachmentPreview, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::preview_issue_attachment_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|e| {
        issue_join_err(
            "Failed to preview issue attachment.",
            "attachmentPreviewFailed",
            e,
        )
    })?
}

#[tauri::command]
pub async fn export_issue_attachment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ExportIssueAttachmentInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::export_issue_attachment_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|e| {
        issue_join_err(
            "Failed to export issue attachment.",
            "attachmentExportFailed",
            e,
        )
    })?
}

#[tauri::command]
pub async fn save_issue_attachment_draft(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveIssueAttachmentDraftInput,
) -> Result<SaveIssueAttachmentDraftResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::save_issue_attachment_draft_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|e| {
        issue_join_err(
            "Failed to save issue attachment draft.",
            "attachmentDraftSaveFailed",
            e,
        )
    })?
}

#[tauri::command]
pub async fn mark_issue_review(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: MarkIssueReviewInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let reviewed = IssueService::mark_issue_review_in_data_dir(data_dir, input)?;
        emit_project_list_changed(&app, reviewed.project_id, "issue_activity");
        Ok(reviewed)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 状态更新失败。",
        )
        .with_reason("statusUpdateFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn advance_issue_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: AdvanceIssueStatusInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let workflow_runtime = state.workflow_runtime.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let secret_store = state.secret_store.clone();
    let outbox_worker = state.outbox_worker.clone();
    let is_completed_target = input.target_status == IssueStatus::Completed;
    tauri::async_runtime::spawn_blocking(move || {
        let emit = |event: crate::types::completion_progress::CompletionProgressEvent| {
            emit_completion_progress(&app, &event);
        };
        let issue = advance_issue_status_with_runtime_cleanup_with_secrets_and_progress(
            Some(&app),
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &workflow_runtime,
            secret_store.as_ref(),
            input,
            Some(&emit),
        )?;
        if is_completed_target {
            outbox_worker.notify();
            emit_issue_detail_changed(&app, issue.id);
            if let Some(session_id) = issue.linked_session_id {
                crate::features::agent_session::enqueue_async_json_archives_for_sessions(
                    &data_dir,
                    &[session_id],
                );
            }
        }
        sync_child_barrier_if_terminal(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &broadcaster,
            &workflow_runtime,
            &issue,
        );
        Ok(issue)
    })
    .await
    .map_err(|e| issue_join_err("Failed to update issue status.", "statusUpdateFailed", e))?
}

#[tauri::command]
pub async fn complete_issue_manual(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CompleteIssueManualInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let outbox_worker = state.outbox_worker.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let workflow_runtime = state.workflow_runtime.clone();
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let issue = AgentSessionService::complete_issue_manual_in_data_dir_with_secrets(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
            secret_store.as_ref(),
        )?;
        outbox_worker.notify();
        emit_issue_detail_changed(&app, issue.id);
        let closed_ids = shutdown_closed_issue_sessions_in_data_dir(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &issue,
        );
        for session_id in &closed_ids {
            emit_agent_session_list_changed_from_issue(
                &app,
                issue.project_id,
                Some(*session_id),
                "session_closed",
            );
        }
        crate::features::agent_session::enqueue_async_json_archives_for_sessions(
            &data_dir,
            &closed_ids,
        );
        emit_project_list_changed(&app, issue.project_id, "issue_activity");
        sync_child_barrier_if_terminal(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &broadcaster,
            &workflow_runtime,
            &issue,
        );
        Ok(issue)
    })
    .await
    .map_err(|e| issue_join_err("Failed to complete issue.", "completeFailed", e))?
}

#[tauri::command]
pub async fn complete_issue_clean(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CompleteIssueCleanInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let outbox_worker = state.outbox_worker.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let workflow_runtime = state.workflow_runtime.clone();
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let issue = AgentSessionService::complete_issue_clean_in_data_dir_with_secrets(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
            secret_store.as_ref(),
        )?;
        outbox_worker.notify();
        emit_issue_detail_changed(&app, issue.id);
        let closed_ids = shutdown_closed_issue_sessions_in_data_dir(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &issue,
        );
        for session_id in &closed_ids {
            emit_agent_session_list_changed_from_issue(
                &app,
                issue.project_id,
                Some(*session_id),
                "session_closed",
            );
        }
        crate::features::agent_session::enqueue_async_json_archives_for_sessions(
            &data_dir,
            &closed_ids,
        );
        emit_project_list_changed(&app, issue.project_id, "issue_activity");
        sync_child_barrier_if_terminal(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &broadcaster,
            &workflow_runtime,
            &issue,
        );
        Ok(issue)
    })
    .await
    .map_err(|e| issue_join_err("Failed to complete issue.", "completeFailed", e))?
}

#[tauri::command]
pub async fn complete_issue_flow(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CompleteIssueFlowInput,
) -> Result<CompleteIssueFlowResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let outbox_worker = state.outbox_worker.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let workflow_runtime = state.workflow_runtime.clone();
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let emit = |event: crate::types::completion_progress::CompletionProgressEvent| {
            emit_completion_progress(&app, &event);
        };
        let result =
            crate::features::issue::completion::commit_prompt_wake::with_completion_broadcaster(
                &broadcaster,
                || {
                    IssueService::complete_issue_flow_in_data_dir_with_secrets_and_progress(
                        &data_dir,
                        input,
                        &pty_sessions,
                        &agent_sessions,
                        secret_store.as_ref(),
                        Some(&emit),
                    )
                },
            )?;
        if result.action == crate::types::issue_completion::CompleteIssueFlowAction::Completed {
            outbox_worker.notify();
            emit_issue_detail_changed(&app, result.issue.id);
            let closed_ids = shutdown_closed_issue_sessions_in_data_dir(
                &data_dir,
                &pty_sessions,
                &agent_sessions,
                &project_terminals,
                &result.issue,
            );
            for session_id in &closed_ids {
                emit_agent_session_list_changed_from_issue(
                    &app,
                    result.issue.project_id,
                    Some(*session_id),
                    "session_closed",
                );
            }
            crate::features::agent_session::enqueue_async_json_archives_for_sessions(
                &data_dir,
                &closed_ids,
            );
            emit_project_list_changed(&app, result.issue.project_id, "issue_activity");
            sync_child_barrier_if_terminal(
                &data_dir,
                &pty_sessions,
                &agent_sessions,
                &broadcaster,
                &workflow_runtime,
                &result.issue,
            );
        }
        Ok(result)
    })
    .await
    .map_err(|e| issue_join_err("Failed to complete issue.", "completeFailed", e))?
}

#[tauri::command]
pub async fn prepare_agent_commit_completion(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PrepareAgentCommitCompletionInput,
) -> Result<AgentCommitCompletionPreview, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::prepare_agent_commit_completion_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 完成预检失败。",
        )
        .with_reason("completePrecheckFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn send_agent_commit_prompt(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SendAgentCommitPromptInput,
) -> Result<SendAgentCommitPromptResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::send_agent_commit_prompt_in_data_dir(
            data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 自动提交失败。",
        )
        .with_reason("autoCommitFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn detect_agent_commit_completion(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DetectAgentCommitCompletionInput,
) -> Result<DetectAgentCommitCompletionResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let outbox_worker = state.outbox_worker.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let workflow_runtime = state.workflow_runtime.clone();
    tauri::async_runtime::spawn_blocking(move || {
        AgentSessionService::reconcile_unrecoverable_running_sessions_in_data_dir(
            &data_dir,
            input.project_id,
            &pty_sessions,
            &agent_sessions,
        )?;
        let result =
            IssueService::detect_agent_commit_completion_in_data_dir(data_dir.clone(), input)?;
        if result.outcome == crate::types::issue::DetectAgentCommitCompletionOutcome::Completed {
            outbox_worker.notify();
            sync_child_barrier_if_terminal(
                &data_dir,
                &pty_sessions,
                &agent_sessions,
                &broadcaster,
                &workflow_runtime,
                &result.issue,
            );
        }
        Ok(result)
    })
    .await
    .map_err(|e| {
        issue_join_err(
            "Failed to detect agent commit completion.",
            "completeDetectionFailed",
            e,
        )
    })?
}

#[tauri::command]
pub async fn get_issue_summary(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueSummaryInput,
) -> Result<IssueSummaryRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        AgentSessionService::reconcile_unrecoverable_running_sessions_in_data_dir(
            &data_dir,
            input.project_id,
            &pty_sessions,
            &agent_sessions,
        )?;
        IssueService::get_issue_summary_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|e| issue_join_err("Failed to read issue summary.", "summaryReadFailed", e))?
}

#[tauri::command]
pub async fn get_issue_detail(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueDetailInput,
) -> Result<IssueDetailRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || read_issue_detail_in_data_dir(data_dir, input))
        .await
        .map_err(|e| issue_join_err("Failed to read issue detail.", "detailReadFailed", e))?
}

#[tauri::command]
pub async fn retry_issue_completion_writeback(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RetryIssueCompletionWritebackInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let outbox_worker = state.outbox_worker.clone();
    tauri::async_runtime::spawn_blocking(move || {
        super::completion::writeback_store::retry_issue_completion_writeback_in_data_dir(
            &data_dir,
            &outbox_worker,
            input,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to retry completion write-back.",
        )
        .with_reason("writebackRetryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn get_issue_timeline(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueTimelineInput,
) -> Result<IssueTimelineResponse, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        IssueService::get_issue_timeline_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 时间轴读取失败。",
        )
        .with_reason("timelineReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn delete_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteIssueInput,
) -> Result<DeleteIssueResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = IssueService::delete_issue_in_data_dir(&data_dir, input)?;

        cleanup_deleted_issue_runtime(
            &app,
            &data_dir,
            project_id,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &result,
        );

        Ok(result)
    })
    .await
    .map_err(|e| issue_join_err("Failed to delete issue.", "deleteFailed", e))?
}

#[tauri::command]
pub async fn get_issue_worktree_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueWorktreeStatusInput,
) -> Result<IssueWorktreeStatusResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        AgentSessionService::get_issue_worktree_status_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Worktree 状态查询失败。",
        )
        .with_reason("worktreeStatusQueryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn delete_issue_worktree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteIssueWorktreeInput,
) -> Result<DeleteIssueWorktreeResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let agent_skills = state.agent_skills.clone();
    let event_data_dir = data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = delete_issue_worktree_and_invalidate_skills(data_dir, input, &agent_skills)?;
        crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
            &app,
            &event_data_dir,
            project_id,
        );
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Worktree 删除失败。",
        )
        .with_reason("worktreeDeleteFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

pub(crate) fn delete_issue_worktree_and_invalidate_skills(
    data_dir: std::path::PathBuf,
    input: DeleteIssueWorktreeInput,
    agent_skills: &crate::agent_skill::index::AgentSkillIndex,
) -> Result<DeleteIssueWorktreeResult, CommandError> {
    let project_id = input.project_id;
    let result = AgentSessionService::delete_issue_worktree_in_data_dir(data_dir, input)?;
    if let Some(ws_path) = result.workspace_path.as_deref() {
        agent_skills.remove_worktree(project_id, ws_path);
    }
    Ok(result)
}

pub(crate) fn prepare_issue_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
            .with_reason("saveFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    crate::local_data_service::initialize_shared_local_data(&state.local_data, &data_dir, || {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to acquire local data lock.",
        )
        .with_reason("saveFailed")
    })?;

    Ok(data_dir)
}

fn issue_join_err(
    message: &str,
    reason: &'static str,
    error: impl std::fmt::Display,
) -> CommandError {
    CommandError::new(CommandErrorCode::IssuePersistenceFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
