use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::github_issue_mirror::capture_forge_stdout;
use super::remote_avatar_url::{normalize_remote_avatar_url, scheme_and_host};
use super::remote_timeline::{
    upsert_remote_comments_on_connection, upsert_remote_events_on_connection, RemoteCommentWrite,
    RemoteEventWrite,
};

pub(crate) fn sync_remote_issue_timeline(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    provider: &str,
    repo_dir: &Path,
    number: i64,
) -> bool {
    if number <= 0 {
        return false;
    }
    let external = connection
        .query_row(
            "SELECT host, repo, external_url
             FROM issue_external_refs
             WHERE issue_id = ?1 AND project_id = ?2",
            params![issue_id, project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten();
    let Some((ref_host, repo, external_url)) = external else {
        return false;
    };
    if !is_valid_repo_identifier(&repo) {
        return false;
    }
    let (scheme, resolved_host) = scheme_and_host(&external_url, &ref_host);
    match provider {
        "github" => {
            let comments_changed = sync_github_comments(
                connection,
                issue_id,
                repo_dir,
                &repo,
                number,
                &scheme,
                &resolved_host,
            );
            let events_changed = sync_github_events(
                connection,
                issue_id,
                repo_dir,
                &repo,
                number,
                &scheme,
                &resolved_host,
            );
            comments_changed > 0 || events_changed > 0
        }
        "gitlab" => {
            sync_gitlab_notes(
                connection,
                issue_id,
                repo_dir,
                number,
                &scheme,
                &resolved_host,
            ) > 0
        }
        _ => false,
    }
}

fn is_valid_repo_identifier(repo: &str) -> bool {
    !repo.is_empty()
        && !repo.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        && !repo.contains('?')
        && !repo.contains('#')
}

fn sync_github_comments(
    connection: &Connection,
    issue_id: i64,
    repo_dir: &Path,
    repo: &str,
    number: i64,
    scheme: &str,
    host: &str,
) -> usize {
    let args = vec![
        "api".to_string(),
        format!("repos/{repo}/issues/{number}/comments?per_page=100"),
    ];
    let Ok(stdout) = capture_forge_stdout("gh", &args, repo_dir) else {
        return 0;
    };
    let Some(items) = parse_json_array(&stdout) else {
        return 0;
    };
    let comments: Vec<RemoteCommentWrite> = items
        .iter()
        .filter_map(|item| {
            let remote_comment_id = parse_remote_id(item.get("id"))?;
            let author_login =
                optional_trimmed_str(item, "/user/login").unwrap_or_else(|| "ghost".to_string());
            let author_avatar_url = normalized_avatar(item, "/user/avatar_url", scheme, host);
            let body = item
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let remote_created_at = parse_timestamp_millis(item.get("created_at"));
            Some(RemoteCommentWrite {
                provider: "github".to_string(),
                remote_comment_id,
                author_login,
                author_avatar_url,
                body,
                remote_created_at,
            })
        })
        .collect();
    if comments.is_empty() {
        return 0;
    }
    upsert_remote_comments_on_connection(connection, issue_id, &comments).unwrap_or(0)
}

fn sync_github_events(
    connection: &Connection,
    issue_id: i64,
    repo_dir: &Path,
    repo: &str,
    number: i64,
    scheme: &str,
    host: &str,
) -> usize {
    let args = vec![
        "api".to_string(),
        format!("repos/{repo}/issues/{number}/events?per_page=100"),
    ];
    let Ok(stdout) = capture_forge_stdout("gh", &args, repo_dir) else {
        return 0;
    };
    let Some(items) = parse_json_array(&stdout) else {
        return 0;
    };
    let events: Vec<RemoteEventWrite> = items
        .iter()
        .filter_map(|item| {
            let remote_event_id = parse_remote_id(item.get("id"))?;
            let event_type = optional_trimmed_str(item, "/event")?;
            let actor_login = optional_trimmed_str(item, "/actor/login");
            let actor_avatar_url = normalized_avatar(item, "/actor/avatar_url", scheme, host);
            let remote_created_at = parse_timestamp_millis(item.get("created_at"));
            Some(RemoteEventWrite {
                provider: "github".to_string(),
                remote_event_id,
                event_type,
                actor_login,
                actor_avatar_url,
                remote_created_at,
            })
        })
        .collect();
    if events.is_empty() {
        return 0;
    }
    upsert_remote_events_on_connection(connection, issue_id, &events).unwrap_or(0)
}

fn sync_gitlab_notes(
    connection: &Connection,
    issue_id: i64,
    repo_dir: &Path,
    number: i64,
    scheme: &str,
    host: &str,
) -> usize {
    let args = vec![
        "api".to_string(),
        format!("projects/:fullpath/issues/{number}/notes?per_page=100"),
    ];
    let Ok(stdout) = capture_forge_stdout("glab", &args, repo_dir) else {
        return 0;
    };
    let Some(items) = parse_json_array(&stdout) else {
        return 0;
    };
    let mut comments = Vec::new();
    let mut events = Vec::new();
    for item in &items {
        let Some(remote_id) = parse_remote_id(item.get("id")) else {
            continue;
        };
        let is_system = item.get("system").and_then(Value::as_bool).unwrap_or(false);
        let author_login = optional_trimmed_str(item, "/author/username")
            .or_else(|| optional_trimmed_str(item, "/author/login"));
        let avatar_url = normalized_avatar(item, "/author/avatar_url", scheme, host);
        let remote_created_at = parse_timestamp_millis(item.get("created_at"));
        if is_system {
            events.push(RemoteEventWrite {
                provider: "gitlab".to_string(),
                remote_event_id: remote_id,
                event_type: "system_note".to_string(),
                actor_login: author_login,
                actor_avatar_url: avatar_url,
                remote_created_at,
            });
        } else {
            let body = item
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            comments.push(RemoteCommentWrite {
                provider: "gitlab".to_string(),
                remote_comment_id: remote_id,
                author_login: author_login.unwrap_or_else(|| "ghost".to_string()),
                author_avatar_url: avatar_url,
                body,
                remote_created_at,
            });
        }
    }
    let comments_changed = if comments.is_empty() {
        0
    } else {
        upsert_remote_comments_on_connection(connection, issue_id, &comments).unwrap_or(0)
    };
    let events_changed = if events.is_empty() {
        0
    } else {
        upsert_remote_events_on_connection(connection, issue_id, &events).unwrap_or(0)
    };
    comments_changed + events_changed
}

fn parse_json_array(stdout: &str) -> Option<Vec<Value>> {
    serde_json::from_str::<Value>(stdout.trim())
        .ok()?
        .as_array()
        .cloned()
}

fn parse_remote_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => Some(number.to_string()),
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        _ => None,
    }
}

fn parse_timestamp_millis(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number.as_i64().unwrap_or(0),
        Some(Value::String(text)) => chrono::DateTime::parse_from_rfc3339(text.trim())
            .map(|parsed| parsed.timestamp_millis())
            .unwrap_or(0),
        _ => 0,
    }
}

fn optional_trimmed_str(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn normalized_avatar(value: &Value, pointer: &str, scheme: &str, host: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .and_then(|raw| normalize_remote_avatar_url(raw, scheme, host))
}

#[cfg(test)]
#[path = "remote_timeline_sync_tests.rs"]
mod tests;
