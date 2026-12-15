//! Enqueue write-backs for linked remote issues after a change request merges.

use rusqlite::{params, Connection, OptionalExtension};

use super::writeback_store::apply_change_request_merge_writeback;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(crate) fn write_back_merged_change_request_from_repo(
    connection: &Connection,
    change_request_id: i64,
) -> Result<(), CommandError> {
    if !change_request_is_merged(connection, change_request_id)? {
        return Ok(());
    }
    let mut first_error = None;
    for issue_id in linked_issue_ids(connection, change_request_id)? {
        if let Err(error) = apply_change_request_merge_writeback(connection, issue_id) {
            if first_error.is_none() {
                first_error = Some(error);
            }
        }
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

fn change_request_is_merged(
    connection: &Connection,
    change_request_id: i64,
) -> Result<bool, CommandError> {
    let state = connection
        .query_row(
            "SELECT state FROM change_requests WHERE id = ?1",
            params![change_request_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(persistence)?;
    Ok(state.as_deref() == Some("merged"))
}

fn linked_issue_ids(
    connection: &Connection,
    change_request_id: i64,
) -> Result<Vec<i64>, CommandError> {
    let mut statement = connection
        .prepare(
            "SELECT issues.id
             FROM change_request_issue_links AS links
             JOIN issues ON issues.id = links.issue_id
             WHERE links.change_request_id = ?1 AND issues.del = 0
             ORDER BY links.created_at ASC, issues.id ASC",
        )
        .map_err(persistence)?;
    let ids = statement
        .query_map(params![change_request_id], |row| row.get(0))
        .map_err(persistence)?
        .collect::<Result<Vec<i64>, _>>()
        .map_err(persistence)?;
    Ok(ids)
}

fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to save completion write-back.",
    )
    .with_reason("writebackSaveFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
