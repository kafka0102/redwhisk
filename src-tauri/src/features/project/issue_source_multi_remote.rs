use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::project_issue_source_multi_repository::ProjectIssueSourceMultiRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::github_issue_mirror::sync_connected_issues_with_options;
use crate::features::issue::multica::sync::sync_multica_source;
use crate::features::issue::{ForgeIssueError, MulticaTrackerClient};
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue_mirror::IssueSyncOutcome;
use crate::types::project_issue_source::{
    MulticaProjectOption, MulticaWorkspaceOption, ProjectIssueSourceSyncOutcome,
    TestMulticaConnectionInput, TestMulticaConnectionResponse,
};

use super::issue_source_multi_service::{
    database_error, ensure_project_exists, normalize_http_base_url, open_database, source_not_found,
};

pub(super) fn test_connection_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: TestMulticaConnectionInput,
) -> Result<TestMulticaConnectionResponse, CommandError> {
    let base_url = normalize_http_base_url(&input.base_url)?;
    let explicit_pat = input
        .pat
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (pat, existing_source_id) = if let Some(pat) = explicit_pat {
        (pat, input.source_id)
    } else if let Some(source_id) = input.source_id {
        let db = open_database(data_dir)?;
        let repo = ProjectIssueSourceMultiRepository::new(&db.connection);
        let stored = repo
            .find_by_id(source_id)
            .map_err(database_error)?
            .filter(|s| {
                input
                    .project_id
                    .is_none_or(|pid| s.record.project_id == pid)
            })
            .ok_or_else(source_not_found)?;
        let pat = (!stored.credential_ref.trim().is_empty())
            .then(|| {
                secret_store
                    .get_secret(&stored.credential_ref)
                    .ok()
                    .flatten()
            })
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(pat_missing)?;
        (pat, Some(stored.record.id))
    } else {
        return Err(pat_missing());
    };

    let client = MulticaTrackerClient::new(base_url, pat, None, None).map_err(map_remote_err)?;
    let viewer = match client.get_viewer() {
        Ok(v) => v,
        Err(err) => {
            if let Some(sid) = existing_source_id {
                if input.pat.as_deref().is_none_or(|p| p.trim().is_empty()) {
                    if let Ok(db) = open_database(data_dir) {
                        let status = match err {
                            ForgeIssueError::Unauthenticated => "expired",
                            ForgeIssueError::Forbidden => "invalid",
                            ForgeIssueError::Offline => "unreachable",
                            _ => "invalid",
                        };
                        let _ = ProjectIssueSourceMultiRepository::new(&db.connection)
                            .update_auth_state(sid, status, None, now_millis());
                    }
                }
            }
            return Err(map_remote_err(err));
        }
    };
    let workspaces = client.list_workspaces().map_err(map_remote_err)?;
    let mut ws_options = Vec::with_capacity(workspaces.len());
    for ws in workspaces {
        let projects = client
            .list_projects(&ws.id)
            .map_err(map_remote_err)?
            .into_iter()
            .map(|p| MulticaProjectOption {
                id: p.id,
                name: p.name,
                key: p.key,
            })
            .collect();
        ws_options.push(MulticaWorkspaceOption {
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            projects,
        });
    }
    let viewer_name = viewer.name.clone();
    let account_login = viewer.email.unwrap_or(viewer.name);
    if let Some(sid) = existing_source_id {
        if input.pat.as_deref().is_none_or(|p| p.trim().is_empty()) {
            if let Ok(db) = open_database(data_dir) {
                let _ = ProjectIssueSourceMultiRepository::new(&db.connection).update_auth_state(
                    sid,
                    "ready",
                    Some(&account_login),
                    now_millis(),
                );
            }
        }
    }
    Ok(TestMulticaConnectionResponse {
        auth_status: "ready".to_string(),
        account_login: Some(account_login),
        viewer_name: Some(viewer_name),
        workspaces: ws_options,
    })
}

pub(super) fn sync_source_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, project_id)?;
    let repo = ProjectIssueSourceMultiRepository::new(&db.connection);
    let stored = repo
        .find_by_id(source_id)
        .map_err(database_error)?
        .filter(|s| s.record.project_id == project_id)
        .ok_or_else(source_not_found)?;
    let now_ms = now_millis();
    if stored.record.tracker_kind == "multica" {
        return sync_multica_source(&db.connection, &stored, secret_store, now_ms);
    }
    let repo_dir = ProjectRepository::new(&db.connection)
        .find_by_id(project_id)
        .map_err(database_error)?
        .map(|p| std::path::PathBuf::from(p.repo_path))
        .unwrap_or_default();
    let res = sync_connected_issues_with_options(
        &db.connection,
        project_id,
        repo_dir,
        now_ms,
        secret_store,
        true,
    )?;
    let outcome = match res.outcome {
        IssueSyncOutcome::Synced => "synced",
        IssueSyncOutcome::Skipped => "skipped",
        IssueSyncOutcome::Coalesced => "coalesced",
        IssueSyncOutcome::CredentialExpired => "credential_expired",
        IssueSyncOutcome::CacheFailed => "failed",
    };
    Ok(ProjectIssueSourceSyncOutcome {
        source_id: stored.record.id,
        tracker_kind: stored.record.tracker_kind,
        outcome: outcome.to_string(),
        imported_count: 0,
        updated_count: 0,
        timelines_synced: 0,
        sync_cursor: stored.record.sync_cursor,
        last_synced_at: (res.outcome == IssueSyncOutcome::Synced)
            .then_some(now_ms)
            .or(stored.record.last_synced_at),
        last_sync_error: stored.record.last_sync_error,
    })
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn pat_missing() -> CommandError {
    CommandError::new(
        CommandErrorCode::ForgeUnavailable,
        "Multica Personal Access Token is not configured.",
    )
    .with_reason("multicaPatMissing")
}

fn map_remote_err(err: ForgeIssueError) -> CommandError {
    match err {
        ForgeIssueError::Unauthenticated => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica authentication failed or token expired.",
        )
        .with_reason("credentialExpired"),
        ForgeIssueError::Forbidden => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica access is forbidden.",
        )
        .with_reason("writeForbidden"),
        ForgeIssueError::Offline => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica server could not be reached.",
        )
        .with_reason("forgeOffline"),
        ForgeIssueError::RateLimited => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica rate limit reached. Try again later.",
        )
        .with_reason("rateLimited"),
        _ => CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica connection check failed.",
        )
        .with_reason("issueLinkRemoteUnavailable"),
    }
}
