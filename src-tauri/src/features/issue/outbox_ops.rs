use rusqlite::{params, Connection};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, OutboxItemRecord};
use crate::types::errors::CommandError;

use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, TrackerCapabilities, TrackerPort,
};
use super::multica::ensure_progress_card_header;
use super::outbox_state_ops::{handle_set_state, StateOpError};
use super::outbox_tracker::claim_created_remote_issue;
use super::validation::issue_database_error;

const MAX_OUTBOX_ATTEMPTS: i64 = 10;
const BASE_BACKOFF_MS: i64 = 30_000;
const MAX_BACKOFF_MS: i64 = 1_800_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ItemOutcome {
    Sent,
    Failed,
    Dead,
    PausedReadOnly,
}

pub(crate) fn execute_outbox_item(
    conn: &Connection,
    link: &IssueLinkRecord,
    item: &OutboxItemRecord,
    port: &dyn TrackerPort,
    now_ms: i64,
) -> Result<ItemOutcome, CommandError> {
    let caps = match port.capabilities() {
        Ok(c) => {
            save_capabilities_snapshot(conn, link.id, &c, now_ms)?;
            c
        }
        Err(ForgeIssueError::Forbidden) => {
            return pause_link_read_only(conn, link.id, "forbidden", now_ms);
        }
        Err(err) => {
            return record_retryable_failure(conn, item, err, now_ms);
        }
    };

    if !caps.can_write {
        return pause_link_read_only(conn, link.id, "read_only_capability", now_ms);
    }

    match dispatch_op(conn, link, item, port, &caps, now_ms) {
        Ok(()) => {
            IssueOutboxRepository::new(conn)
                .mark_sent(item.id, now_ms)
                .map_err(issue_database_error)?;
            Ok(ItemOutcome::Sent)
        }
        Err(OpError::Forge(ForgeIssueError::Forbidden)) => {
            pause_link_read_only(conn, link.id, "forbidden", now_ms)
        }
        Err(OpError::Forge(err)) => record_retryable_failure(conn, item, err, now_ms),
        Err(OpError::Db(err)) => Err(err),
    }
}

enum OpError {
    Forge(ForgeIssueError),
    Db(CommandError),
}

impl From<ForgeIssueError> for OpError {
    fn from(value: ForgeIssueError) -> Self {
        Self::Forge(value)
    }
}

impl From<CommandError> for OpError {
    fn from(value: CommandError) -> Self {
        Self::Db(value)
    }
}

impl From<StateOpError> for OpError {
    fn from(value: StateOpError) -> Self {
        match value {
            StateOpError::Forge(e) => Self::Forge(e),
            StateOpError::Db(e) => Self::Db(e),
        }
    }
}

pub(crate) fn link_issue_ref(link: &IssueLinkRecord) -> Result<String, ForgeIssueError> {
    if let Some(number) = link.external_number.filter(|n| *n > 0) {
        return Ok(number.to_string());
    }
    let ext_id = link.external_id.trim();
    if !ext_id.is_empty() {
        return Ok(ext_id.to_string());
    }
    Err(ForgeIssueError::Unparseable)
}

