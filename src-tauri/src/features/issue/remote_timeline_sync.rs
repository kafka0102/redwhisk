use std::path::Path;

use chrono::TimeZone;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::github_issue_mirror::{
    ForgeIssueError, GithubTrackerClient, GitlabTrackerClient, RemoteTimelineComment,
    RemoteTimelineEvent, TrackerPort,
};
use super::remote_avatar_url::scheme_and_host;
use super::remote_timeline::{
    upsert_remote_comments_on_connection, upsert_remote_events_on_connection, RemoteCommentWrite,
    RemoteEventWrite,
};
use crate::db::issue_outbox_repository::IssueOutboxRepository;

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RedwhiskCommentMarker {
    Progress {
        run_id: Option<i64>,
    },
    Delivery {
        session_id: Option<i64>,
        turn_id: Option<String>,
    },
    ClientToken,
}

pub(crate) fn parse_redwhisk_comment_marker(body: &str) -> Option<RedwhiskCommentMarker> {
    let mut rest = body;
    while let Some(start) = rest.find("<!--") {
        let after_open = &rest[start + 4..];
        let Some(end) = after_open.find("-->") else {
            break;
        };
        let inner = after_open[..end].trim();
        if let Some(attrs) = strip_marker_prefix(inner, "redwhisk:progress", false) {
            let run_id = extract_attr(attrs, "run").and_then(|v| v.parse::<i64>().ok());
            return Some(RedwhiskCommentMarker::Progress { run_id });
        }
        if let Some(attrs) = strip_marker_prefix(inner, "redwhisk:delivery", false) {
            let session_id = extract_attr(attrs, "session").and_then(|v| v.parse::<i64>().ok());
            let turn_id = extract_attr(attrs, "turn").map(str::to_string);
            return Some(RedwhiskCommentMarker::Delivery {
                session_id,
                turn_id,
            });
        }
        if strip_marker_prefix(inner, "redwhisk:client_token", true).is_some() {
            return Some(RedwhiskCommentMarker::ClientToken);
        }
        rest = &after_open[end + 3..];
    }
    None
}

fn strip_marker_prefix<'a>(inner: &'a str, prefix: &str, allow_equals: bool) -> Option<&'a str> {
    let rest = inner.strip_prefix(prefix)?;
    let boundary_ok = rest.is_empty()
        || (allow_equals && rest.starts_with('='))
        || rest.chars().next().is_some_and(char::is_whitespace);
    boundary_ok.then_some(rest)
}

fn extract_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    attrs.split_whitespace().find_map(|token| {
        let (k, v) = token.split_once('=')?;
        (k == key && !v.is_empty()).then_some(v)
    })
}

pub(crate) fn sync_remote_issue_timeline(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    repo_dir: &Path,
    number: i64,
) -> Result<TimelineSyncStats, ForgeIssueError> {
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
    let active_link_id = link_id.or_else(|| find_active_link_id(connection, issue_id, provider));
    let since = latest_comment_updated_at(connection, issue_id, provider)
        .filter(|ts| *ts > 0)
        .map(millis_to_utc_timestamp);

    let mut stats = TimelineSyncStats::default();
    let mut comments_err: Option<ForgeIssueError> = None;

    let issue_ref = number.to_string();
    for page in 1..=MAX_TIMELINE_PAGES {
        match port.list_comments(&issue_ref, since.as_deref(), page) {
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
            match port.list_events(&issue_ref, page) {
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

fn claim_redwhisk_comment_post(
    connection: &Connection,
    issue_id: i64,
    link_id: i64,
    comment: &RemoteTimelineComment,
    marker: &RedwhiskCommentMarker,
) -> bool {
    let local: Option<(i64, String)> = match marker {
        RedwhiskCommentMarker::Progress { run_id: Some(rid) } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND run_id = ?2 AND kind = 'progress'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, rid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        RedwhiskCommentMarker::Delivery {
            session_id: Some(sid),
            turn_id: Some(tid),
        } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND linked_session_id = ?2
                   AND linked_turn_id = ?3 AND kind = 'delivery'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, sid, tid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        RedwhiskCommentMarker::Delivery {
            session_id: Some(sid),
            turn_id: None,
        } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND linked_session_id = ?2 AND kind = 'delivery'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, sid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        _ => None,
    };
    let Some((comment_id, local_body)) = local else {
        return false;
    };
    let outbox = IssueOutboxRepository::new(connection);
    if outbox
        .find_comment_remote_post(comment_id, link_id)
        .ok()
        .flatten()
        .is_some()
    {
        return false;
    }
    let hash = sha256_hex(&local_body);
    let rev = (comment.remote_updated_at > 0).then(|| comment.remote_updated_at.to_string());
    let now = comment
        .remote_updated_at
        .max(comment.remote_created_at)
        .max(1);
    outbox
        .upsert_comment_remote_post(
            comment_id,
            link_id,
            &comment.remote_comment_id,
            &hash,
            rev.as_deref(),
            now,
        )
        .is_ok()
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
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
