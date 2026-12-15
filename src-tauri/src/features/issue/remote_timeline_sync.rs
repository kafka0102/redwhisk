use std::path::Path;

use chrono::TimeZone;
use rusqlite::{params, Connection, OptionalExtension};

use super::github_issue_mirror::{
    ForgeIssueError, GithubTrackerClient, GitlabTrackerClient, RemoteTimelineComment,
    RemoteTimelineEvent, TrackerPort,
};
use super::remote_avatar_url::scheme_and_host;
use super::remote_timeline::{
    upsert_remote_comments_on_connection, upsert_remote_events_on_connection, RemoteCommentWrite,
    RemoteEventWrite,
};
use crate::secret_store::SecretStore;

#[path = "remote_timeline_markers.rs"]
mod markers;

use markers::{claim_redwhisk_comment_post, parse_redwhisk_comment_marker};
#[cfg(test)]
pub(crate) use markers::{extract_attr, RedwhiskCommentMarker};

const MAX_TIMELINE_PAGES: u32 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct TimelineSyncStats {
    pub comments_changed: usize,
    pub events_changed: usize,
    pub claimed_posts: usize,
}

impl TimelineSyncStats {
    pub(crate) fn has_changes(&self) -> bool {
        self.comments_changed > 0 || self.events_changed > 0 || self.claimed_posts > 0
    }
}

