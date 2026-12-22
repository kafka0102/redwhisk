use rusqlite::{params, Connection};
use serde_json::Value;

use crate::db::issue_link_repository::IssueLinkRecord;

use super::github_issue_mirror::{ForgeIssueError, RemoteTargetState, TrackerPort};
use super::outbox_ops::link_issue_ref;
use super::validation::issue_database_error;
use crate::types::errors::CommandError;

pub(in crate::features::issue) enum StateOpError {
    Forge(ForgeIssueError),
    Db(CommandError),
}

impl From<ForgeIssueError> for StateOpError {
    fn from(value: ForgeIssueError) -> Self {
        Self::Forge(value)
    }
}

pub(in crate::features::issue) fn close_completed_payload() -> Value {
    serde_json::json!({ "targetState": "closed_completed" })
}

pub(in crate::features::issue) fn handle_set_state(
    conn: &Connection,
    link: &IssueLinkRecord,
    payload: &Value,
    port: &dyn TrackerPort,
    now_ms: i64,
) -> Result<(), StateOpError> {
    let issue_ref = link_issue_ref(link)?;
    if link.tracker_kind == "multica" {
        return handle_multica_set_state(conn, link, &issue_ref, payload, port, now_ms);
    }
    let target = match payload
        .get("targetState")
        .and_then(Value::as_str)
        .unwrap_or("closed")
    {
        "open" => RemoteTargetState::Open,
        "closed_not_planned" => RemoteTargetState::Closed {
            reason: Some("not_planned".to_string()),
        },
        "closed_completed" => RemoteTargetState::Closed {
            reason: Some("completed".to_string()),
        },
        _ => RemoteTargetState::Closed {
            reason: payload
                .get("reason")
                .and_then(Value::as_str)
                .map(str::to_string),
        },
    };
    let is_open = matches!(target, RemoteTargetState::Open);
    port.set_state(&issue_ref, target)?;
    let (lifecycle, raw_state) = if is_open {
        ("unstarted", "open")
    } else {
        ("closed", "closed")
    };
    conn.execute(
        "UPDATE issue_links SET remote_lifecycle = ?1, remote_status_raw = ?2, synced_at = ?3, updated_at = ?3 WHERE id = ?4",
        params![lifecycle, raw_state, now_ms, link.id],
    )
    .map_err(|e| StateOpError::Db(issue_database_error(e)))?;
    crate::db::issue_link_dual_write::sync_legacy_ref_for_link(conn, link.id)
        .map_err(|e| StateOpError::Db(issue_database_error(e)))?;
    Ok(())
}

fn handle_multica_set_state(
    conn: &Connection,
    link: &IssueLinkRecord,
    issue_ref: &str,
    payload: &Value,
    port: &dyn TrackerPort,
    now_ms: i64,
) -> Result<(), StateOpError> {
    let raw_status = payload
        .get("localStatus")
        .or_else(|| payload.get("targetState"))
        .and_then(Value::as_str)
        .unwrap_or("closed");
    let custom_override = payload
        .get("customStatus")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let target = match raw_status {
        "open" => Some((RemoteTargetState::Open, "unstarted", "todo")),
        "closed_not_planned" => Some((
            RemoteTargetState::Closed {
                reason: Some("not_planned".to_string()),
            },
            "closed",
            "cancelled",
        )),
        "closed_completed" | "closed" => Some((
            RemoteTargetState::Closed {
                reason: payload
                    .get("reason")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            },
            "done",
            "done",
        )),
        "planning" => Some((
            RemoteTargetState::Custom("triage".into()),
            "unstarted",
            "triage",
        )),
        "running" => Some((
            RemoteTargetState::Custom("in_progress".into()),
            "started",
            "in_progress",
        )),
        "review" => Some((
            RemoteTargetState::Custom("in_review".into()),
            "started",
            "in_review",
        )),
        "completed" => Some((RemoteTargetState::Custom("done".into()), "done", "done")),
        "cancelled" => Some((
            RemoteTargetState::Custom("cancelled".into()),
            "closed",
            "cancelled",
        )),
        "backlog" => Some((
            RemoteTargetState::Custom("backlog".into()),
            "unstarted",
            "backlog",
        )),
        _ => custom_override.map(|s| (RemoteTargetState::Custom(s.to_string()), "started", s)),
    };
    let Some((target_state, lifecycle, raw_state)) = target else {
        if let Some(comment) = payload
            .get("fallbackComment")
            .or_else(|| payload.get("commentBody"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let _ = port.post_comment(issue_ref, comment, None)?;
        }
        return Ok(());
    };
    port.set_state(issue_ref, target_state)?;
    conn.execute(
        "UPDATE issue_links SET remote_lifecycle = ?1, remote_status_raw = ?2, synced_at = ?3, updated_at = ?3 WHERE id = ?4",
        params![lifecycle, raw_state, now_ms, link.id],
    )
    .map_err(|e| StateOpError::Db(issue_database_error(e)))?;
    Ok(())
}
