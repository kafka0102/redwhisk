use rusqlite::{params, Connection};

use crate::db::event_repository::EventRepository;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::{
    IssueTimelineActionType, IssueTimelineActor, IssueTimelineEntry, IssueTimelineResponse,
    IssueTimelineSource,
};

use super::remote_avatar_url::sanitize_stored_remote_avatar_url;
use super::service::IssueService;
use super::validation::issue_database_error;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteCommentWrite {
    pub provider: String,
    pub remote_comment_id: String,
    pub author_login: String,
    pub author_avatar_url: Option<String>,
    pub body: String,
    pub remote_created_at: i64,
    pub remote_updated_at: i64,
}

pub fn upsert_remote_comments(
    service: &IssueService<'_>,
    issue_id: i64,
    comments: &[RemoteCommentWrite],
) -> Result<(), CommandError> {
    upsert_remote_comments_on_connection(service.issue_repository.connection(), issue_id, comments)
        .map(|_| ())
}

pub(crate) fn upsert_remote_comments_on_connection(
    connection: &Connection,
    issue_id: i64,
    comments: &[RemoteCommentWrite],
) -> Result<usize, CommandError> {
    let mut changed = 0usize;
    for comment in comments {
        reject_unknown_provider(&comment.provider)?;
        let sanitized_avatar = comment
            .author_avatar_url
            .as_deref()
            .and_then(sanitize_stored_remote_avatar_url);
        let updated_at = if comment.remote_updated_at > 0 {
            comment.remote_updated_at
        } else {
            comment.remote_created_at
        };
        changed += connection
            .execute(
                "INSERT INTO issue_remote_comments (
                    issue_id, provider, remote_comment_id, author_login, author_avatar_url, body,
                    remote_created_at, remote_updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(issue_id, remote_comment_id) DO UPDATE SET
                    author_avatar_url = COALESCE(
                        excluded.author_avatar_url,
                        issue_remote_comments.author_avatar_url
                    ),
                    body = excluded.body,
                    remote_updated_at = excluded.remote_updated_at
                 WHERE (excluded.author_avatar_url IS NOT NULL
                        AND issue_remote_comments.author_avatar_url IS NOT excluded.author_avatar_url)
                    OR issue_remote_comments.body IS NOT excluded.body
                    OR issue_remote_comments.remote_updated_at IS NOT excluded.remote_updated_at",
                params![
                    issue_id,
                    comment.provider,
                    comment.remote_comment_id,
                    comment.author_login,
                    sanitized_avatar,
                    comment.body,
                    comment.remote_created_at,
                    updated_at,
                ],
            )
            .map_err(issue_database_error)?;
    }
    Ok(changed)
}

