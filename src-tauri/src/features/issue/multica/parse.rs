use serde_json::Value;

use crate::features::issue::github_issue_mirror::{
    parse_timestamp_millis, ForgeIssueError, RemoteCommentPage, RemoteIssue, RemoteIssueState,
    RemotePostedComment, RemoteTimelineComment,
};
use crate::types::issue_mirror::IssueBoardAssignee;

use super::redlines::is_agent_or_squad_target;
use super::types::{MulticaIssuesPage, MulticaProject, MulticaViewer, MulticaWorkspace};

pub(super) fn parse_viewer(val: &Value) -> Result<MulticaViewer, ForgeIssueError> {
    let obj = unwrap_object(val, &["user", "data"]).ok_or(ForgeIssueError::Unparseable)?;
    let id = req_str(obj, &["id"])?;
    let name = opt_str(obj, &["name", "display_name", "username"]).unwrap_or_else(|| id.clone());
    let email = opt_str(obj, &["email"]);
    Ok(MulticaViewer { id, name, email })
}

pub(super) fn parse_workspaces(val: &Value) -> Result<Vec<MulticaWorkspace>, ForgeIssueError> {
    let arr = unwrap_array(val, &["workspaces", "items", "data"])?;
    arr.iter()
        .map(|item| {
            let id = req_str(item, &["id"])?;
            let name = opt_str(item, &["name", "title"]).unwrap_or_else(|| id.clone());
            let slug = opt_str(item, &["slug", "key"]);
            Ok(MulticaWorkspace { id, name, slug })
        })
        .collect()
}

pub(super) fn parse_projects(val: &Value) -> Result<Vec<MulticaProject>, ForgeIssueError> {
    let arr = unwrap_array(val, &["projects", "items", "data"])?;
    arr.iter()
        .map(|item| {
            let id = req_str(item, &["id"])?;
            let name = opt_str(item, &["name", "title"]).unwrap_or_else(|| id.clone());
            let key = opt_str(item, &["key", "prefix", "slug"]);
            Ok(MulticaProject { id, name, key })
        })
        .collect()
}

pub(super) fn parse_issues_page(
    val: &Value,
    base_url: &str,
) -> Result<MulticaIssuesPage, ForgeIssueError> {
    let arr = unwrap_array(val, &["issues", "items", "data"])?;
    let issues = arr
        .iter()
        .map(|item| parse_issue_value(item, base_url))
        .collect::<Result<Vec<_>, _>>()?;
    let next_cursor = opt_str(val, &["next_cursor", "nextCursor", "cursor"]);
    let has_next = val
        .get("has_next")
        .or_else(|| val.get("hasNext"))
        .and_then(Value::as_bool)
        .unwrap_or_else(|| next_cursor.is_some());
    Ok(MulticaIssuesPage {
        issues,
        next_cursor,
        has_next,
    })
}

