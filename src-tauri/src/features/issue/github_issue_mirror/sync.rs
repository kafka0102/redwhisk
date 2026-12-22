use std::collections::HashSet;

use rusqlite::Connection;

use crate::db::issue_external_ref_repository::{normalize_forge_host, IssueExternalRefRepository};
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_mirror::{IssueSyncOutcome, IssueSyncResult};
use crate::types::project_issue_source::{
    ForgeAuthStatus, ForgeProvider, IssueSourceMode, IssueSyncScope, ProjectIssueSourceSettings,
};

use super::port::{
    ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort, RemoteIssueState, TrackerPort,
};
use super::sync_reconcile::{
    find_existing_issue_id, heal_closed_ref_active_issues, reconcile_missing_open_issues,
};
use super::sync_upsert::{apply_remote, persistence};
use super::tracker_port::ConnectedProjectForge;

#[cfg(test)]
pub(crate) fn sync_connected_issues(
    connection: &Connection,
    project_id: i64,
    repo_dir: std::path::PathBuf,
    now_ms: i64,
) -> Result<IssueSyncResult, CommandError> {
    sync_connected_issues_with_secrets(
        connection,
        project_id,
        repo_dir,
        now_ms,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

#[cfg(test)]
pub(crate) fn sync_connected_issues_with_secrets(
    connection: &Connection,
    project_id: i64,
    repo_dir: std::path::PathBuf,
    now_ms: i64,
    secret_store: &dyn SecretStore,
) -> Result<IssueSyncResult, CommandError> {
    sync_connected_issues_with_options(
        connection,
        project_id,
        repo_dir,
        now_ms,
        secret_store,
        false,
    )
}

pub(crate) fn sync_connected_issues_with_options(
    connection: &Connection,
    project_id: i64,
    repo_dir: std::path::PathBuf,
    now_ms: i64,
    secret_store: &dyn SecretStore,
    full_sync: bool,
) -> Result<IssueSyncResult, CommandError> {
    let mut settings = ProjectIssueSourceRepository::new(connection)
        .get(project_id)
        .map_err(persistence)?;
    if settings.as_ref().is_some_and(|s| {
        s.issue_source_mode != IssueSourceMode::Local
            && !ProjectIssueSourceRepository::has_complete_connection_identity(&s.connection)
    }) && crate::features::project::backfill_forge_connection_from_repo(
        connection, project_id, &repo_dir, now_ms,
    )
    .map_err(persistence)?
    {
        settings = ProjectIssueSourceRepository::new(connection)
            .get(project_id)
            .map_err(persistence)?;
    }
    let has_enabled_multica =
        crate::features::issue::multica::sync::has_enabled_multica_sources(connection, project_id)?;
    let provider = settings.as_ref().and_then(|s| s.connection.provider);
    if settings
        .as_ref()
        .is_some_and(|s| s.issue_source_mode == IssueSourceMode::Local)
    {
        if !has_enabled_multica {
            return Ok(IssueSyncResult {
                outcome: IssueSyncOutcome::Skipped,
            });
        }
        return crate::features::issue::multica::sync::sync_multica_only_project(
            connection,
            project_id,
            secret_store,
            now_ms,
        );
    }
    let forge_res = if provider.is_some() || !has_enabled_multica {
        let default_host = match provider {
            Some(ForgeProvider::Gitlab) => "gitlab.com",
            _ => "github.com",
        };
        let host_url = settings
            .as_ref()
            .and_then(|s| s.connection.host_url.as_deref())
            .unwrap_or("");
        let normalized = normalize_forge_host(host_url);
        let fallback_host = if normalized.is_empty() {
            default_host
        } else {
            normalized.as_str()
        };
        let (scheme, resolved_host) =
            crate::features::issue::remote_avatar_url::scheme_and_host(host_url, fallback_host);
        let repo_slug = settings
            .as_ref()
            .and_then(|s| s.connection.repo_path.as_deref())
            .map(str::trim)
            .filter(|repo| !repo.is_empty())
            .map(str::to_string);
        let forge =
            ConnectedProjectForge::new(provider, repo_dir, repo_slug, scheme, resolved_host);
        Some(sync_project_issues_with_options(
            connection, project_id, &forge, now_ms, full_sync,
        ))
    } else {
        None
    };
    if !has_enabled_multica {
        return forge_res.unwrap_or(Ok(IssueSyncResult {
            outcome: IssueSyncOutcome::Skipped,
        }));
    }
    let Some(forge_result) = forge_res else {
        return crate::features::issue::multica::sync::sync_multica_only_project(
            connection,
            project_id,
            secret_store,
            now_ms,
        );
    };
    let multica_result = crate::features::issue::multica::sync::sync_multica_only_project(
        connection,
        project_id,
        secret_store,
        now_ms,
    );
    match (forge_result, multica_result) {
        (Ok(forge_ok), Ok(multica_ok)) => Ok(IssueSyncResult {
            outcome: merge_sync_outcomes(forge_ok.outcome, multica_ok.outcome),
        }),
        (Err(forge_err), _) => Err(forge_err),
        (Ok(_), Err(multica_err)) => Err(multica_err),
    }
}

fn merge_sync_outcomes(forge: IssueSyncOutcome, multica: IssueSyncOutcome) -> IssueSyncOutcome {
    match (forge, multica) {
        (IssueSyncOutcome::CredentialExpired, _) | (_, IssueSyncOutcome::CredentialExpired) => {
            IssueSyncOutcome::CredentialExpired
        }
        (IssueSyncOutcome::CacheFailed, _) | (_, IssueSyncOutcome::CacheFailed) => {
            IssueSyncOutcome::CacheFailed
        }
        (IssueSyncOutcome::Synced, _) | (_, IssueSyncOutcome::Synced) => IssueSyncOutcome::Synced,
        (IssueSyncOutcome::Coalesced, _) | (_, IssueSyncOutcome::Coalesced) => {
            IssueSyncOutcome::Coalesced
        }
        (IssueSyncOutcome::Skipped, IssueSyncOutcome::Skipped) => IssueSyncOutcome::Skipped,
    }
}

#[cfg(test)]
pub fn sync_project_issues(
    connection: &Connection,
    project_id: i64,
    forge: &(impl ForgeIssuePort + TrackerPort),
    now_ms: i64,
) -> Result<IssueSyncResult, CommandError> {
    sync_project_issues_with_options(connection, project_id, forge, now_ms, false)
}

pub fn sync_project_issues_with_options(
    connection: &Connection,
    project_id: i64,
    forge: &(impl ForgeIssuePort + TrackerPort),
    now_ms: i64,
    full_sync: bool,
) -> Result<IssueSyncResult, CommandError> {
    let settings = ProjectIssueSourceRepository::new(connection)
        .get(project_id)
        .map_err(persistence)?
        .ok_or_else(|| project_not_found(project_id))?;
    if settings.issue_source_mode == IssueSourceMode::Local {
        return Ok(IssueSyncResult {
            outcome: IssueSyncOutcome::Skipped,
        });
    }
    let _guard = match crate::features::try_acquire_project_sync(connection, project_id) {
        Some(guard) => guard,
        None => {
            return Ok(IssueSyncResult {
                outcome: IssueSyncOutcome::Coalesced,
            });
        }
    };
    let label = label_filter(&settings)?;
    let refs = IssueExternalRefRepository::new(connection);
    match settings.connection.auth_status {
        // Cached auth and CLI observations are not a permanent verdict. A later
        // login, PATH fix, or a probe that timed out is observed by the live list call.
        ForgeAuthStatus::Expired
        | ForgeAuthStatus::Unauthenticated
        | ForgeAuthStatus::CliMissing
        | ForgeAuthStatus::Ready
        | ForgeAuthStatus::Unknown => {}
        ForgeAuthStatus::NotForge => {
            refs.mark_sync_error(project_id, "cache_failed")
                .map_err(persistence)?;
            return Ok(IssueSyncResult {
                outcome: IssueSyncOutcome::CacheFailed,
            });
        }
    }
    let provider = match settings.connection.provider {
        Some(ForgeProvider::Github) => "github",
        Some(ForgeProvider::Gitlab) => "gitlab",
        _ => {
            refs.mark_sync_error(project_id, "cache_failed")
                .map_err(persistence)?;
            return Ok(IssueSyncResult {
                outcome: IssueSyncOutcome::CacheFailed,
            });
        }
    };
    let Some(host) = settings
        .connection
        .host_url
        .as_deref()
        .map(normalize_forge_host)
        .filter(|host| !host.is_empty())
    else {
        refs.mark_sync_error(project_id, "cache_failed")
            .map_err(persistence)?;
        return Ok(IssueSyncResult {
            outcome: IssueSyncOutcome::CacheFailed,
        });
    };
    let Some(repo) = settings
        .connection
        .repo_path
        .as_deref()
        .map(str::trim)
        .filter(|repo| !repo.is_empty())
        .map(str::to_string)
    else {
        refs.mark_sync_error(project_id, "cache_failed")
            .map_err(persistence)?;
        return Ok(IssueSyncResult {
            outcome: IssueSyncOutcome::CacheFailed,
        });
    };

    let (last_synced_at, _) = refs.sync_clock(project_id).map_err(persistence)?;
    let updated_after = if full_sync { None } else { last_synced_at };
    let is_all_scope = settings.issue_sync_scope == IssueSyncScope::All;
    let include_closed = is_all_scope || updated_after.is_some();
    let query = ForgeIssueListQuery {
        assignee: if settings.issue_sync_scope == IssueSyncScope::AssignedToMe {
            Some("@me".to_string())
        } else {
            None
        },
        states: if include_closed {
            vec![RemoteIssueState::Open, RemoteIssueState::Closed]
        } else {
            vec![RemoteIssueState::Open]
        },
        label,
        limit: if updated_after.is_some() { 200 } else { 500 },
        updated_after,
    };
    let listed = match forge.list_issues(&query) {
        Ok(issues) => issues,
        Err(error) => return fail_sync(&refs, project_id, &error),
    };
    let reconcile_missing = !is_all_scope && updated_after.is_none();
    let mut seen_numbers = HashSet::new();
    let mut timeline_targets: Vec<(i64, i64, i64)> = Vec::new();
    for remote in listed {
        if remote.is_pull_request {
            continue;
        }
        if !is_all_scope
            && remote.state == RemoteIssueState::Closed
            && find_existing_issue_id(&refs, project_id, provider, &host, &repo, &remote)?.is_none()
        {
            continue;
        }
        if reconcile_missing {
            seen_numbers.insert(remote.number);
        }
        if let Some(issue_id) = apply_remote(
            connection, project_id, provider, &host, &repo, &remote, now_ms,
        )? {
            timeline_targets.push((issue_id, remote.number, remote.updated_at));
        }
    }
    if reconcile_missing {
        if let Some(error) = reconcile_missing_open_issues(
            connection,
            &refs,
            project_id,
            provider,
            &host,
            &repo,
            &seen_numbers,
            forge,
            now_ms,
            &mut timeline_targets,
        )? {
            return fail_sync(&refs, project_id, &error);
        }
    }
    heal_closed_ref_active_issues(connection, &refs, project_id, now_ms)?;
    if let Err(error) = crate::features::issue::remote_timeline_sync::sync_project_issue_timelines(
        connection,
        provider,
        &timeline_targets,
        forge,
    ) {
        return fail_sync(&refs, project_id, &error);
    }
    refs.mark_sync_success(project_id, now_ms)
        .map_err(persistence)?;
    Ok(IssueSyncResult {
        outcome: IssueSyncOutcome::Synced,
    })
}

fn fail_sync(
    refs: &IssueExternalRefRepository<'_>,
    project_id: i64,
    error: &ForgeIssueError,
) -> Result<IssueSyncResult, CommandError> {
    let outcome = match error {
        ForgeIssueError::Unauthenticated => IssueSyncOutcome::CredentialExpired,
        _ => IssueSyncOutcome::CacheFailed,
    };
    refs.mark_sync_error(project_id, list_sync_error(error))
        .map_err(persistence)?;
    Ok(IssueSyncResult { outcome })
}

fn list_sync_error(error: &ForgeIssueError) -> &'static str {
    match error {
        ForgeIssueError::CliMissing => "cli_missing",
        ForgeIssueError::Offline => "offline",
        ForgeIssueError::RateLimited => "rate_limited",
        ForgeIssueError::Unauthenticated => "credential_expired",
        ForgeIssueError::CommandFailed
        | ForgeIssueError::Unparseable
        | ForgeIssueError::Forbidden
        | ForgeIssueError::NotFound
        | ForgeIssueError::Gone => "cache_failed",
    }
}

fn label_filter(settings: &ProjectIssueSourceSettings) -> Result<Option<String>, CommandError> {
    if settings.issue_sync_scope != IssueSyncScope::Label {
        return Ok(None);
    }
    let label = settings
        .issue_sync_label
        .as_deref()
        .map(str::trim)
        .unwrap_or("");
    if label.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Issue sync label is required.",
        )
        .with_reason("issueSyncLabelRequired"));
    }
    Ok(Some(label.to_string()))
}

fn project_not_found(project_id: i64) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
        .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
}
