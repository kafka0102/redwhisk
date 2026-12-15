use std::path::Path;

use tauri::{Emitter, State};

use super::commands::prepare_project_data_dir;
use super::issue_source_multi_remote::{sync_source_impl, test_connection_impl};
use super::issue_source_multi_service::{
    clear_pat_impl, create_multica_source_impl, delete_source_impl, list_sources_impl,
    update_multica_source_impl,
};
use crate::app_state::AppState;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_mirror::{
    IssueSyncChangedEvent, IssueSyncOutcome, ISSUE_SYNC_CHANGED_EVENT,
};
use crate::types::project_issue_source::{
    CreateMulticaIssueSourceInput, ProjectIssueSourceRecord, ProjectIssueSourceSyncOutcome,
    TestMulticaConnectionInput, TestMulticaConnectionResponse, UpdateMulticaIssueSourceInput,
};

#[tauri::command]
pub fn list_project_issue_sources(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<Vec<ProjectIssueSourceRecord>, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    list_project_issue_sources_in_data_dir(&data_dir, &*state.secret_store, project_id)
}

#[tauri::command]
pub fn create_multica_issue_source(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    create_multica_issue_source_with_emit(&data_dir, &*state.secret_store, input, |pid, reason| {
        super::commands::emit_project_list_changed(&app, pid, reason);
    })
}

#[tauri::command]
pub fn update_multica_issue_source(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    update_multica_issue_source_with_emit(&data_dir, &*state.secret_store, input, |pid, reason| {
        super::commands::emit_project_list_changed(&app, pid, reason);
    })
}

#[tauri::command]
pub fn delete_project_issue_source(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
    source_id: i64,
) -> Result<(), CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    delete_project_issue_source_with_emit(
        &data_dir,
        &*state.secret_store,
        project_id,
        source_id,
        |pid, reason| {
            super::commands::emit_project_list_changed(&app, pid, reason);
        },
    )
}

#[tauri::command]
pub async fn test_multica_connection(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: TestMulticaConnectionInput,
) -> Result<TestMulticaConnectionResponse, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        test_multica_connection_with_secrets(&data_dir, &*secret_store, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectPersistenceFailed,
            "Failed to test Multica connection.",
        )
        .with_reason("loadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub fn clear_multica_pat(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    clear_multica_pat_with_emit(
        &data_dir,
        &*state.secret_store,
        project_id,
        source_id,
        |pid, reason| {
            super::commands::emit_project_list_changed(&app, pid, reason);
        },
    )
}

#[tauri::command]
pub async fn sync_project_issue_source(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    tauri::async_runtime::spawn_blocking(move || {
        sync_project_issue_source_with_emit(
            &data_dir,
            &*secret_store,
            project_id,
            source_id,
            |pid, outcome| {
                emit_issue_sync_changed(&app, pid, outcome);
                super::commands::emit_project_list_changed(&app, pid, "issue_activity");
            },
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectPersistenceFailed,
            "Failed to sync project issue source.",
        )
        .with_reason("saveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

pub(crate) fn list_project_issue_sources_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
) -> Result<Vec<ProjectIssueSourceRecord>, CommandError> {
    list_sources_impl(data_dir, secret_store, project_id)
}

#[cfg(test)]
pub(crate) fn create_multica_issue_source_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: CreateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    create_multica_source_impl(data_dir, secret_store, input)
}

pub(crate) fn create_multica_issue_source_with_emit(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: CreateMulticaIssueSourceInput,
    emit: impl FnOnce(i64, &str),
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let created = create_multica_source_impl(data_dir, secret_store, input)?;
    emit(created.project_id, "issue_source_settings");
    Ok(created)
}

#[cfg(test)]
pub(crate) fn update_multica_issue_source_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: UpdateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    update_multica_source_impl(data_dir, secret_store, input)
}

pub(crate) fn update_multica_issue_source_with_emit(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: UpdateMulticaIssueSourceInput,
    emit: impl FnOnce(i64, &str),
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let updated = update_multica_source_impl(data_dir, secret_store, input)?;
    emit(updated.project_id, "issue_source_settings");
    Ok(updated)
}

#[cfg(test)]
pub(crate) fn delete_project_issue_source_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<(), CommandError> {
    delete_source_impl(data_dir, secret_store, project_id, source_id)
}

pub(crate) fn delete_project_issue_source_with_emit(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
    emit: impl FnOnce(i64, &str),
) -> Result<(), CommandError> {
    delete_source_impl(data_dir, secret_store, project_id, source_id)?;
    emit(project_id, "issue_source_settings");
    Ok(())
}

pub(crate) fn test_multica_connection_with_secrets(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: TestMulticaConnectionInput,
) -> Result<TestMulticaConnectionResponse, CommandError> {
    test_connection_impl(data_dir, secret_store, input)
}

#[cfg(test)]
pub(crate) fn clear_multica_pat_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    clear_pat_impl(data_dir, secret_store, project_id, source_id)
}

pub(crate) fn clear_multica_pat_with_emit(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
    emit: impl FnOnce(i64, &str),
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let updated = clear_pat_impl(data_dir, secret_store, project_id, source_id)?;
    emit(project_id, "issue_source_settings");
    Ok(updated)
}

#[cfg(test)]
pub(crate) fn sync_project_issue_source_in_data_dir(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    sync_source_impl(data_dir, secret_store, project_id, source_id)
}

pub(crate) fn sync_project_issue_source_with_emit(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
    emit: impl FnOnce(i64, IssueSyncOutcome),
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    let result = sync_source_impl(data_dir, secret_store, project_id, source_id)?;
    let mapped = match result.outcome.as_str() {
        "synced" => IssueSyncOutcome::Synced,
        "skipped" => IssueSyncOutcome::Skipped,
        "coalesced" => IssueSyncOutcome::Coalesced,
        "credential_expired" => IssueSyncOutcome::CredentialExpired,
        _ => IssueSyncOutcome::CacheFailed,
    };
    emit(project_id, mapped);
    Ok(result)
}

fn emit_issue_sync_changed(app: &tauri::AppHandle, project_id: i64, outcome: IssueSyncOutcome) {
    let _ = app.emit(
        ISSUE_SYNC_CHANGED_EVENT,
        &IssueSyncChangedEvent {
            project_id,
            outcome,
        },
    );
}
