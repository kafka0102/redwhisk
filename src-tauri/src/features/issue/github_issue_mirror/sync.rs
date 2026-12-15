use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_external_ref_repository::{normalize_forge_host, IssueExternalRefRepository};
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_from_str, issue_status_to_str, IssueStatus};
use crate::types::issue_mirror::{IssueSyncOutcome, IssueSyncResult};
use crate::types::project_issue_source::{
    ForgeAuthStatus, ForgeProvider, IssueSourceMode, IssueSyncScope, ProjectIssueSourceSettings,
};

use super::port::{
    ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort, RemoteIssue, RemoteIssueState,
    TrackerPort,
};
use super::sync_decision::{
    decide, json_list, pending_watermark, previously_remote_closed, ref_row,
};
use super::tracker_port::ConnectedProjectForge;

pub(crate) fn sync_connected_issues(
    connection: &Connection,
    project_id: i64,
    repo_dir: std::path::PathBuf,
    now_ms: i64,
) -> Result<IssueSyncResult, CommandError> {
    let settings = ProjectIssueSourceRepository::new(connection)
        .get(project_id)
        .map_err(persistence)?;
    let provider = settings.as_ref().and_then(|s| s.connection.provider);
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
    let forge = ConnectedProjectForge::new(provider, repo_dir, repo_slug, scheme, resolved_host);
    sync_project_issues(connection, project_id, &forge, now_ms)
}

