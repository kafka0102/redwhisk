//! Remote Issue unavailable recovery.
//!
//! A 404/410/forbidden probe keeps the local Issue and marks the external
//! identity unavailable. Keep-local, unlink, and retry share one entry.

use rusqlite::{Connection, OptionalExtension};

use std::path::Path;

use tauri::State;

use super::github_issue_mirror::{view_remote_issue, ForgeIssueError};
use crate::app_state::AppState;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_detail::{
    ApplyIssueRecoveryInput, GetIssueDetailInput, IssueDetailRecord, RecoveryAction,
    UnavailableBanner,
};
use crate::types::issue_mirror::{IssueSyncChangedEvent, IssueSyncOutcome};

use super::archive::open_issue_database;
use super::detail_read::read_issue_detail;
use super::validation::{issue_database_error, issue_not_found};

#[path = "unavailable_recovery_probe.rs"]
mod probe;
#[cfg(test)]
pub(super) use probe::apply_probe_remote_issue_if_active;
#[cfg(not(test))]
use probe::apply_probe_remote_issue_if_active;
use probe::probe_for_retry;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct AvailabilityRefreshOutcome {
    pub(crate) timeline_updated: bool,
    pub(crate) status_changed: bool,
}

/// What a per-issue remote probe observed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteProbeKind {
    NotFound,
    Gone,
    Forbidden,
    Available,
    Failed,
}

/// Detail recovery entry. The three user actions and a probe share it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IssueRecoveryRequest {
    Probe(RemoteProbeKind),
    KeepLocal,
    Unlink,
    Retry(RemoteProbeKind),
}

pub(crate) fn apply_issue_recovery_request(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    request: IssueRecoveryRequest,
) -> Result<(), CommandError> {
    match request {
        IssueRecoveryRequest::KeepLocal => keep_local(connection, project_id, issue_id),
        IssueRecoveryRequest::Unlink => unlink(connection, project_id, issue_id),
        IssueRecoveryRequest::Probe(RemoteProbeKind::Available)
        | IssueRecoveryRequest::Retry(RemoteProbeKind::Available) => {
            mark_sync_status(connection, project_id, issue_id, "synced")
        }
        IssueRecoveryRequest::Probe(_) | IssueRecoveryRequest::Retry(_) => {
            mark_sync_status(connection, project_id, issue_id, "unavailable")
        }
    }
}

