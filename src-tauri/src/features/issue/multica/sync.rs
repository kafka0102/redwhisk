use chrono::TimeZone;
use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::project_issue_source_multi_repository::{
    ProjectIssueSourceMultiRepository, StoredProjectIssueSource, SyncStateUpdate,
};
use crate::features::issue::github_issue_mirror::{
    ForgeIssueError, RemoteIssue, RemoteIssueState, TrackerPort,
};
use crate::features::issue::outbox_ops::link_issue_ref;
use crate::features::issue::outbox_tracker::resolve_tracker_port_for_link_with_secrets;
use crate::features::issue::remote_timeline_sync::{
    sync_remote_issue_timeline_ref_with_port, TimelineSyncStats,
};
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue_mirror::{IssueSyncOutcome, IssueSyncResult};
use crate::types::project_issue_source::{IssueSyncScope, ProjectIssueSourceSyncOutcome};

use super::client::MulticaTrackerClient;
use super::sync_upsert::{persistence, upsert_multica_issue};

const MAX_SYNC_PAGES: usize = 20;

pub(crate) fn has_enabled_multica_sources(
    connection: &Connection,
    project_id: i64,
) -> Result<bool, CommandError> {
    ProjectIssueSourceMultiRepository::new(connection)
        .list_for_project(project_id)
        .map_err(persistence)
        .map(|items| {
            items
                .into_iter()
                .any(|s| s.record.tracker_kind == "multica" && s.record.enabled)
        })
}

pub(crate) fn sync_multica_only_project(
    connection: &Connection,
    project_id: i64,
    secret_store: &dyn SecretStore,
    now_ms: i64,
) -> Result<IssueSyncResult, CommandError> {
    let outcomes = sync_multica_sources_for_project(connection, project_id, secret_store, now_ms)?;
    let all_synced = !outcomes.is_empty() && outcomes.iter().all(|o| o.outcome == "synced");
    let any_expired = outcomes.iter().any(|o| o.outcome == "credential_expired");
    let outcome = if all_synced {
        IssueSyncOutcome::Synced
    } else if any_expired {
        IssueSyncOutcome::CredentialExpired
    } else {
        IssueSyncOutcome::CacheFailed
    };
    Ok(IssueSyncResult { outcome })
}

pub(crate) fn sync_multica_sources_for_project(
    connection: &Connection,
    project_id: i64,
    secret_store: &dyn SecretStore,
    now_ms: i64,
) -> Result<Vec<ProjectIssueSourceSyncOutcome>, CommandError> {
    let sources = ProjectIssueSourceMultiRepository::new(connection)
        .list_for_project(project_id)
        .map_err(persistence)?;
    let mut outcomes = Vec::new();
    for source in sources {
        if source.record.tracker_kind != "multica" || !source.record.enabled {
            continue;
        }
        match sync_multica_source(connection, &source, secret_store, now_ms) {
            Ok(outcome) => outcomes.push(outcome),
            Err(err) => outcomes.push(ProjectIssueSourceSyncOutcome {
                source_id: source.record.id,
                tracker_kind: "multica".to_string(),
                outcome: if err.reason.as_deref() == Some("credentialExpired") {
                    "credential_expired".to_string()
                } else {
                    "failed".to_string()
                },
                imported_count: 0,
                updated_count: 0,
                timelines_synced: 0,
                sync_cursor: source.record.sync_cursor.clone(),
                last_synced_at: source.record.last_synced_at,
                last_sync_error: err
                    .reason
                    .clone()
                    .or_else(|| Some("syncFailed".to_string())),
            }),
        }
    }
    Ok(outcomes)
}

