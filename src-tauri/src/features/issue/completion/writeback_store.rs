//! 把完成写回入队到 `issue_sync_outbox`，并在本地完成提交之后唤醒 Outbox Worker。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::effect_interpreter::EffectContext;
use super::state_machine::CompletionState;
use super::use_case::CompletionFlow;
use super::writeback::CompletionMethod;
#[cfg(test)]
pub(crate) use super::writeback_legacy::apply_persisted_writeback;
use super::writeback_legacy::ensure_links_backfilled_from_legacy_ref;
use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::features::issue::archive::open_issue_database;
use crate::features::issue::link_service::retry_issue_link_outbox_on;
use crate::features::issue::outbox_worker::OutboxWorkerHandle;
use crate::features::issue::time::current_epoch_millis;
use crate::git::change_request::find_open_change_request;
use crate::git::forge::ForgeHost;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_completion::CloseoutAction;
use crate::types::issue_detail::{RetryIssueCompletionWritebackInput, RetryIssueLinkOutboxInput};

impl<'service, 'connection> CompletionFlow<'service, 'connection> {
    pub(crate) fn write_back_completion(
        &self,
        ctx: &EffectContext<'_>,
        state: &CompletionState,
    ) -> Result<(), CommandError> {
        after_local_completion_with_options(
            self.service.issue_repository.connection(),
            ctx.issue.id,
            &ctx.session.working_dir,
            ctx.world.current_branch.as_deref(),
            state.closeout_action,
            false,
        )
    }
}

#[cfg(test)]
pub(crate) fn after_local_completion(
    connection: &Connection,
    issue_id: i64,
    working_dir: &str,
    branch: Option<&str>,
    closeout: Option<CloseoutAction>,
) -> Result<(), CommandError> {
    after_local_completion_with_options(connection, issue_id, working_dir, branch, closeout, true)
}

pub(crate) fn after_local_completion_with_options(
    connection: &Connection,
    issue_id: i64,
    working_dir: &str,
    branch: Option<&str>,
    closeout: Option<CloseoutAction>,
    enqueue_close: bool,
) -> Result<(), CommandError> {
    if !issue_is_completed(connection, issue_id)? {
        return Ok(());
    }
    let Some(project_id) = issue_project_id(connection, issue_id)? else {
        return Ok(());
    };
    ensure_links_backfilled_from_legacy_ref(connection, issue_id)?;
    let links = active_writeback_links(connection, issue_id)?;
    if links.is_empty() {
        return Ok(());
    }
    let method = match closeout {
        Some(CloseoutAction::OpenPullRequest) => CompletionMethod::OpenPullRequest,
        _ => CompletionMethod::MergeToBase,
    };
    if method == CompletionMethod::OpenPullRequest
        && load_pull_request(connection, issue_id)?.is_none()
    {
        if let (Some(branch), Some(primary)) = (
            branch,
            links
                .iter()
                .find(|l| matches!(l.tracker_kind.as_str(), "github" | "gitlab")),
        ) {
            let host = if primary.tracker_kind == "gitlab" {
                ForgeHost::Gitlab
            } else {
                ForgeHost::Github
            };
            if let Some(url) = find_open_change_request(Path::new(working_dir), host, branch)
                .filter(|u| !u.trim().is_empty())
            {
                connection
                    .execute(
                        "INSERT INTO issue_pull_requests (issue_id, url, created_at)
                         VALUES (?1, ?2, CAST(strftime('%s','now') AS INTEGER))
                         ON CONFLICT(issue_id) DO NOTHING",
                        params![issue_id, url],
                    )
                    .map_err(persistence)?;
            }
        }
    }
    let (close_on_complete, _close_on_pr_merge, comment_switch) =
        load_switches(connection, project_id)?;
    let summary = load_summary(connection, issue_id)?;
    enqueue_writeback_for_links(
        connection,
        project_id,
        issue_id,
        &links,
        enqueue_close && method == CompletionMethod::MergeToBase && close_on_complete,
        false,
        comment_switch,
        &summary,
    )
}