pub fn sync_project_issues(
    connection: &Connection,
    project_id: i64,
    forge: &(impl ForgeIssuePort + TrackerPort),
    now_ms: i64,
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
    let query = ForgeIssueListQuery {
        assignee: if settings.issue_sync_scope == IssueSyncScope::AssignedToMe {
            Some("@me".to_string())
        } else {
            None
        },
        states: if settings.issue_sync_scope == IssueSyncScope::All {
            vec![RemoteIssueState::Open, RemoteIssueState::Closed]
        } else {
            vec![RemoteIssueState::Open]
        },
        label,
        limit: if last_synced_at.is_some() { 200 } else { 500 },
        updated_after: last_synced_at,
    };
    let listed = match forge.list_issues(&query) {
        Ok(issues) => issues,
        Err(error) => return fail_sync(&refs, project_id, &error),
    };
    let mut timeline_targets: Vec<(i64, i64, i64)> = Vec::new();
    for remote in listed {
        if remote.is_pull_request {
            continue;
        }
        if let Some(issue_id) = apply_remote(
            connection, project_id, provider, &host, &repo, &remote, now_ms,
        )? {
            timeline_targets.push((issue_id, remote.number, remote.updated_at));
        }
    }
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

fn apply_remote(
    connection: &Connection,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    remote: &RemoteIssue,
    now_ms: i64,
) -> Result<Option<i64>, CommandError> {
    let refs = IssueExternalRefRepository::new(connection);
    let existing = refs
        .find_by_external_id(provider, host, &remote.external_id)
        .map_err(persistence)?
        .or(refs
            .find_by_external_number(project_id, provider, host, repo, remote.number)
            .map_err(persistence)?);
    if let Some(issue_id) = existing {
        if super::super::unavailable_recovery::sync_skips_issue(connection, issue_id)
            .map_err(persistence)?
        {
            return Ok(None);
        }
    }
    if remote.title.trim().is_empty() {
        if let Some(issue_id) = existing {
            refs.mark_ref_error(issue_id).map_err(persistence)?;
        }
        return Ok(None);
    }
    if let Some(issue_id) = existing {
        let prev_updated_at: Option<i64> = connection
            .query_row(
                "SELECT remote_updated_at FROM issue_external_refs WHERE issue_id = ?1",
                params![issue_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(persistence)?;
        let needs_timeline = prev_updated_at != Some(remote.updated_at);
        let staged_updated_at = if needs_timeline {
            pending_watermark(prev_updated_at, remote.updated_at)
        } else {
            remote.updated_at
        };
        let applied = update_existing(
            connection,
            project_id,
            provider,
            host,
            repo,
            issue_id,
            remote,
            staged_updated_at,
            now_ms,
        )?;
        Ok((applied && needs_timeline).then_some(issue_id))
    } else {
        let issue_id = insert_new(connection, project_id, provider, host, repo, remote, now_ms)?;
        Ok(Some(issue_id))
    }
}

fn insert_new(
    connection: &Connection,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    remote: &RemoteIssue,
    now_ms: i64,
) -> Result<i64, CommandError> {
    let decision = decide(
        IssueStatus::Backlog,
        remote.state == RemoteIssueState::Open,
        false,
        false,
    );
    let imported_at = if remote.updated_at > 0 {
        remote.updated_at
    } else {
        now_ms
    };
    let staged_updated_at = pending_watermark(None, remote.updated_at);
    let tx = connection.unchecked_transaction().map_err(persistence)?;
    let issue_id = IssueStageRepository::insert_remote_mirror_in_transaction(
        &tx,
        project_id,
        remote.title.trim(),
        &remote.body,
        decision.next,
        imported_at,
    )
    .map_err(persistence)?;
    let refs = IssueExternalRefRepository::new(connection);
    let labels_json = json_list(&remote.labels);
    let (scheme, resolved_host) =
        crate::features::issue::remote_avatar_url::scheme_and_host(&remote.url, host);
    let assignees_json = super::assignee::assignees_json(remote, &scheme, &resolved_host);
    refs.insert_ref(&ref_row(
        issue_id,
        project_id,
        provider,
        host,
        repo,
        remote,
        staged_updated_at,
        now_ms,
        "synced",
        &decision,
        &assignees_json,
        &labels_json,
    ))
    .map_err(persistence)?;
    tx.commit().map_err(persistence)?;
    Ok(issue_id)
}

#[allow(clippy::too_many_arguments)]
fn update_existing(
    connection: &Connection,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    issue_id: i64,
    remote: &RemoteIssue,
    staged_updated_at: i64,
    now_ms: i64,
) -> Result<bool, CommandError> {
    let refs = IssueExternalRefRepository::new(connection);
    let Some(identity) = refs.issue_identity(issue_id).map_err(persistence)? else {
        return Ok(false);
    };
    if identity.deleted {
        return Ok(false);
    }
    let local = issue_status_from_str(&identity.status).map_err(persistence)?;
    let has_session = refs
        .linked_session_count(project_id, issue_id)
        .map_err(persistence)?
        > 0;
    let previously_closed = previously_remote_closed(connection, issue_id).map_err(persistence)?;
    let decision = decide(
        local,
        remote.state == RemoteIssueState::Open,
        has_session,
        previously_closed,
    );
    let tx = connection.unchecked_transaction().map_err(persistence)?;
    refs.update_visible_text(issue_id, remote.title.trim(), &remote.body)
        .map_err(persistence)?;
    if decision.next != local {
        IssueRepository::update_status_in_transaction(&tx, project_id, issue_id, decision.next)
            .map_err(persistence)?;
    }
    if decision.write_action {
        refs.insert_remote_status_action(
            issue_id,
            issue_status_to_str(&local),
            issue_status_to_str(&decision.next),
            now_ms,
        )
        .map_err(persistence)?;
    }
    let labels_json = json_list(&remote.labels);
    let (scheme, resolved_host) =
        crate::features::issue::remote_avatar_url::scheme_and_host(&remote.url, host);
    let assignees_json = super::assignee::assignees_json(remote, &scheme, &resolved_host);
    refs.update_ref(&ref_row(
        issue_id,
        project_id,
        provider,
        host,
        repo,
        remote,
        staged_updated_at,
        now_ms,
        "synced",
        &decision,
        &assignees_json,
        &labels_json,
    ))
    .map_err(persistence)?;
    tx.commit().map_err(persistence)?;
    Ok(true)
}

fn project_not_found(project_id: i64) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
        .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
}

fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to sync GitHub issues.",
    )
    .with_reason("syncFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
