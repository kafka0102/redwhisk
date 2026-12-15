use std::path::Path;

use tauri::Emitter;
use tauri::State;

use super::cross_project_board::{load_issue_board_for_scope_in_data_dir, IssueBoardQuery};
use super::detail_read::read_issue_detail_in_data_dir;
use super::github_issue_mirror::{sync_connected_issues_with_secrets, IssueBoardListResponse};
use super::service::IssueService;
use super::session_runtime_cleanup::{
    cleanup_deleted_issue_runtime, emit_agent_session_list_changed_from_issue,
    shutdown_closed_issue_sessions_in_data_dir,
};
use super::stage_transition_sessions::advance_issue_status_with_runtime_cleanup;
use crate::app_state::AppState;
use crate::features::agent_session::AgentSessionService;
use crate::features::project::commands::emit_project_list_changed;
use crate::secret_store::{InMemorySecretStore, SecretStore};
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
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 查询失败。")
            .with_reason("queryFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })??;
    Ok(response)
}

#[tauri::command]
pub async fn sync_project_issues(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<IssueSyncResult, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result =
            sync_project_issues_in_data_dir_with_secrets(&data_dir, project_id, &*secret_store)?;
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to sync GitHub issues.",
        )
        .with_reason("syncFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to read GitHub issue sync status.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

pub fn sync_project_issues_in_data_dir(
    data_dir: &Path,
    project_id: i64,
) -> Result<IssueSyncResult, CommandError> {
    sync_project_issues_in_data_dir_with_secrets(data_dir, project_id, &InMemorySecretStore::new())
}

pub fn sync_project_issues_in_data_dir_with_secrets(
    data_dir: &Path,
    project_id: i64,
    secret_store: &dyn SecretStore,
) -> Result<IssueSyncResult, CommandError> {
    let database = super::archive::open_issue_database(data_dir)?;
    let repo_dir = crate::db::project_repository::ProjectRepository::new(&database.connection)
        .find_by_id(project_id)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to sync GitHub issues.",
            )
            .with_reason("syncFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
        .map(|project| std::path::PathBuf::from(project.repo_path))
        .unwrap_or_default();
    sync_connected_issues_with_secrets(
        &database.connection,
        project_id,
        repo_dir,
        now_millis(),
        secret_store,
    )
}

pub fn get_issue_sync_status_in_data_dir(
    data_dir: &Path,
    project_id: i64,
) -> Result<IssueSyncStatus, CommandError> {
    let database = super::archive::open_issue_database(data_dir)?;
    let settings = crate::db::project_issue_source_repository::ProjectIssueSourceRepository::new(
        &database.connection,
    )
    .get(project_id)
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to read GitHub issue sync status.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    if settings.is_none() {
        return Err(
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)),
        );
    }
    let (last_synced_at, sync_error) =
        crate::db::issue_external_ref_repository::IssueExternalRefRepository::new(
            &database.connection,
        )
        .sync_clock(project_id)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to read GitHub issue sync status.",
            )
            .with_reason("queryFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    Ok(IssueSyncStatus {
        last_synced_at,
        sync_error,
    })
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn emit_issue_sync_changed(app: &tauri::AppHandle, event: &IssueSyncChangedEvent) {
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
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
            .with_reason("saveFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
            .with_reason("saveFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 附件预览失败。",
        )
        .with_reason("attachmentPreviewFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 附件导出失败。",
        )
        .with_reason("attachmentExportFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 附件草稿保存失败。",
        )
        .with_reason("attachmentDraftSaveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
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
    tauri::async_runtime::spawn_blocking(move || {
        advance_issue_status_with_runtime_cleanup(
            Some(&app),
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &workflow_runtime,
            input,
        )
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
    tauri::async_runtime::spawn_blocking(move || {
        let issue = AgentSessionService::complete_issue_manual_in_data_dir(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
        )?;
        outbox_worker.notify();
        for session_id in shutdown_closed_issue_sessions_in_data_dir(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &issue,
        ) {
            emit_agent_session_list_changed_from_issue(
                &app,
                issue.project_id,
                Some(session_id),
                "session_closed",
            );
        }
        emit_project_list_changed(&app, issue.project_id, "issue_activity");
        Ok(issue)
    })
    .await
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 完成失败。")
            .with_reason("completeFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    tauri::async_runtime::spawn_blocking(move || {
        let issue = AgentSessionService::complete_issue_clean_in_data_dir(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
        )?;
        outbox_worker.notify();
        for session_id in shutdown_closed_issue_sessions_in_data_dir(
            &data_dir,
            &pty_sessions,
            &agent_sessions,
            &project_terminals,
            &issue,
        ) {
            emit_agent_session_list_changed_from_issue(
                &app,
                issue.project_id,
                Some(session_id),
                "session_closed",
            );
        }
        emit_project_list_changed(&app, issue.project_id, "issue_activity");
        Ok(issue)
    })
    .await
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 完成失败。")
            .with_reason("completeFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    tauri::async_runtime::spawn_blocking(move || {
        let result = IssueService::complete_issue_flow_in_data_dir(
            &data_dir,
            input,
            &pty_sessions,
            &agent_sessions,
        )?;
        if result.action == crate::types::issue_completion::CompleteIssueFlowAction::Completed {
            outbox_worker.notify();
            for session_id in shutdown_closed_issue_sessions_in_data_dir(
                &data_dir,
                &pty_sessions,
                &agent_sessions,
                &project_terminals,
                &result.issue,
            ) {
                emit_agent_session_list_changed_from_issue(
                    &app,
                    result.issue.project_id,
                    Some(session_id),
                    "session_closed",
                );
            }
            emit_project_list_changed(&app, result.issue.project_id, "issue_activity");
        }
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 完成失败。")
            .with_reason("completeFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    tauri::async_runtime::spawn_blocking(move || {
        AgentSessionService::reconcile_unrecoverable_running_sessions_in_data_dir(
            &data_dir,
            input.project_id,
            &pty_sessions,
            &agent_sessions,
        )?;
        let result = IssueService::detect_agent_commit_completion_in_data_dir(data_dir, input)?;
        if result.outcome == crate::types::issue::DetectAgentCommitCompletionOutcome::Completed {
            outbox_worker.notify();
        }
        Ok(result)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 完成检测失败。",
        )
        .with_reason("completeDetectionFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Issue 摘要读取失败。",
        )
        .with_reason("summaryReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to read issue detail.",
            )
            .with_reason("detailReadFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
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
    .map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 删除失败。")
            .with_reason("deleteFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
    let event_data_dir = data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = AgentSessionService::delete_issue_worktree_in_data_dir(data_dir, input)?;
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

pub(crate) fn prepare_issue_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
            .with_reason("saveFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
                .with_reason("saveFailed")
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    Ok(data_dir)
}