pub(crate) fn apply_change_request_merge_writeback(
    connection: &Connection,
    issue_id: i64,
) -> Result<(), CommandError> {
    if !issue_is_completed(connection, issue_id)? {
        return Ok(());
    }
    let Some(project_id) = issue_project_id(connection, issue_id)? else {
        return Ok(());
    };
    ensure_links_backfilled_from_legacy_ref(connection, issue_id)?;
    let links = active_writeback_links(connection, issue_id)?;
    if links.is_empty() {
        return Ok(());
    }
    let (_close_on_complete, close_on_pr_merge, comment_switch) =
        load_switches(connection, project_id)?;
    let summary = load_summary(connection, issue_id)?;
    enqueue_writeback_for_links(
        connection,
        project_id,
        issue_id,
        &links,
        close_on_pr_merge,
        true,
        comment_switch,
        &summary,
    )
}

#[allow(clippy::too_many_arguments)]
fn enqueue_writeback_for_links(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    links: &[IssueLinkRecord],
    project_close_enabled: bool,
    is_pr_merge: bool,
    project_comment_enabled: bool,
    summary: &str,
) -> Result<(), CommandError> {
    let now_ms = current_epoch_millis()?;
    let outbox = IssueOutboxRepository::new(connection);
    let close_idem = format!("completion_close:{issue_id}");
    let comment_idem = format!("completion_summary:{issue_id}");
    let close_payload = serde_json::json!({ "targetState": "closed_completed" }).to_string();
    let has_summary = !summary.trim().is_empty();
    let comment_payload = serde_json::json!({ "body": summary }).to_string();

    for link in links {
        let (allow_close, allow_comment) = resolve_link_writeback_flags(
            connection,
            project_id,
            link,
            project_close_enabled,
            is_pr_merge,
            project_comment_enabled,
        )?;
        let is_closed = is_link_closed(link);
        if allow_close && !is_closed {
            outbox
                .enqueue_idempotent(&NewOutboxItem {
                    issue_id,
                    link_id: link.id,
                    op: "set_state",
                    payload_json: &close_payload,
                    idempotency_key: &close_idem,
                    coalesce_key: None,
                    next_attempt_at: now_ms,
                    now: now_ms,
                })
                .map_err(persistence)?;
        }
        if allow_comment && has_summary {
            outbox
                .enqueue_idempotent(&NewOutboxItem {
                    issue_id,
                    link_id: link.id,
                    op: "post_comment",
                    payload_json: &comment_payload,
                    idempotency_key: &comment_idem,
                    coalesce_key: None,
                    next_attempt_at: now_ms,
                    now: now_ms,
                })
                .map_err(persistence)?;
        }
    }
    Ok(())
}

pub(super) fn is_link_closed(link: &IssueLinkRecord) -> bool {
    matches!(link.remote_lifecycle.as_str(), "closed" | "done")
        || matches!(link.remote_status_raw.as_str(), "closed" | "done")
}