pub(crate) fn sync_multica_source(
    connection: &Connection,
    source: &StoredProjectIssueSource,
    secret_store: &dyn SecretStore,
    now_ms: i64,
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    let repo = ProjectIssueSourceMultiRepository::new(connection);
    let pat = (!source.credential_ref.trim().is_empty())
        .then(|| {
            secret_store
                .get_secret(&source.credential_ref)
                .ok()
                .flatten()
        })
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let Some(pat) = pat else {
        repo.update_sync_state(
            source.record.id,
            SyncStateUpdate::Failure {
                error: "multicaPatMissing",
                auth_status: Some("unconfigured"),
            },
            now_ms,
        )
        .map_err(persistence)?;
        return Err(CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Multica Personal Access Token is not configured.",
        )
        .with_reason("multicaPatMissing"));
    };

    let client = match MulticaTrackerClient::new(
        &source.record.base_url,
        pat,
        nonempty(&source.record.workspace_id),
        nonempty(&source.record.remote_project_id),
    ) {
        Ok(c) => c,
        Err(_) => {
            repo.update_sync_state(
                source.record.id,
                SyncStateUpdate::Failure {
                    error: "multicaBaseUrlInvalid",
                    auth_status: Some("invalid"),
                },
                now_ms,
            )
            .map_err(persistence)?;
            return Err(CommandError::new(
                CommandErrorCode::ProjectValidationFailed,
                "Multica base URL is invalid.",
            )
            .with_reason("multicaBaseUrlInvalid"));
        }
    };

    let caps_json = client
        .capabilities()
        .map(|c| {
            serde_json::json!({
                "canWrite": c.can_write,
                "canEditComment": c.can_edit_comment,
                "canPinComment": c.can_pin_comment,
                "supportsCustomStatus": c.supports_custom_status,
                "supportsParentChild": c.supports_parent_child,
                "maxCommentChars": c.max_comment_chars,
            })
            .to_string()
        })
        .unwrap_or_else(|_| "{}".to_string());

    let mut cursor = source.record.sync_cursor.clone();
    let updated_after = if cursor.is_none() {
        source
            .record
            .last_synced_at
            .filter(|ts| *ts > 0)
            .map(millis_to_utc)
    } else {
        None
    };
    let mut latest_cursor: Option<String> = None;
    let mut imported_count = 0usize;
    let mut updated_count = 0usize;
    let mut timelines_synced = 0usize;
    let label_filter = parse_filter_field(&source.record.sync_filter_json, "label");
    let project_id = source.record.project_id;
    let instance = source.record.tracker_instance.to_ascii_lowercase();
    let links = IssueLinkRepository::new(connection);

    for _ in 0..MAX_SYNC_PAGES {
        let page = match client.list_issues_incremental(
            nonempty(&source.record.remote_project_id).as_deref(),
            cursor.as_deref(),
            updated_after.as_deref(),
            Some(50),
        ) {
            Ok(p) => p,
            Err(err) => {
                return handle_remote_failure(
                    &repo,
                    source,
                    &err,
                    imported_count,
                    updated_count,
                    timelines_synced,
                    now_ms,
                );
            }
        };

        for remote in &page.issues {
            let existing_link = links
                .find_by_external_id(project_id, "multica", &instance, &remote.external_id)
                .map_err(persistence)?;
            let exempt_all_open =
                source.record.sync_scope == IssueSyncScope::AllOpen && existing_link.is_some();
            if !exempt_all_open
                && !matches_scope(source.record.sync_scope, label_filter.as_deref(), remote)
            {
                continue;
            }
            let Some((issue_id, link_id, needs_timeline)) = upsert_multica_issue(
                connection,
                source,
                remote,
                &caps_json,
                now_ms,
                &mut imported_count,
                &mut updated_count,
            )?
            else {
                continue;
            };
            if needs_timeline {
                match sync_remote_issue_timeline_ref_with_port(
                    connection,
                    issue_id,
                    "multica",
                    Some(link_id),
                    &remote.external_id,
                    &client,
                ) {
                    Ok(stats) => {
                        if stats.has_changes() {
                            timelines_synced += 1;
                        }
                    }
                    Err(err) => {
                        return handle_remote_failure(
                            &repo,
                            source,
                            &err,
                            imported_count,
                            updated_count,
                            timelines_synced,
                            now_ms,
                        );
                    }
                }
            }
        }

        if let Some(next) = page
            .next_cursor
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            latest_cursor = Some(next.to_string());
        }
        if !page.has_next
            || page.next_cursor.is_none()
            || page.next_cursor.as_deref() == cursor.as_deref()
        {
            break;
        }
        cursor = page.next_cursor;
    }

    repo.update_sync_state(
        source.record.id,
        SyncStateUpdate::Success {
            next_cursor: latest_cursor.as_deref(),
            synced_at: now_ms,
        },
        now_ms,
    )
    .map_err(persistence)?;

    let final_cursor = latest_cursor.or_else(|| source.record.sync_cursor.clone());
    Ok(ProjectIssueSourceSyncOutcome {
        source_id: source.record.id,
        tracker_kind: "multica".to_string(),
        outcome: "synced".to_string(),
        imported_count,
        updated_count,
        timelines_synced,
        sync_cursor: final_cursor,
        last_synced_at: Some(now_ms),
        last_sync_error: None,
    })
}