pub(crate) fn refresh_remote_availability_with_outcomes_with_secrets(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    secret_store: &dyn SecretStore,
) -> Result<AvailabilityRefreshOutcome, CommandError> {
    let linked = connection
        .query_row(
            "SELECT provider, external_number, sync_status FROM issue_external_refs WHERE issue_id = ?1 AND project_id = ?2",
            rusqlite::params![issue_id, project_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
        )
        .optional()
        .map_err(issue_database_error)?;
    let Some((provider, number, status)) = linked else {
        return Ok(AvailabilityRefreshOutcome::default());
    };
    if matches!(status.as_str(), "kept_local" | "unlinked") {
        return Ok(AvailabilityRefreshOutcome::default());
    }
    let repo_path: Option<String> = connection
        .query_row(
            "SELECT repo_path FROM projects WHERE id = ?1",
            rusqlite::params![project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(issue_database_error)?;
    let Some(repo_path) = repo_path.filter(|path| !path.trim().is_empty()) else {
        return Ok(AvailabilityRefreshOutcome::default());
    };
    let (request, viewed_stdout) = match view_remote_issue(&provider, Path::new(&repo_path), number)
    {
        Ok(stdout) => (
            IssueRecoveryRequest::Probe(RemoteProbeKind::Available),
            Some(stdout),
        ),
        Err(ForgeIssueError::NotFound) => {
            (IssueRecoveryRequest::Probe(RemoteProbeKind::NotFound), None)
        }
        Err(ForgeIssueError::Gone) => (IssueRecoveryRequest::Probe(RemoteProbeKind::Gone), None),
        Err(ForgeIssueError::Forbidden) => (
            IssueRecoveryRequest::Probe(RemoteProbeKind::Forbidden),
            None,
        ),
        Err(_) => return Ok(AvailabilityRefreshOutcome::default()),
    };
    // The CLI call yields the connection. Keep-local or unlink during that
    // window must not be overwritten by the probe result.
    if matches!(
        sync_status(connection, issue_id)?.as_deref(),
        Some("kept_local" | "unlinked")
    ) {
        return Ok(AvailabilityRefreshOutcome::default());
    }
    apply_issue_recovery_request(connection, project_id, issue_id, request)?;
    let Some(stdout) = viewed_stdout else {
        return Ok(AvailabilityRefreshOutcome::default());
    };
    let status_changed =
        apply_probe_remote_issue_if_active(connection, project_id, issue_id, &provider, &stdout)?;
    let timeline_updated = super::remote_timeline_sync::sync_remote_issue_timeline_with_secrets(
        connection,
        project_id,
        issue_id,
        &provider,
        Path::new(&repo_path),
        number,
        secret_store,
    )
    .map(|stats| stats.has_changes())
    .unwrap_or(false);
    Ok(AvailabilityRefreshOutcome {
        timeline_updated,
        status_changed,
    })
}

#[cfg(test)]
pub(crate) fn refresh_issue_remote_availability_in_data_dir_with_status(
    data_dir: &Path,
    input: GetIssueDetailInput,
) -> Result<(IssueDetailRecord, bool), CommandError> {
    refresh_issue_remote_availability_in_data_dir_with_status_and_secrets(
        data_dir,
        &crate::secret_store::InMemorySecretStore::new(),
        input,
    )
}

#[cfg(test)]
pub(crate) fn refresh_issue_remote_availability_in_data_dir_with_status_and_secrets(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: GetIssueDetailInput,
) -> Result<(IssueDetailRecord, bool), CommandError> {
    refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
        data_dir,
        secret_store,
        input,
    )
    .map(|(detail, outcome)| (detail, outcome.timeline_updated))
}

pub(crate) fn refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: GetIssueDetailInput,
) -> Result<(IssueDetailRecord, AvailabilityRefreshOutcome), CommandError> {
    let database = open_issue_database(data_dir)?;
    let outcome = refresh_remote_availability_with_outcomes_with_secrets(
        &database.connection,
        input.project_id,
        input.issue_id,
        secret_store,
    )?;
    let detail = read_issue_detail(&database.connection, &input)?;
    Ok((detail, outcome))
}

#[cfg(test)]
pub(crate) fn refresh_issue_remote_availability_in_data_dir(
    data_dir: &Path,
    input: GetIssueDetailInput,
) -> Result<IssueDetailRecord, CommandError> {
    refresh_issue_remote_availability_in_data_dir_with_status(data_dir, input)
        .map(|(detail, _timeline_updated)| detail)
}

pub(crate) fn apply_issue_recovery_in_data_dir_with_status(
    data_dir: &Path,
    input: ApplyIssueRecoveryInput,
) -> Result<(IssueDetailRecord, bool), CommandError> {
    let database = open_issue_database(data_dir)?;
    let status_changed = match input.action {
        RecoveryAction::KeepLocal => {
            apply_issue_recovery_request(
                &database.connection,
                input.project_id,
                input.issue_id,
                IssueRecoveryRequest::KeepLocal,
            )?;
            false
        }
        RecoveryAction::Unlink => {
            apply_issue_recovery_request(
                &database.connection,
                input.project_id,
                input.issue_id,
                IssueRecoveryRequest::Unlink,
            )?;
            false
        }
        RecoveryAction::Retry => {
            let (probe, viewed) =
                probe_for_retry(&database.connection, input.project_id, input.issue_id)?;
            if matches!(
                sync_status(&database.connection, input.issue_id)?.as_deref(),
                Some("kept_local" | "unlinked")
            ) {
                false
            } else {
                apply_issue_recovery_request(
                    &database.connection,
                    input.project_id,
                    input.issue_id,
                    IssueRecoveryRequest::Retry(probe),
                )?;
                if let Some((provider, stdout)) = viewed {
                    apply_probe_remote_issue_if_active(
                        &database.connection,
                        input.project_id,
                        input.issue_id,
                        &provider,
                        &stdout,
                    )?
                } else {
                    false
                }
            }
        }
    };
    let detail = read_issue_detail(
        &database.connection,
        &GetIssueDetailInput {
            project_id: input.project_id,
            issue_id: input.issue_id,
        },
    )?;
    Ok((detail, status_changed))
}

fn emit_status_changed_events(app: &tauri::AppHandle, project_id: i64, issue_id: i64) {
    super::commands::emit_issue_sync_changed(
        app,
        &IssueSyncChangedEvent {
            project_id,
            outcome: IssueSyncOutcome::Synced,
        },
    );
    super::outbox_worker::emit_issue_detail_changed(app, issue_id);
    crate::features::project::commands::emit_project_list_changed(
        app,
        project_id,
        "issue_activity",
    );
}

#[tauri::command]
pub async fn refresh_issue_remote_availability(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueDetailInput,
) -> Result<IssueDetailRecord, CommandError> {
    let data_dir = super::commands::prepare_issue_data_dir(&app, &state)?;
    let secret_store = state.secret_store.clone();
    let project_id = input.project_id;
    let issue_id = input.issue_id;
    let (detail, outcome) = tauri::async_runtime::spawn_blocking(move || {
        refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
            &data_dir,
            &*secret_store,
            input,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to refresh issue availability.",
        )
        .with_reason("availabilityRefreshFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })??;
    if outcome.timeline_updated {
        super::completion_comment::emit_issue_timeline_changed(&app, Some(issue_id), None);
    }
    if outcome.status_changed {
        emit_status_changed_events(&app, project_id, issue_id);
    }
    Ok(detail)
}

#[tauri::command]
pub async fn apply_issue_recovery(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ApplyIssueRecoveryInput,
) -> Result<IssueDetailRecord, CommandError> {
    let data_dir = super::commands::prepare_issue_data_dir(&app, &state)?;
    let project_id = input.project_id;
    let issue_id = input.issue_id;
    let (detail, status_changed) = tauri::async_runtime::spawn_blocking(move || {
        apply_issue_recovery_in_data_dir_with_status(&data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to recover the unavailable issue.",
        )
        .with_reason("recoveryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })??;
    if status_changed {
        emit_status_changed_events(&app, project_id, issue_id);
    }
    Ok(detail)
}

pub(crate) fn unavailable_banner(
    connection: &Connection,
    issue_id: i64,
) -> Result<Option<UnavailableBanner>, CommandError> {
    let status = sync_status(connection, issue_id)?;
    Ok(match status.as_deref() {
        Some("unavailable") => Some(UnavailableBanner {
            actions: vec![
                RecoveryAction::KeepLocal,
                RecoveryAction::Unlink,
                RecoveryAction::Retry,
            ],
            shows_delete_confirmation: false,
        }),
        _ => None,
    })
}

pub(crate) fn hides_linked_projection(
    connection: &Connection,
    issue_id: i64,
) -> Result<bool, CommandError> {
    Ok(matches!(
        sync_status(connection, issue_id)?.as_deref(),
        Some("kept_local" | "unlinked")
    ))
}

pub(crate) fn sync_skips_issue(connection: &Connection, issue_id: i64) -> rusqlite::Result<bool> {
    let status: Option<String> = connection
        .query_row(
            "SELECT sync_status FROM issue_external_refs WHERE issue_id = ?1",
            rusqlite::params![issue_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(matches!(status.as_deref(), Some("kept_local" | "unlinked")))
}

fn keep_local(connection: &Connection, project_id: i64, issue_id: i64) -> Result<(), CommandError> {
    mark_sync_status(connection, project_id, issue_id, "kept_local")?;
    let updated = connection
        .execute(
            "UPDATE issues SET source = 'local' WHERE id = ?1 AND project_id = ?2 AND del = 0",
            rusqlite::params![issue_id, project_id],
        )
        .map_err(issue_database_error)?;
    if updated == 0 {
        return Err(issue_not_found(issue_id));
    }
    Ok(())
}

fn unlink(connection: &Connection, project_id: i64, issue_id: i64) -> Result<(), CommandError> {
    let identity = connection
        .query_row(
            "SELECT provider, external_url
             FROM issue_external_refs
             WHERE issue_id = ?1 AND project_id = ?2",
            rusqlite::params![issue_id, project_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(issue_id))?;
    mark_sync_status(connection, project_id, issue_id, "unlinked")?;
    let payload = serde_json::json!({ "externalUrl": identity.1 }).to_string();
    connection
        .execute(
            "INSERT INTO issue_remote_events (
                issue_id, provider, remote_event_id, event_type, payload_json, remote_created_at
             ) VALUES (?1, ?2, 'remote-origin', 'remote_origin', ?3, 1)",
            rusqlite::params![issue_id, identity.0, payload],
        )
        .map_err(issue_database_error)?;
    Ok(())
}

pub(crate) fn mark_sync_status(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    sync_status: &str,
) -> Result<(), CommandError> {
    let updated = crate::db::agent_team_repository_helpers::with_savepoint(
        connection,
        "mark_sync_status_dual_write",
        || {
            let updated = connection.execute(
                "UPDATE issue_external_refs
                 SET sync_status = ?1
                 WHERE issue_id = ?2 AND project_id = ?3",
                rusqlite::params![sync_status, issue_id, project_id],
            )?;
            if updated > 0 {
                crate::db::issue_link_repository::IssueLinkRepository::update_sync_status_by_issue(
                    connection,
                    Some(project_id),
                    issue_id,
                    sync_status,
                )?;
            }
            Ok(updated)
        },
    )
    .map_err(issue_database_error)?;
    if updated == 0 {
        return Err(issue_not_found(issue_id));
    }
    Ok(())
}

fn sync_status(connection: &Connection, issue_id: i64) -> Result<Option<String>, CommandError> {
    connection
        .query_row(
            "SELECT sync_status FROM issue_external_refs WHERE issue_id = ?1",
            rusqlite::params![issue_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(issue_database_error)
}

#[cfg(test)]
#[path = "unavailable_recovery_test.rs"]
mod tests;

#[cfg(test)]
#[path = "unavailable_recovery_actions_test.rs"]
mod action_tests;

#[cfg(test)]
#[path = "unavailable_recovery_timeline_test.rs"]
mod timeline_tests;
