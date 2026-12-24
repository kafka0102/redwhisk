use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_from_str, issue_status_to_str, IssueStatus};

use super::port::{RemoteIssue, RemoteIssueState};
use super::sync_decision::{
    decide, json_list, pending_watermark, previously_remote_closed, ref_row,
    resolve_remote_import_timestamps,
};

struct RemoteRepoCtx<'a> {
    project_id: i64,
    provider: &'a str,
    host: &'a str,
    repo: &'a str,
}

pub(in crate::features::issue) fn apply_remote(
    connection: &Connection,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    remote: &RemoteIssue,
    now_ms: i64,
) -> Result<Option<i64>, CommandError> {
    let ctx = RemoteRepoCtx {
        project_id,
        provider,
        host,
        repo,
    };
    let refs = IssueExternalRefRepository::new(connection);
    let existing = refs
        .find_by_external_id(provider, host, &remote.external_id)
        .map_err(persistence)?
        .or(refs
            .find_by_external_number(project_id, provider, host, repo, remote.number)
            .map_err(persistence)?);
    if let Some(issue_id) = existing {
        if super::super::unavailable_recovery::sync_skips_issue(connection, issue_id)
            .map_err(persistence)?
        {
            return Ok(None);
        }
    }
    if remote.title.trim().is_empty() {
        if let Some(issue_id) = existing {
            refs.mark_ref_error(issue_id).map_err(persistence)?;
        }
        return Ok(None);
    }
    if let Some(issue_id) = existing {
        let prev_updated_at: Option<i64> = connection
            .query_row(
                "SELECT remote_updated_at FROM issue_external_refs WHERE issue_id = ?1",
                params![issue_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(persistence)?;
        let needs_timeline = prev_updated_at != Some(remote.updated_at);
        let staged_updated_at = if needs_timeline {
            pending_watermark(prev_updated_at, remote.updated_at)
        } else {
            remote.updated_at
        };
        let applied = update_existing(
            connection,
            &ctx,
            issue_id,
            remote,
            staged_updated_at,
            now_ms,
        )?;
        Ok((applied && needs_timeline).then_some(issue_id))
    } else {
        let issue_id = insert_new(connection, &ctx, remote, now_ms)?;
        Ok(Some(issue_id))
    }
}

fn insert_new(
    connection: &Connection,
    ctx: &RemoteRepoCtx<'_>,
    remote: &RemoteIssue,
    now_ms: i64,
) -> Result<i64, CommandError> {
    let decision = decide(
        IssueStatus::Backlog,
        remote.state == RemoteIssueState::Open,
        false,
        false,
    );
    let (created_at, updated_at) = resolve_remote_import_timestamps(remote, now_ms);
    let staged_updated_at = pending_watermark(None, remote.updated_at);
    let tx = connection.unchecked_transaction().map_err(persistence)?;
    let issue_id = IssueStageRepository::insert_remote_mirror_in_transaction(
        &tx,
        ctx.project_id,
        remote.title.trim(),
        &remote.body,
        decision.next,
        created_at,
        updated_at,
    )
    .map_err(persistence)?;
    let refs = IssueExternalRefRepository::new(connection);
    let labels_json = json_list(&remote.labels);
    let (scheme, resolved_host) =
        crate::features::issue::remote_avatar_url::scheme_and_host(&remote.url, ctx.host);
    let assignees_json = super::assignee::assignees_json(remote, &scheme, &resolved_host);
    refs.insert_ref(&ref_row(
        issue_id,
        ctx.project_id,
        ctx.provider,
        ctx.host,
        ctx.repo,
        remote,
        staged_updated_at,
        now_ms,
        "synced",
        &decision,
        &assignees_json,
        &labels_json,
    ))
    .map_err(persistence)?;
    tx.commit().map_err(persistence)?;
    Ok(issue_id)
}

fn update_existing(
    connection: &Connection,
    ctx: &RemoteRepoCtx<'_>,
    issue_id: i64,
    remote: &RemoteIssue,
    staged_updated_at: i64,
    now_ms: i64,
) -> Result<bool, CommandError> {
    let refs = IssueExternalRefRepository::new(connection);
    let Some(identity) = refs.issue_identity(issue_id).map_err(persistence)? else {
        return Ok(false);
    };
    if identity.deleted {
        return Ok(false);
    }
    let local = issue_status_from_str(&identity.status).map_err(persistence)?;
    let has_session = refs
        .linked_session_count(ctx.project_id, issue_id)
        .map_err(persistence)?
        > 0;
    let previously_closed = previously_remote_closed(connection, issue_id).map_err(persistence)?;
    let decision = decide(
        local,
        remote.state == RemoteIssueState::Open,
        has_session,
        previously_closed,
    );
    let tx = connection.unchecked_transaction().map_err(persistence)?;
    refs.update_visible_text(issue_id, remote.title.trim(), &remote.body)
        .map_err(persistence)?;
    refs.sync_remote_created_at(issue_id, remote.created_at)
        .map_err(persistence)?;
    if decision.next != local {
        IssueRepository::update_status_in_transaction(&tx, ctx.project_id, issue_id, decision.next)
            .map_err(persistence)?;
    }
    if decision.write_action {
        refs.insert_remote_status_action(
            issue_id,
            issue_status_to_str(&local),
            issue_status_to_str(&decision.next),
            now_ms,
        )
        .map_err(persistence)?;
    }
    let labels_json = json_list(&remote.labels);
    let (scheme, resolved_host) =
        crate::features::issue::remote_avatar_url::scheme_and_host(&remote.url, ctx.host);
    let assignees_json = super::assignee::assignees_json(remote, &scheme, &resolved_host);
    refs.update_ref(&ref_row(
        issue_id,
        ctx.project_id,
        ctx.provider,
        ctx.host,
        ctx.repo,
        remote,
        staged_updated_at,
        now_ms,
        "synced",
        &decision,
        &assignees_json,
        &labels_json,
    ))
    .map_err(persistence)?;
    tx.commit().map_err(persistence)?;
    Ok(true)
}

pub(super) fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to sync GitHub issues.",
    )
    .with_reason("syncFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