fn dispatch_op(
    conn: &Connection,
    link: &IssueLinkRecord,
    item: &OutboxItemRecord,
    port: &dyn TrackerPort,
    caps: &TrackerCapabilities,
    now_ms: i64,
) -> Result<(), OpError> {
    let payload: Value = serde_json::from_str(&item.payload_json)
        .unwrap_or_else(|_| Value::Object(Default::default()));
    let outbox = IssueOutboxRepository::new(conn);

    match item.op.as_str() {
        "create_issue" => handle_create_issue(conn, link, &payload, port, now_ms),
        "post_comment" | "edit_comment" => {
            handle_comment_op(&outbox, link, item, &payload, port, caps, now_ms)
        }
        "set_state" => handle_set_state(conn, link, &payload, port, now_ms).map_err(OpError::from),
        "update_fields" => {
            let issue_ref = link_issue_ref(link)?;
            let title = payload.get("title").and_then(Value::as_str);
            let body = payload.get("body").and_then(Value::as_str);
            let expected_rev = payload.get("expectedRev").and_then(Value::as_str);
            let updated = port.update_fields(&issue_ref, title, body, expected_rev)?;
            let rev = (updated.updated_at > 0).then(|| updated.updated_at.to_string());
            conn.execute(
                "UPDATE issue_links SET remote_revision = COALESCE(?1, remote_revision), remote_updated_at = MAX(remote_updated_at, ?2), synced_at = ?3, updated_at = ?3 WHERE id = ?4",
                params![rev, updated.updated_at, now_ms, link.id],
            )
            .map_err(issue_database_error)?;
            Ok(())
        }
        "set_parent" => {
            if !caps.supports_parent_child {
                return Ok(());
            }
            let child_ref = link_issue_ref(link)?;
            let parent_ref = payload
                .get("parentIssueRef")
                .or_else(|| payload.get("parent_issue_ref"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or(ForgeIssueError::Unparseable)?;
            let stage = payload.get("stage").and_then(Value::as_i64);
            port.set_parent(&child_ref, parent_ref, stage)?;
            Ok(())
        }
        _ => Err(OpError::Forge(ForgeIssueError::Unparseable)),
    }
}

fn handle_comment_op(
    outbox: &IssueOutboxRepository<'_>,
    link: &IssueLinkRecord,
    item: &OutboxItemRecord,
    payload: &Value,
    port: &dyn TrackerPort,
    caps: &TrackerCapabilities,
    now_ms: i64,
) -> Result<(), OpError> {
    let issue_ref = link_issue_ref(link)?;
    let raw_body = payload.get("body").and_then(Value::as_str).unwrap_or("");
    let is_progress_card = item
        .coalesce_key
        .as_deref()
        .is_some_and(|k| k.starts_with("progress_card:"))
        || item.idempotency_key.starts_with("backfill_progress:")
        || (raw_body.contains("<!-- redwhisk:progress") && !raw_body.contains("milestone="));
    let normalized;
    let body = if is_progress_card && link.tracker_kind == "multica" {
        normalized = ensure_progress_card_header(raw_body);
        normalized.as_str()
    } else {
        raw_body
    };
    let comment_id = payload.get("commentId").and_then(Value::as_i64);
    let posted = if item.op == "edit_comment" && caps.can_edit_comment {
        let existing = match comment_id {
            Some(cid) => outbox
                .find_comment_remote_post(cid, link.id)
                .map_err(issue_database_error)?,
            None => None,
        };
        match existing {
            Some(remote_id) => match port.edit_comment(&issue_ref, &remote_id, body, None) {
                Ok(p) => p,
                Err(ForgeIssueError::NotFound | ForgeIssueError::Gone) => {
                    port.post_comment(&issue_ref, body, Some(&item.idempotency_key))?
                }
                Err(err) => return Err(OpError::Forge(err)),
            },
            None => port.post_comment(&issue_ref, body, Some(&item.idempotency_key))?,
        }
    } else {
        port.post_comment(&issue_ref, body, Some(&item.idempotency_key))?
    };
    if let Some(cid) = comment_id {
        outbox
            .upsert_comment_remote_post(
                cid,
                link.id,
                &posted.remote_comment_id,
                &sha256_hex(body),
                posted.remote_rev.as_deref(),
                now_ms,
            )
            .map_err(issue_database_error)?;
    }
    if is_progress_card && caps.can_pin_comment {
        let _ = port.pin_comment(&issue_ref, &posted.remote_comment_id);
    }
    Ok(())
}

fn handle_create_issue(
    conn: &Connection,
    link: &IssueLinkRecord,
    payload: &Value,
    port: &dyn TrackerPort,
    now_ms: i64,
) -> Result<(), OpError> {
    let client_token = payload
        .get("clientToken")
        .and_then(Value::as_str)
        .or(link.client_token.as_deref());
    let claimed = if let Some(tok) = client_token {
        port.find_issue_by_token(tok)?
    } else {
        None
    };

    let remote = match claimed {
        Some(existing) => existing,
        None => {
            let title = payload
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let raw_body = payload.get("body").and_then(Value::as_str).unwrap_or("");
            let body = match client_token {
                Some(tok) if !raw_body.contains(&format!("redwhisk:client_token={tok}")) => {
                    format!("{raw_body}\n\n<!-- redwhisk:client_token={tok} -->")
                }
                _ => raw_body.to_string(),
            };
            let labels = payload
                .get("labels")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let assignees = payload
                .get("assignees")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let parent_issue_ref = payload
                .get("parentIssueRef")
                .or_else(|| payload.get("parent_issue_ref"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let stage = payload.get("stage").and_then(Value::as_i64);
            port.create_issue_with_token(&ForgeIssueDraft {
                title,
                body,
                labels,
                assignees,
                parent_issue_ref,
                stage,
            })?
        }
    };

    claim_created_remote_issue(conn, link, &remote, now_ms).map_err(OpError::Db)
}

fn pause_link_read_only(
    conn: &Connection,
    link_id: i64,
    reason: &str,
    now_ms: i64,
) -> Result<ItemOutcome, CommandError> {
    IssueLinkRepository::new(conn)
        .update_sync_status(link_id, "read_only", Some(reason), now_ms)
        .map_err(issue_database_error)?;
    IssueOutboxRepository::new(conn)
        .pause_read_only_for_link(link_id, now_ms)
        .map_err(issue_database_error)?;
    Ok(ItemOutcome::PausedReadOnly)
}

fn record_retryable_failure(
    conn: &Connection,
    item: &OutboxItemRecord,
    err: ForgeIssueError,
    now_ms: i64,
) -> Result<ItemOutcome, CommandError> {
    let shift = item.attempts.clamp(0, 20) as u32;
    let delay = BASE_BACKOFF_MS
        .saturating_mul(1_i64.checked_shl(shift).unwrap_or(i64::MAX))
        .min(MAX_BACKOFF_MS);
    let dead = item.attempts + 1 >= MAX_OUTBOX_ATTEMPTS;
    IssueOutboxRepository::new(conn)
        .mark_failed(item.id, forge_error_code(err), now_ms + delay, dead, now_ms)
        .map_err(issue_database_error)?;
    Ok(if dead {
        ItemOutcome::Dead
    } else {
        ItemOutcome::Failed
    })
}

fn save_capabilities_snapshot(
    conn: &Connection,
    link_id: i64,
    caps: &TrackerCapabilities,
    now_ms: i64,
) -> Result<(), CommandError> {
    let snap = serde_json::json!({
        "canWrite": caps.can_write,
        "canEditComment": caps.can_edit_comment,
        "canPinComment": caps.can_pin_comment,
        "supportsCustomStatus": caps.supports_custom_status,
        "supportsParentChild": caps.supports_parent_child,
        "maxCommentChars": caps.max_comment_chars,
    })
    .to_string();
    conn.execute(
        "UPDATE issue_links SET capabilities_snapshot = ?1, updated_at = ?2 WHERE id = ?3",
        params![snap, now_ms, link_id],
    )
    .map_err(issue_database_error)?;
    Ok(())
}

fn forge_error_code(err: ForgeIssueError) -> &'static str {
    match err {
        ForgeIssueError::Offline => "offline",
        ForgeIssueError::RateLimited => "rate_limited",
        ForgeIssueError::Unauthenticated => "unauthenticated",
        ForgeIssueError::Forbidden => "forbidden",
        ForgeIssueError::NotFound => "not_found",
        ForgeIssueError::Gone => "gone",
        ForgeIssueError::CliMissing => "cli_missing",
        ForgeIssueError::Unparseable => "unparseable",
        ForgeIssueError::CommandFailed => "command_failed",
    }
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
