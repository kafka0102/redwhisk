use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_external_ref_repository::NewIssueExternalRef;
use crate::types::issue::IssueStatus;

use super::port::RemoteIssue;

pub(in crate::features::issue) struct StatusDecision {
    pub(in crate::features::issue) next: IssueStatus,
    pub(in crate::features::issue) write_action: bool,
    pub(in crate::features::issue) remote_closed_while_running: bool,
    pub(in crate::features::issue) remote_reopened: bool,
}

pub(super) fn pending_watermark(prev_updated_at: Option<i64>, target_updated_at: i64) -> i64 {
    match prev_updated_at {
        Some(prev) => prev,
        None => {
            if target_updated_at == 0 {
                -1
            } else {
                0
            }
        }
    }
}

pub(super) fn previously_remote_closed(
    connection: &Connection,
    issue_id: i64,
) -> rusqlite::Result<bool> {
    let state = connection
        .query_row(
            "SELECT remote_state FROM issue_external_refs WHERE issue_id = ?1",
            params![issue_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(state.as_deref() == Some("closed"))
}

pub(in crate::features::issue) fn decide(
    local: IssueStatus,
    remote_open: bool,
    has_session: bool,
    previously_closed: bool,
) -> StatusDecision {
    if remote_open {
        if local == IssueStatus::Completed && !has_session && previously_closed {
            return StatusDecision {
                next: IssueStatus::Backlog,
                write_action: true,
                remote_closed_while_running: false,
                remote_reopened: false,
            };
        }
        if local == IssueStatus::Completed && has_session {
            return StatusDecision {
                next: IssueStatus::Completed,
                write_action: false,
                remote_closed_while_running: false,
                remote_reopened: true,
            };
        }
        return StatusDecision {
            next: local,
            write_action: false,
            remote_closed_while_running: false,
            remote_reopened: false,
        };
    }
    match local {
        IssueStatus::Planning
        | IssueStatus::Backlog
        | IssueStatus::Review
        | IssueStatus::Blocked => StatusDecision {
            next: IssueStatus::Completed,
            write_action: true,
            remote_closed_while_running: false,
            remote_reopened: false,
        },
        IssueStatus::Running => StatusDecision {
            next: IssueStatus::Running,
            write_action: false,
            remote_closed_while_running: true,
            remote_reopened: false,
        },
        IssueStatus::Completed | IssueStatus::Cancelled => StatusDecision {
            next: local,
            write_action: false,
            remote_closed_while_running: false,
            remote_reopened: false,
        },
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn ref_row<'value>(
    issue_id: i64,
    project_id: i64,
    provider: &'value str,
    host: &'value str,
    repo: &'value str,
    remote: &'value RemoteIssue,
    remote_updated_at: i64,
    now_ms: i64,
    sync_status: &'value str,
    decision: &StatusDecision,
    assignees_json: &'value str,
    labels_json: &'value str,
) -> NewIssueExternalRef<'value> {
    NewIssueExternalRef {
        issue_id,
        project_id,
        provider,
        host,
        repo,
        external_id: &remote.external_id,
        external_number: remote.number,
        external_url: &remote.url,
        remote_state: remote.state.as_str(),
        author_login: remote.author_login.as_deref(),
        assignees_json,
        labels_json,
        remote_updated_at,
        synced_at: now_ms,
        sync_status,
        remote_closed_while_running: decision.remote_closed_while_running,
        remote_reopened: decision.remote_reopened,
    }
}

pub(in crate::features::issue) fn json_list(values: &[String]) -> String {
    serde_json::to_string(values).unwrap_or_else(|_| "[]".to_string())
}

/// 解析远端镜像初次导入时的 `(created_at, updated_at)`：
/// - `created_at` 优先取 `remote.created_at > 0`，缺失时依次回退 `remote.updated_at > 0` 与 `now_ms`；
/// - `updated_at`（同时作为初始 `status_changed_at`）优先取 `remote.updated_at > 0`（且不早于 `created_at`），缺失时回退 `created_at`。
pub(in crate::features::issue) fn resolve_remote_import_timestamps(
    remote: &RemoteIssue,
    now_ms: i64,
) -> (i64, i64) {
    let created_at = if remote.created_at > 0 {
        remote.created_at
    } else if remote.updated_at > 0 {
        remote.updated_at
    } else {
        now_ms
    };
    let updated_at = if remote.updated_at > 0 {
        remote.updated_at.max(created_at)
    } else {
        created_at
    };
    (created_at, updated_at)
}