fn reject_unknown_provider(provider: &str) -> Result<(), CommandError> {
    if matches!(provider, "github" | "gitlab" | "multica") {
        return Ok(());
    }
    Err(CommandError::new(
        CommandErrorCode::IssueValidationFailed,
        "invalid remote provider",
    )
    .with_reason("invalidRemoteProvider"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteEventWrite {
    pub provider: String,
    pub remote_event_id: String,
    pub event_type: String,
    pub actor_login: Option<String>,
    pub actor_avatar_url: Option<String>,
    pub payload_json: Option<String>,
    pub remote_created_at: i64,
}

pub fn upsert_remote_events(
    service: &IssueService<'_>,
    issue_id: i64,
    events: &[RemoteEventWrite],
) -> Result<(), CommandError> {
    upsert_remote_events_on_connection(service.issue_repository.connection(), issue_id, events)
        .map(|_| ())
}

pub(crate) fn upsert_remote_events_on_connection(
    connection: &Connection,
    issue_id: i64,
    events: &[RemoteEventWrite],
) -> Result<usize, CommandError> {
    let mut changed = 0usize;
    for event in events {
        reject_unknown_provider(&event.provider)?;
        let sanitized_avatar = event
            .actor_avatar_url
            .as_deref()
            .and_then(sanitize_stored_remote_avatar_url);
        let payload_json = event.payload_json.as_deref().unwrap_or("{}");
        changed += connection
            .execute(
                "INSERT INTO issue_remote_events (
                    issue_id, provider, remote_event_id, event_type, actor_login,
                    actor_avatar_url, payload_json, remote_created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(issue_id, remote_event_id) DO UPDATE SET
                    actor_avatar_url = COALESCE(
                        excluded.actor_avatar_url,
                        issue_remote_events.actor_avatar_url
                    ),
                    payload_json = excluded.payload_json
                 WHERE (excluded.actor_avatar_url IS NOT NULL
                        AND issue_remote_events.actor_avatar_url IS NOT excluded.actor_avatar_url)
                    OR (excluded.payload_json != '{}'
                        AND issue_remote_events.payload_json IS NOT excluded.payload_json)",
                params![
                    issue_id,
                    event.provider,
                    event.remote_event_id,
                    event.event_type,
                    event.actor_login,
                    sanitized_avatar,
                    payload_json,
                    event.remote_created_at,
                ],
            )
            .map_err(issue_database_error)?;
    }
    Ok(changed)
}

pub(crate) fn load_issue_timeline(
    connection: &Connection,
    issue_id: i64,
) -> Result<IssueTimelineResponse, CommandError> {
    let mut entries = local_entries(connection, issue_id)?;
    entries.extend(remote_comment_entries(connection, issue_id)?);
    entries.extend(remote_event_entries(connection, issue_id)?);
    entries.sort_by_key(|entry| entry.created_at);
    Ok(IssueTimelineResponse { entries })
}

fn local_entries(
    connection: &Connection,
    issue_id: i64,
) -> Result<Vec<IssueTimelineEntry>, CommandError> {
    let rows = EventRepository::new(connection)
        .list_issue_timeline_rows(issue_id)
        .map_err(issue_database_error)?;
    let mut entries = Vec::new();
    for row in rows {
        let Some(action_type) = IssueTimelineActionType::from_action_str(&row.action_type) else {
            continue;
        };
        let (name, avatar_path, agent_type) = if row.actor_kind == "agent" {
            (
                row.agent_name_snapshot.unwrap_or_default(),
                None,
                row.agent_type,
            )
        } else {
            (
                row.user_name.unwrap_or_default(),
                row.user_avatar_path,
                None,
            )
        };
        let (comment_body, comment_kind, source_label, run_id) =
            if action_type == IssueTimelineActionType::IssueCommentAdded {
                let kind = row.comment_kind;
                let label = kind.as_deref().and_then(local_comment_source_label);
                (row.comment_body, kind, label, row.comment_run_id)
            } else {
                (None, None, None, None)
            };
        entries.push(IssueTimelineEntry {
            action_type,
            actor: IssueTimelineActor {
                name,
                avatar_path,
                avatar_url: None,
                actor_kind: row.actor_kind,
                agent_type,
            },
            created_at: row.created_at,
            comment_body,
            source: IssueTimelineSource::Local,
            comment_kind,
            source_label,
            run_id,
        });
    }
    Ok(entries)
}

fn remote_comment_entries(
    connection: &Connection,
    issue_id: i64,
) -> Result<Vec<IssueTimelineEntry>, CommandError> {
    let mut statement = connection
        .prepare(
            "SELECT author_login, body, remote_created_at, author_avatar_url, provider
             FROM issue_remote_comments
             WHERE issue_id = ?1
             ORDER BY remote_created_at ASC, id ASC",
        )
        .map_err(issue_database_error)?;
    let rows = statement
        .query_map(params![issue_id], |row| {
            let raw_avatar: Option<String> = row.get(3)?;
            let provider: String = row.get(4)?;
            Ok(IssueTimelineEntry {
                action_type: IssueTimelineActionType::RemoteComment,
                actor: IssueTimelineActor {
                    name: row.get(0)?,
                    avatar_path: None,
                    avatar_url: raw_avatar
                        .as_deref()
                        .and_then(sanitize_stored_remote_avatar_url),
                    actor_kind: "remote".to_string(),
                    agent_type: None,
                },
                created_at: row.get(2)?,
                comment_body: Some(row.get(1)?),
                source: IssueTimelineSource::Remote,
                comment_kind: None,
                source_label: provider_source_label(&provider),
                run_id: None,
            })
        })
        .map_err(issue_database_error)?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(issue_database_error)
}

fn remote_event_entries(
    connection: &Connection,
    issue_id: i64,
) -> Result<Vec<IssueTimelineEntry>, CommandError> {
    let mut statement = connection
        .prepare(
            "SELECT actor_login, remote_created_at, event_type, payload_json, actor_avatar_url, provider
             FROM issue_remote_events
             WHERE issue_id = ?1
             ORDER BY remote_created_at ASC, id ASC",
        )
        .map_err(issue_database_error)?;
    let rows = statement
        .query_map(params![issue_id], |row| {
            let actor_login: Option<String> = row.get(0)?;
            let event_type: String = row.get(2)?;
            let payload_json: String = row.get(3)?;
            let raw_avatar: Option<String> = row.get(4)?;
            let provider: String = row.get(5)?;
            let origin_url = if event_type == "remote_origin" {
                origin_url_from_payload(&payload_json)
            } else {
                None
            };
            Ok(IssueTimelineEntry {
                action_type: if origin_url.is_some() {
                    IssueTimelineActionType::RemoteOrigin
                } else {
                    IssueTimelineActionType::RemoteEvent
                },
                actor: IssueTimelineActor {
                    name: actor_login.unwrap_or_default(),
                    avatar_path: None,
                    avatar_url: raw_avatar
                        .as_deref()
                        .and_then(sanitize_stored_remote_avatar_url),
                    actor_kind: "remote".to_string(),
                    agent_type: None,
                },
                created_at: row.get(1)?,
                comment_body: origin_url,
                source: IssueTimelineSource::Remote,
                comment_kind: None,
                source_label: provider_source_label(&provider),
                run_id: None,
            })
        })
        .map_err(issue_database_error)?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(issue_database_error)
}

fn local_comment_source_label(kind: &str) -> Option<String> {
    match kind {
        "progress" => Some("progress".to_string()),
        "delivery" => Some("delivery".to_string()),
        "user" | "agent" => Some("local".to_string()),
        _ => None,
    }
}

fn provider_source_label(provider: &str) -> Option<String> {
    match provider {
        "github" => Some("GitHub".to_string()),
        "gitlab" => Some("GitLab".to_string()),
        "multica" => Some("Multica".to_string()),
        _ => None,
    }
}

#[cfg(test)]
#[path = "remote_timeline_test.rs"]
mod tests;

#[cfg(test)]
#[path = "remote_timeline_avatar_test.rs"]
mod avatar_tests;

fn origin_url_from_payload(payload_json: &str) -> Option<String> {
    let payload: serde_json::Value = serde_json::from_str(payload_json).ok()?;
    payload
        .get("externalUrl")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
}
