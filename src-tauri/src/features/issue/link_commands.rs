use tauri::State;

use crate::app_state::AppState;
use crate::features::project::commands::emit_project_list_changed;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_detail::{
    IssueDetailRecord, IssueLinkRecord, LinkExistingRemoteIssueInput, PreviewPublishIssueInput,
    PreviewPublishIssueResponse, PublishIssueToRemoteInput, PushIssueTextToRemoteInput,
    RefreshIssueLinkCapabilitiesInput, RetryIssueLinkOutboxInput, UnlinkIssueLinkInput,
};
use crate::types::issue_mirror::{IssueSyncChangedEvent, IssueSyncOutcome};

use super::archive::open_issue_database;
use super::commands::{emit_issue_sync_changed, prepare_issue_data_dir};
use super::completion_comment::emit_issue_timeline_changed;
#[cfg(test)]
pub(super) use super::link_existing_service::link_existing_remote_issue_on;
use super::link_existing_service::link_existing_remote_issue_with_status_on_with_secrets as link_existing_with_status_on;
#[cfg(test)]
pub(super) use super::link_publish_service::{
    preview_publish_issue_to_remote_on, publish_issue_to_remote_on,
};
use super::link_publish_service::{
    preview_publish_issue_to_remote_on as preview_publish_on,
    publish_issue_to_remote_on as publish_on,
};
#[cfg(test)]
pub(super) use super::link_service::{
    push_issue_text_to_remote_on, refresh_issue_link_capabilities_on, retry_issue_link_outbox_on,
    unlink_issue_link_on,
};
use super::link_service::{
    push_issue_text_to_remote_on_with_secrets as push_text_on,
    refresh_issue_link_capabilities_on_with_secrets as refresh_caps_on,
    retry_issue_link_outbox_on as retry_outbox_on, unlink_issue_link_on as unlink_on,
};
use super::outbox_worker::emit_issue_detail_changed;

#[tauri::command]
pub async fn preview_publish_issue_to_remote(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PreviewPublishIssueInput,
) -> Result<PreviewPublishIssueResponse, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        preview_publish_on(&db.connection, input)
    })
    .await
    .map_err(|error| join_error("queryFailed", error))?
}

#[tauri::command]
pub async fn publish_issue_to_remote(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PublishIssueToRemoteInput,
) -> Result<IssueLinkRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let outbox_worker = state.outbox_worker.clone();
    let issue_id = input.issue_id;
    let link = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        publish_on(&db.connection, &outbox_worker, input)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    Ok(link)
}

#[tauri::command]
pub async fn link_existing_remote_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: LinkExistingRemoteIssueInput,
) -> Result<IssueLinkRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    let project_id = input.project_id;
    let issue_id = input.issue_id;
    let is_pull = input.conflict_strategy == "pull";
    let (link, status_changed) = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        link_existing_with_status_on(&db.connection, input, &*secret_store)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    emit_issue_timeline_changed(&app, Some(issue_id), None);
    if status_changed {
        emit_issue_sync_changed(
            &app,
            &IssueSyncChangedEvent {
                project_id,
                outcome: IssueSyncOutcome::Synced,
            },
        );
    }
    if is_pull || status_changed {
        emit_project_list_changed(&app, project_id, "issue_activity");
    }
    Ok(link)
}

#[tauri::command]
pub async fn refresh_issue_link_capabilities(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RefreshIssueLinkCapabilitiesInput,
) -> Result<IssueLinkRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let outbox_worker = state.outbox_worker.clone();
    let secret_store = state.secret_store.clone();
    let issue_id = input.issue_id;
    let link = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        refresh_caps_on(&db.connection, &outbox_worker, input, &*secret_store)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    Ok(link)
}

#[tauri::command]
pub async fn unlink_issue_link(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UnlinkIssueLinkInput,
) -> Result<IssueDetailRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let issue_id = input.issue_id;
    let detail = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        unlink_on(&db.connection, input)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    Ok(detail)
}

#[tauri::command]
pub async fn push_issue_text_to_remote(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PushIssueTextToRemoteInput,
) -> Result<IssueLinkRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    let issue_id = input.issue_id;
    let link = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        push_text_on(&db.connection, input, &*secret_store)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    Ok(link)
}

#[tauri::command]
pub async fn retry_issue_link_outbox(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RetryIssueLinkOutboxInput,
) -> Result<IssueDetailRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    let outbox_worker = state.outbox_worker.clone();
    let issue_id = input.issue_id;
    let detail = tauri::async_runtime::spawn_blocking(move || {
        let db = open_issue_database(&data_dir)?;
        retry_outbox_on(&db.connection, &outbox_worker, input)
    })
    .await
    .map_err(|error| join_error("saveFailed", error))??;
    emit_issue_detail_changed(&app, issue_id);
    Ok(detail)
}

fn join_error(reason: &'static str, error: impl ToString) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Issue link operation failed.",
    )
    .with_reason(reason)
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
