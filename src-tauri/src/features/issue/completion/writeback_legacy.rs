use rusqlite::{params, Connection, OptionalExtension};

use crate::db::issue_external_ref_repository::NewIssueExternalRef;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[cfg(test)]
use super::writeback::{
    apply_completion_writeback, error_reason, CompletionForge, CompletionMethod,
    CompletionWriteback, WritebackBook,
};

pub(super) fn ensure_links_backfilled_from_legacy_ref(
    connection: &Connection,
    issue_id: i64,
) -> Result<(), CommandError> {
    let existing = IssueLinkRepository::new(connection)
        .list_for_issue(issue_id)
        .map_err(persistence)?;
    if !existing.is_empty() {
        return Ok(());
    }
    let row: Option<(
        i64,
        String,
        String,
        String,
        String,
        i64,
        String,
        String,
        Option<String>,
        String,
        String,
        i64,
        i64,
        String,
        i64,
        i64,
    )> = connection
        .query_row(
            "SELECT project_id, provider, host, repo, external_id, external_number, external_url,
                    remote_state, remote_author_login, remote_assignees_json, remote_labels_json,
                    remote_updated_at, synced_at, sync_status, remote_closed_while_running, remote_reopened
             FROM issue_external_refs WHERE issue_id = ?1",
            params![issue_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                    r.get(14)?,
                    r.get(15)?,
                ))
            },
        )
        .optional()
        .map_err(persistence)?;
    if let Some((
        project_id,
        provider,
        host,
        repo,
        external_id,
        external_number,
        external_url,
        remote_state,
        author_login,
        assignees_json,
        labels_json,
        remote_updated_at,
        synced_at,
        sync_status,
        closed_while_running,
        reopened,
    )) = row
    {
        IssueLinkRepository::upsert_from_external_ref(
            connection,
            &NewIssueExternalRef {
                issue_id,
                project_id,
                provider: &provider,
                host: &host,
                repo: &repo,
                external_id: &external_id,
                external_number,
                external_url: &external_url,
                remote_state: &remote_state,
                author_login: author_login.as_deref(),
                assignees_json: &assignees_json,
                labels_json: &labels_json,
                remote_updated_at,
                synced_at,
                sync_status: &sync_status,
                remote_closed_while_running: closed_while_running != 0,
                remote_reopened: reopened != 0,
            },
            "origin",
        )
        .map_err(persistence)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn apply_persisted_writeback(
    connection: &Connection,
    forge: &impl CompletionForge,
    issue_id: i64,
    method: CompletionMethod,
    request: &CompletionWriteback,
) -> Result<(), CommandError> {
    let mut book = load_book(connection, issue_id)?;
    let closed_before = book.close_done;
    let result = apply_completion_writeback(forge, &mut book, request);
    if !closed_before
        && book.close_done
        && request.remote_state
            == crate::features::issue::github_issue_mirror::RemoteIssueState::Open
    {
        IssueLinkRepository::mark_remote_closed_dual_write(connection, issue_id)
            .map_err(persistence)?;
    }
    if let Some(url) = book.linked_pull_request.clone() {
        connection
            .execute(
                "INSERT INTO issue_pull_requests (issue_id, url, created_at)
                 VALUES (?1, ?2, CAST(strftime('%s','now') AS INTEGER))
                 ON CONFLICT(issue_id) DO NOTHING",
                params![issue_id, url],
            )
            .map_err(persistence)?;
    }
    save_book(connection, issue_id, method, &book)?;
    result.map_err(|error| {
        CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Completion write-back failed.",
        )
        .with_reason(error_reason(&error))
    })
}

#[cfg(test)]
fn load_book(connection: &Connection, issue_id: i64) -> Result<WritebackBook, CommandError> {
    let row = connection
        .query_row(
            "SELECT close_done, comment_done, error_code
             FROM issue_completion_writebacks WHERE issue_id = ?1",
            params![issue_id],
            |row| {
                Ok(WritebackBook {
                    close_done: row.get::<_, i64>(0)? != 0,
                    comment_done: row.get::<_, i64>(1)? != 0,
                    pending_error: row.get(2)?,
                    linked_pull_request: None,
                })
            },
        )
        .optional()
        .map_err(persistence)?;
    Ok(row.unwrap_or_default())
}

#[cfg(test)]
fn save_book(
    connection: &Connection,
    issue_id: i64,
    method: CompletionMethod,
    book: &WritebackBook,
) -> Result<(), CommandError> {
    connection
        .execute(
            "INSERT INTO issue_completion_writebacks (
                issue_id, completion_method, close_done, comment_done, error_code, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, CAST(strftime('%s','now') AS INTEGER))
             ON CONFLICT(issue_id) DO UPDATE SET
                close_done = excluded.close_done,
                comment_done = excluded.comment_done,
                error_code = excluded.error_code,
                updated_at = excluded.updated_at",
            params![
                issue_id,
                method.as_str(),
                i64::from(book.close_done),
                i64::from(book.comment_done),
                book.pending_error,
            ],
        )
        .map_err(persistence)?;
    Ok(())
}

fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to save completion write-back.",
    )
    .with_reason("writebackSaveFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