pub(super) fn resolve_link_writeback_flags(
    connection: &Connection,
    project_id: i64,
    link: &IssueLinkRecord,
    project_close_enabled: bool,
    is_pr_merge: bool,
    project_comment_enabled: bool,
) -> Result<(bool, bool), CommandError> {
    if matches!(link.role.as_str(), "origin" | "published") {
        return Ok((project_close_enabled, project_comment_enabled));
    }
    if link.role == "mirror" {
        let row: Option<(i64, i64, i64, i64)> = connection
            .query_row(
                "SELECT enabled, writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment
                 FROM project_issue_sources
                 WHERE project_id = ?1 AND tracker_kind = ?2 AND tracker_instance = ?3 AND scope = ?4",
                params![project_id, link.tracker_kind, link.tracker_instance, link.scope],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(persistence)?;
        if let Some((enabled, close_complete, close_merge, comment)) = row {
            if enabled != 0 {
                let close_flag = if is_pr_merge {
                    close_merge != 0
                } else {
                    close_complete != 0
                };
                return Ok((
                    close_flag && project_close_enabled,
                    comment != 0 && project_comment_enabled,
                ));
            }
        }
    }
    Ok((false, false))
}

pub(crate) fn retry_issue_completion_writeback_in_data_dir(
    data_dir: &Path,
    outbox_worker: &OutboxWorkerHandle,
    input: RetryIssueCompletionWritebackInput,
) -> Result<(), CommandError> {
    let database = open_issue_database(data_dir)?;
    retry_issue_completion_writeback_on(
        &database.connection,
        outbox_worker,
        input.project_id,
        input.issue_id,
    )
}

pub(crate) fn retry_issue_completion_writeback_on(
    connection: &Connection,
    outbox_worker: &OutboxWorkerHandle,
    project_id: i64,
    issue_id: i64,
) -> Result<(), CommandError> {
    retry_issue_link_outbox_on(
        connection,
        outbox_worker,
        RetryIssueLinkOutboxInput {
            project_id,
            issue_id,
            link_id: None,
        },
    )
    .map(|_| ())
}

pub(crate) fn detail_writeback(
    connection: &Connection,
    issue_id: i64,
) -> Result<(bool, Option<String>), CommandError> {
    let close_key = format!("completion_close:{issue_id}");
    let comment_key = format!("completion_summary:{issue_id}");
    let mut stmt = connection
        .prepare(
            "SELECT status, last_error
             FROM issue_sync_outbox
             WHERE issue_id = ?1 AND idempotency_key IN (?2, ?3)
               AND status IN ('pending', 'sending', 'failed', 'dead', 'paused_read_only')
             ORDER BY id DESC",
        )
        .map_err(persistence)?;
    let rows = stmt
        .query_map(params![issue_id, close_key, comment_key], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(persistence)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(persistence)?;

    if !rows.is_empty() {
        if let Some((_, last_err)) = rows
            .iter()
            .find(|(status, _)| matches!(status.as_str(), "failed" | "dead" | "paused_read_only"))
        {
            let code = map_outbox_error_to_writeback_reason(last_err.as_deref());
            return Ok((true, Some(code.to_string())));
        }
        return Ok((true, None));
    }

    let legacy_error = connection
        .query_row(
            "SELECT error_code FROM issue_completion_writebacks WHERE issue_id = ?1",
            params![issue_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(persistence)?
        .flatten();
    Ok((legacy_error.is_some(), legacy_error))
}

fn map_outbox_error_to_writeback_reason(last_error: Option<&str>) -> &'static str {
    match last_error {
        Some("unauthenticated") => "writebackUnauthenticated",
        Some("forbidden" | "read_only_capability") => "writebackForbidden",
        Some("offline") => "writebackOffline",
        Some("writebackUnauthenticated") => "writebackUnauthenticated",
        Some("writebackForbidden") => "writebackForbidden",
        Some("writebackOffline") => "writebackOffline",
        _ => "writebackUnavailable",
    }
}

pub(super) fn active_writeback_links(
    connection: &Connection,
    issue_id: i64,
) -> Result<Vec<IssueLinkRecord>, CommandError> {
    let all = IssueLinkRepository::new(connection)
        .list_for_issue(issue_id)
        .map_err(persistence)?;
    Ok(all
        .into_iter()
        .filter(|l| !matches!(l.sync_status.as_str(), "kept_local" | "unlinked"))
        .collect())
}

fn issue_project_id(connection: &Connection, issue_id: i64) -> Result<Option<i64>, CommandError> {
    connection
        .query_row(
            "SELECT project_id FROM issues WHERE id = ?1 AND del = 0",
            params![issue_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(persistence)
}

fn issue_is_completed(connection: &Connection, issue_id: i64) -> Result<bool, CommandError> {
    let status = connection
        .query_row(
            "SELECT status FROM issues WHERE id = ?1",
            params![issue_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(persistence)?;
    Ok(status.as_deref() == Some("completed"))
}

pub(super) fn load_switches(
    connection: &Connection,
    project_id: i64,
) -> Result<(bool, bool, bool), CommandError> {
    connection
        .query_row(
            // allow-removed-projects: 完成写回按显式 project_id 读取项目写回开关
            "SELECT issue_writeback_close_on_complete, issue_writeback_close_on_pr_merge, issue_writeback_comment
             FROM projects WHERE id = ?1",
            params![project_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)? != 0,
                    row.get::<_, i64>(1)? != 0,
                    row.get::<_, i64>(2)? != 0,
                ))
            },
        )
        .map_err(persistence)
}

pub(crate) fn load_summary(connection: &Connection, issue_id: i64) -> Result<String, CommandError> {
    let body = connection
        .query_row(
            "SELECT body FROM issue_comments
             WHERE issue_id = ?1 AND (kind IN ('delivery', 'progress') OR linked_session_id IS NOT NULL)
             ORDER BY id DESC LIMIT 1",
            params![issue_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(persistence)?;
    Ok(body.unwrap_or_default())
}

fn load_pull_request(
    connection: &Connection,
    issue_id: i64,
) -> Result<Option<String>, CommandError> {
    connection
        .query_row(
            "SELECT url FROM issue_pull_requests WHERE issue_id = ?1",
            params![issue_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(persistence)
}

fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to save completion write-back.",
    )
    .with_reason("writebackSaveFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
