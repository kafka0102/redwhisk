use std::path::Path;

use rusqlite::Connection;

use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(super) fn open_agent_team_database(
    data_dir: impl AsRef<Path>,
) -> Result<Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to run database migrations for agent teams.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    Ok(database)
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
        .map_err(team_database_error)?;
    match action() {
        Ok(value) => {
            connection
                .execute_batch(&format!("RELEASE SAVEPOINT {name};"))
                .map_err(team_database_error)?;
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

pub(super) fn agent_team_not_found(team_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Agent team was not found or has been deleted.",
    )
    .with_reason("agentTeamNotFound")
    .with_detail(ErrorDetail::new("AgentTeam").with_value("teamId", team_id))
}

pub(super) fn team_member_not_found(member_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Team member was not found or has been deleted.",
    )
    .with_reason("teamMemberNotFound")
    .with_detail(ErrorDetail::new("TeamMember").with_value("memberId", member_id))
}

pub(super) fn team_database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to persist or query agent teams.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