fn handle_remote_failure(
    repo: &ProjectIssueSourceMultiRepository<'_>,
    source: &StoredProjectIssueSource,
    err: &ForgeIssueError,
    imported_count: usize,
    updated_count: usize,
    timelines_synced: usize,
    now_ms: i64,
) -> Result<ProjectIssueSourceSyncOutcome, CommandError> {
    let (err_code, auth_status, outcome) = match err {
        ForgeIssueError::Unauthenticated => {
            ("credential_expired", Some("expired"), "credential_expired")
        }
        ForgeIssueError::Forbidden => ("forbidden", Some("invalid"), "failed"),
        ForgeIssueError::Offline => ("offline", Some("unreachable"), "failed"),
        ForgeIssueError::RateLimited => ("rate_limited", None, "failed"),
        _ => ("sync_failed", None, "failed"),
    };
    repo.update_sync_state(
        source.record.id,
        SyncStateUpdate::Failure {
            error: err_code,
            auth_status,
        },
        now_ms,
    )
    .map_err(persistence)?;
    Ok(ProjectIssueSourceSyncOutcome {
        source_id: source.record.id,
        tracker_kind: "multica".to_string(),
        outcome: outcome.to_string(),
        imported_count,
        updated_count,
        timelines_synced,
        sync_cursor: source.record.sync_cursor.clone(),
        last_synced_at: source.record.last_synced_at,
        last_sync_error: Some(err_code.to_string()),
    })
}

pub(crate) fn sync_multica_timeline_by_issue_with_secrets(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    secret_store: &dyn SecretStore,
) -> Result<TimelineSyncStats, ForgeIssueError> {
    let link: Option<IssueLinkRecord> = connection
        .query_row(
            "SELECT id FROM issue_links
             WHERE issue_id = ?1 AND project_id = ?2 AND tracker_kind = 'multica'
               AND sync_status NOT IN ('kept_local', 'unlinked')
             ORDER BY CASE role WHEN 'origin' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, id ASC
             LIMIT 1",
            params![issue_id, project_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|lid| {
            IssueLinkRepository::new(connection)
                .find_by_id(lid)
                .ok()
                .flatten()
        });
    let Some(link) = link else {
        return Ok(TimelineSyncStats::default());
    };
    let Ok(issue_ref) = link_issue_ref(&link) else {
        return Ok(TimelineSyncStats::default());
    };
    let port = resolve_tracker_port_for_link_with_secrets(connection, &link, secret_store)?;
    sync_remote_issue_timeline_ref_with_port(
        connection,
        issue_id,
        "multica",
        Some(link.id),
        &issue_ref,
        &port,
    )
}

fn matches_scope(scope: IssueSyncScope, label_filter: Option<&str>, remote: &RemoteIssue) -> bool {
    match scope {
        IssueSyncScope::AllOpen => remote.state == RemoteIssueState::Open,
        IssueSyncScope::Label => label_filter.is_none_or(|lbl| {
            remote
                .labels
                .iter()
                .any(|item| item.eq_ignore_ascii_case(lbl))
        }),
        IssueSyncScope::AssignedToMe
        | IssueSyncScope::All
        | IssueSyncScope::Project
        | IssueSyncScope::Status => true,
    }
}

fn parse_filter_field(filter_json: &str, key: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(filter_json)
        .ok()
        .and_then(|v| {
            v.get(key)
                .and_then(|s| s.as_str())
                .map(str::trim)
                .map(str::to_string)
        })
        .filter(|s| !s.is_empty())
}

fn nonempty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn millis_to_utc(millis: i64) -> String {
    chrono::Utc
        .timestamp_millis_opt(millis)
        .single()
        .unwrap_or_else(|| chrono::Utc.timestamp_millis_opt(0).unwrap())
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}