#[cfg(test)]
pub(crate) fn sync_remote_issue_timeline(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    repo_dir: &Path,
    number: i64,
) -> Result<TimelineSyncStats, ForgeIssueError> {
    sync_remote_issue_timeline_with_secrets(
        connection,
        project_id,
        issue_id,
        provider,
        repo_dir,
        number,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

pub(crate) fn sync_remote_issue_timeline_with_secrets(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    repo_dir: &Path,
    number: i64,
    secret_store: &dyn SecretStore,
) -> Result<TimelineSyncStats, ForgeIssueError> {
    if provider == "multica" {
        return super::multica::sync::sync_multica_timeline_by_issue_with_secrets(
            connection,
            project_id,
            issue_id,
            secret_store,
        );
    }
    if number <= 0 {
        return Ok(TimelineSyncStats::default());
    }
    let Some((link_id, ref_host, repo, external_url)) =
        lookup_timeline_target(connection, project_id, issue_id, provider)
    else {
        return Ok(TimelineSyncStats::default());
    };
    if !is_valid_repo_identifier(&repo) {
        return Ok(TimelineSyncStats::default());
    }
    let (scheme, resolved_host) = scheme_and_host(&external_url, &ref_host);
    match provider {
        "github" => {
            let client =
                GithubTrackerClient::with_context(repo_dir, Some(&repo), &scheme, &resolved_host);
            sync_remote_issue_timeline_with_port(
                connection, issue_id, provider, link_id, number, &client,
            )
        }
        "gitlab" => {
            let client = GitlabTrackerClient::with_origin(repo_dir, &scheme, &resolved_host);
            sync_remote_issue_timeline_with_port(
                connection, issue_id, provider, link_id, number, &client,
            )
        }
        _ => Ok(TimelineSyncStats::default()),
    }
}

pub(crate) fn sync_project_issue_timelines(
    connection: &Connection,
    provider: &str,
    targets: &[(i64, i64, i64)],
    port: &impl TrackerPort,
) -> Result<(), ForgeIssueError> {
    let refs =
        crate::db::issue_external_ref_repository::IssueExternalRefRepository::new(connection);
    for &(issue_id, number, remote_updated_at) in targets {
        sync_remote_issue_timeline_with_port(connection, issue_id, provider, None, number, port)?;
        refs.advance_remote_updated_at(issue_id, remote_updated_at)
            .map_err(|_| ForgeIssueError::CommandFailed)?;
    }
    Ok(())
}

pub(crate) fn sync_remote_issue_timeline_with_port(
    connection: &Connection,
    issue_id: i64,
    provider: &str,
    link_id: Option<i64>,
    number: i64,
    port: &impl TrackerPort,
) -> Result<TimelineSyncStats, ForgeIssueError> {
    if number <= 0 {
        return Ok(TimelineSyncStats::default());
    }
    sync_remote_issue_timeline_ref_with_port(
        connection,
        issue_id,
        provider,
        link_id,
        &number.to_string(),
        port,
    )
}

pub(crate) fn sync_remote_issue_timeline_ref_with_port(
    connection: &Connection,
    issue_id: i64,
    provider: &str,
    link_id: Option<i64>,
    issue_ref: &str,
    port: &impl TrackerPort,
) -> Result<TimelineSyncStats, ForgeIssueError> {
    if issue_ref.trim().is_empty() {
        return Ok(TimelineSyncStats::default());
    }
    let active_link_id = link_id.or_else(|| find_active_link_id(connection, issue_id, provider));
    let since = latest_comment_updated_at(connection, issue_id, provider)
        .filter(|ts| *ts > 0)
        .map(millis_to_utc_timestamp);

    let mut stats = TimelineSyncStats::default();
    let mut comments_err: Option<ForgeIssueError> = None;

    for page in 1..=MAX_TIMELINE_PAGES {
        match port.list_comments(issue_ref, since.as_deref(), page) {
            Ok(comment_page) => {
                persist_comment_page(
                    connection,
                    issue_id,
                    provider,
                    active_link_id,
                    &comment_page.items,
                    &comment_page.inline_events,
                    &mut stats,
                )?;
                if !comment_page.has_next {
                    break;
                }
            }
            Err(error) => {
                comments_err = Some(error);
                break;
            }
        }
    }

    let mut events_err: Option<ForgeIssueError> = None;
    if port.has_separate_events_endpoint() {
        for page in 1..=MAX_TIMELINE_PAGES {
            match port.list_events(issue_ref, page) {
                Ok(event_page) => {
                    stats.events_changed +=
                        persist_events(connection, issue_id, provider, &event_page.items)?;
                    if !event_page.has_next {
                        break;
                    }
                }
                Err(error) => {
                    events_err = Some(error);
                    break;
                }
            }
        }
    }

    if let Some(error) = comments_err.or(events_err) {
        return Err(error);
    }
    Ok(stats)
}

fn persist_comment_page(
    connection: &Connection,
    issue_id: i64,
    provider: &str,
    active_link_id: Option<i64>,
    comments: &[RemoteTimelineComment],
    inline_events: &[RemoteTimelineEvent],
    stats: &mut TimelineSyncStats,
) -> Result<(), ForgeIssueError> {
    let mut human_comments = Vec::new();
    for comment in comments {
        if let Some(marker) = parse_redwhisk_comment_marker(&comment.body) {
            if let Some(link_id) = active_link_id {
                if claim_redwhisk_comment_post(connection, issue_id, link_id, comment, &marker) {
                    stats.claimed_posts += 1;
                }
            }
            continue;
        }
        human_comments.push(RemoteCommentWrite {
            provider: provider.to_string(),
            remote_comment_id: comment.remote_comment_id.clone(),
            author_login: comment.author_login.clone(),
            author_avatar_url: comment.author_avatar_url.clone(),
            body: comment.body.clone(),
            remote_created_at: comment.remote_created_at,
            remote_updated_at: comment.remote_updated_at,
        });
    }
    if !human_comments.is_empty() {
        stats.comments_changed +=
            upsert_remote_comments_on_connection(connection, issue_id, &human_comments)
                .map_err(|_| ForgeIssueError::CommandFailed)?;
    }
    stats.events_changed += persist_events(connection, issue_id, provider, inline_events)?;
    Ok(())
}

fn persist_events(
    connection: &Connection,
    issue_id: i64,
    provider: &str,
    events: &[RemoteTimelineEvent],
) -> Result<usize, ForgeIssueError> {
    if events.is_empty() {
        return Ok(0);
    }
    let writes: Vec<RemoteEventWrite> = events
        .iter()
        .map(|ev| RemoteEventWrite {
            provider: provider.to_string(),
            remote_event_id: ev.remote_event_id.clone(),
            event_type: ev.event_type.clone(),
            actor_login: ev.actor_login.clone(),
            actor_avatar_url: ev.actor_avatar_url.clone(),
            payload_json: Some(ev.payload_json.clone()),
            remote_created_at: ev.remote_created_at,
        })
        .collect();
    upsert_remote_events_on_connection(connection, issue_id, &writes)
        .map_err(|_| ForgeIssueError::CommandFailed)
}

fn lookup_timeline_target(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
) -> Option<(Option<i64>, String, String, String)> {
    let from_links = connection
        .query_row(
            "SELECT id, tracker_instance, scope, external_url
             FROM issue_links
             WHERE issue_id = ?1 AND project_id = ?2 AND tracker_kind = ?3
               AND sync_status NOT IN ('kept_local', 'unlinked')
             ORDER BY CASE role WHEN 'origin' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, id ASC
             LIMIT 1",
            params![issue_id, project_id, provider],
            |row| {
                Ok((
                    Some(row.get::<_, i64>(0)?),
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten();
    if from_links.is_some() {
        return from_links;
    }
    connection
        .query_row(
            "SELECT host, repo, external_url
             FROM issue_external_refs
             WHERE issue_id = ?1 AND project_id = ?2 AND provider = ?3",
            params![issue_id, project_id, provider],
            |row| {
                Ok((
                    None,
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten()
}

fn find_active_link_id(connection: &Connection, issue_id: i64, provider: &str) -> Option<i64> {
    connection
        .query_row(
            "SELECT id FROM issue_links
             WHERE issue_id = ?1 AND tracker_kind = ?2
               AND sync_status NOT IN ('kept_local', 'unlinked')
             ORDER BY CASE role WHEN 'origin' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, id ASC
             LIMIT 1",
            params![issue_id, provider],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
}

fn latest_comment_updated_at(
    connection: &Connection,
    issue_id: i64,
    provider: &str,
) -> Option<i64> {
    connection
        .query_row(
            "SELECT MAX(remote_updated_at) FROM issue_remote_comments
             WHERE issue_id = ?1 AND provider = ?2",
            params![issue_id, provider],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()
        .ok()
        .flatten()
        .flatten()
}

fn millis_to_utc_timestamp(millis: i64) -> String {
    chrono::Utc
        .timestamp_millis_opt(millis)
        .single()
        .unwrap_or_else(|| chrono::Utc.timestamp_millis_opt(0).unwrap())
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

fn is_valid_repo_identifier(repo: &str) -> bool {
    !repo.is_empty()
        && !repo.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        && !repo.contains('?')
        && !repo.contains('#')
}

#[cfg(test)]
#[path = "remote_timeline_sync_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "remote_timeline_marker_tests.rs"]
mod marker_tests;
