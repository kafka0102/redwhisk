use std::collections::HashSet;

use rusqlite::Connection;

use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(super) fn dedup_preserving_order(ids: &[i64]) -> Vec<i64> {
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(*id) {
            result.push(*id);
        }
    }
    result
}

pub(super) fn validate_project_label_name(name: &str) -> Result<String, CommandError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Label name is required.",
        )
        .with_reason("labelNameRequired")
        .with_detail(ErrorDetail::new("Field").with_value("name", "name")));
    }

    if trimmed.chars().count() > 15 {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Label name must be at most 15 characters.",
        )
        .with_reason("labelNameTooLong")
        .with_detail(ErrorDetail::new("Field").with_value("name", "name")));
    }

    Ok(trimmed.to_string())
}

pub(super) fn validate_project_label_color(color: &str) -> Result<String, CommandError> {
    let trimmed = color.trim();
    let is_hex = trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed.chars().skip(1).all(|char| char.is_ascii_hexdigit());

    if !is_hex {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Label color must be in #RRGGBB format.",
        )
        .with_reason("labelColorInvalid")
        .with_detail(ErrorDetail::new("Field").with_value("name", "color")));
    }

    Ok(trimmed.to_uppercase())
}

pub(super) fn label_not_found(label_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Label was not found or has been deleted.",
    )
    .with_reason("labelNotFound")
    .with_detail(ErrorDetail::new("ProjectLabel").with_value("labelId", label_id))
}

pub(super) fn label_database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to persist or query project labels.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(super) fn with_savepoint<T, F>(
    connection: &Connection,
    name: &str,
    action: F,
) -> Result<T, CommandError>
where
    F: FnOnce() -> Result<T, CommandError>,
{
    connection
        .execute_batch(&format!("SAVEPOINT {name};"))
        .map_err(label_database_error)?;
    match action() {
        Ok(value) => {
            connection
                .execute_batch(&format!("RELEASE SAVEPOINT {name};"))
                .map_err(label_database_error)?;
            Ok(value)
        }
        Err(error) => {
            let _ = connection.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};"
            ));
            Err(error)
        }
    }
}