pub(super) fn parse_issue_value(
    val: &Value,
    base_url: &str,
) -> Result<RemoteIssue, ForgeIssueError> {
    let obj = unwrap_object(val, &["issue", "data"]).ok_or(ForgeIssueError::Unparseable)?;
    let external_id = req_str(obj, &["id", "issue_id", "identifier", "key"])?;
    let key = opt_str(obj, &["identifier", "key"]);
    let number = obj
        .get("number")
        .and_then(Value::as_i64)
        .or_else(|| key.as_deref().and_then(extract_trailing_number))
        .unwrap_or(0);
    let title = req_str(obj, &["title"])?;
    let body = opt_str(obj, &["description", "body"]).unwrap_or_default();
    let status_raw = opt_str(obj, &["status", "state"]).unwrap_or_else(|| "todo".to_string());
    let state = match status_raw.to_ascii_lowercase().as_str() {
        "done" | "closed" | "cancelled" | "canceled" => RemoteIssueState::Closed,
        _ => RemoteIssueState::Open,
    };
    let url = opt_str(obj, &["url", "html_url", "web_url"]).unwrap_or_else(|| {
        format!(
            "{base_url}/issues/{}",
            key.as_deref().unwrap_or(&external_id)
        )
    });
    let author_login = opt_str(obj, &["author_login"])
        .or_else(|| {
            obj.pointer("/creator/name")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| {
            obj.pointer("/author/name")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    let (assignees, remote_assignee) = parse_assignees(obj);
    let labels = parse_labels(obj);
    let created_at = parse_timestamp_millis(obj.get("created_at"));
    let updated_at = parse_timestamp_millis(obj.get("updated_at")).max(created_at);

    Ok(RemoteIssue {
        external_id,
        number,
        title,
        body,
        state,
        is_pull_request: false,
        url,
        author_login,
        assignees,
        remote_assignee,
        labels,
        created_at,
        updated_at,
    })
}

pub(super) fn parse_posted_comment_value(
    val: &Value,
) -> Result<RemotePostedComment, ForgeIssueError> {
    let obj = unwrap_object(val, &["comment", "data"]).ok_or(ForgeIssueError::Unparseable)?;
    let remote_comment_id = req_str(obj, &["id"])?;
    let updated_at = parse_timestamp_millis(obj.get("updated_at"))
        .max(parse_timestamp_millis(obj.get("created_at")));
    let remote_rev = opt_str(obj, &["revision", "rev"])
        .or_else(|| {
            obj.get("revision")
                .and_then(Value::as_i64)
                .map(|n| n.to_string())
        })
        .or_else(|| (updated_at > 0).then(|| updated_at.to_string()));
    Ok(RemotePostedComment {
        remote_comment_id,
        remote_rev,
        updated_at,
    })
}

pub(super) fn parse_comment_page(val: &Value) -> Result<RemoteCommentPage, ForgeIssueError> {
    let arr = unwrap_array(val, &["comments", "items", "data"])?;
    let items = arr
        .iter()
        .filter_map(|item| {
            let remote_comment_id = req_str(item, &["id"]).ok()?;
            let author_login = opt_str(item, &["author_login"])
                .or_else(|| {
                    item.pointer("/author/name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .or_else(|| {
                    item.pointer("/user/name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| "unknown".to_string());
            let author_avatar_url = item
                .pointer("/author/avatar_url")
                .or_else(|| item.pointer("/user/avatar_url"))
                .and_then(Value::as_str)
                .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
                .map(str::to_string);
            let body = item
                .get("content")
                .or_else(|| item.get("body"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let remote_created_at = parse_timestamp_millis(item.get("created_at"));
            let remote_updated_at =
                parse_timestamp_millis(item.get("updated_at")).max(remote_created_at);
            Some(RemoteTimelineComment {
                remote_comment_id,
                author_login,
                author_avatar_url,
                body,
                remote_created_at,
                remote_updated_at,
            })
        })
        .collect();
    let has_next = val
        .get("has_next")
        .or_else(|| val.get("hasNext"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(RemoteCommentPage {
        items,
        inline_events: Vec::new(),
        has_next,
    })
}

fn unwrap_object<'a>(val: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    if val.is_object() {
        for key in keys {
            if let Some(inner) = val.get(*key).filter(|v| v.is_object()) {
                return Some(inner);
            }
        }
        return Some(val);
    }
    None
}

fn unwrap_array<'a>(val: &'a Value, keys: &[&str]) -> Result<&'a Vec<Value>, ForgeIssueError> {
    if let Some(arr) = val.as_array() {
        return Ok(arr);
    }
    for key in keys {
        if let Some(arr) = val.get(*key).and_then(Value::as_array) {
            return Ok(arr);
        }
    }
    Err(ForgeIssueError::Unparseable)
}

fn req_str(val: &Value, keys: &[&str]) -> Result<String, ForgeIssueError> {
    opt_str(val, keys).ok_or(ForgeIssueError::Unparseable)
}

fn opt_str(val: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = val
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

fn extract_trailing_number(key: &str) -> Option<i64> {
    let digits = key.rsplit('-').next()?;
    digits.parse::<i64>().ok().filter(|n| *n > 0)
}

fn parse_assignees(obj: &Value) -> (Vec<String>, Option<IssueBoardAssignee>) {
    let mut assignees = Vec::new();
    let mut board_assignee = None;
    if let Some(arr) = obj.get("assignees").and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                if !is_agent_or_squad_target(s) {
                    assignees.push(s.to_string());
                }
            } else if let Some(id) = opt_str(item, &["id", "name", "email"]) {
                let kind = opt_str(item, &["type", "assignee_type"]);
                if kind.as_deref() != Some("agent") && kind.as_deref() != Some("squad") {
                    assignees.push(id);
                }
            }
        }
    }
    if let Some(assignee) = obj.get("assignee").filter(|v| v.is_object()) {
        let kind = opt_str(assignee, &["type", "assignee_type"]);
        if kind.as_deref() != Some("agent") && kind.as_deref() != Some("squad") {
            let id = opt_str(assignee, &["id", "email", "name"]);
            let name = opt_str(assignee, &["name", "email"]).or_else(|| id.clone());
            if let (Some(login), Some(name)) = (id, name) {
                if assignees.is_empty() {
                    assignees.push(login.clone());
                }
                board_assignee = Some(IssueBoardAssignee {
                    login,
                    name,
                    avatar_url: opt_str(assignee, &["avatar_url"]),
                });
            }
        }
    }
    (assignees, board_assignee)
}

fn parse_labels(obj: &Value) -> Vec<String> {
    obj.get("labels")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .or_else(|| opt_str(item, &["name", "label"]))
                })
                .collect()
        })
        .unwrap_or_default()
}
