use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::app_preferences_repository::{AppPreferencesRepository, IssueBoardStageFlags};
use crate::db::connection::{
    reclaim_incremental_pages, Database, DatabaseConfig, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};
use crate::db::issue_stage_repository::{IssueStageRepository, MigratedDisabledStageSession};
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::cleanup_backlog_session_storage;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;
use crate::types::issue_board_stage::{
    IssueBoardStageSettingsChangedEvent, IssueBoardStageSettingsRecord,
    UpdateIssueBoardStageSettingsInput,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct UpdateIssueBoardStageSettingsOutcome {
    pub(super) settings: IssueBoardStageSettingsRecord,
    pub(super) migrated_issue_count: i64,
    pub(super) affected_project_ids: Vec<i64>,
    pub(super) cleaned_sessions: Vec<MigratedDisabledStageSession>,
}

pub fn get_issue_board_stage_settings_in_data_dir(
    data_dir: impl AsRef<Path>,
) -> Result<IssueBoardStageSettingsRecord, CommandError> {
    let database = open_issue_board_stage_database(data_dir.as_ref())?;
    let flags = AppPreferencesRepository::new(&database.connection)
        .get_issue_board_stage_flags()
        .map_err(stage_settings_database_error)?;
    let counts = IssueStageRepository::count_optional_stage_issues(&database.connection)
        .map_err(stage_settings_database_error)?;
    Ok(IssueBoardStageSettingsRecord {
        enable_planning_stage: flags.enable_planning_stage,
        enable_blocked_stage: flags.enable_blocked_stage,
        enable_cancelled_stage: flags.enable_cancelled_stage,
        planning_count: counts.planning_count,
        blocked_count: counts.blocked_count,
        cancelled_count: counts.cancelled_count,
    })
}

pub fn update_issue_board_stage_settings_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: UpdateIssueBoardStageSettingsInput,
) -> Result<IssueBoardStageSettingsRecord, CommandError> {
    update_issue_board_stage_settings_with_outcome_in_data_dir(data_dir, input)
        .map(|outcome| outcome.settings)
}

pub(super) fn update_issue_board_stage_settings_with_outcome_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: UpdateIssueBoardStageSettingsInput,
) -> Result<UpdateIssueBoardStageSettingsOutcome, CommandError> {
    let data_dir = data_dir.as_ref();
    let database = open_issue_board_stage_database(data_dir)?;
    let transaction = database
        .connection
        .unchecked_transaction()
        .map_err(stage_settings_database_error)?;

    let current_flags = AppPreferencesRepository::new(&transaction)
        .get_issue_board_stage_flags()
        .map_err(stage_settings_database_error)?;
    let counts = IssueStageRepository::count_optional_stage_issues(&transaction)
        .map_err(stage_settings_database_error)?;

    let disabling_planning = current_flags.enable_planning_stage && !input.enable_planning_stage;
    let disabling_blocked = current_flags.enable_blocked_stage && !input.enable_blocked_stage;
    let pending_planning = if disabling_planning {
        counts.planning_count
    } else {
        0
    };
    let pending_blocked = if disabling_blocked {
        counts.blocked_count
    } else {
        0
    };
    let pending_migration_count = pending_planning + pending_blocked;

    if pending_migration_count > 0 && !input.confirm_migrate_to_backlog {
        return Err(CommandError::new(
            CommandErrorCode::SettingsValidationFailed,
            "Active issues exist in Planning or Blocked and must be confirmed for migration to Backlog.",
        )
        .with_reason("stageMigrationConfirmationRequired")
        .with_detail(
            ErrorDetail::new("StageMigration")
                .with_value("planningCount", pending_planning)
                .with_value("blockedCount", pending_blocked)
                .with_value("totalCount", pending_migration_count),
        ));
    }

    let next_flags = IssueBoardStageFlags {
        enable_planning_stage: input.enable_planning_stage,
        enable_blocked_stage: input.enable_blocked_stage,
        enable_cancelled_stage: input.enable_cancelled_stage,
    };
    AppPreferencesRepository::set_issue_board_stage_flags_in_transaction(&transaction, next_flags)
        .map_err(stage_settings_database_error)?;

    let mut disabled_statuses = Vec::new();
    if disabling_planning {
        disabled_statuses.push(IssueStatus::Planning);
    }
    if disabling_blocked {
        disabled_statuses.push(IssueStatus::Blocked);
    }

    let migration = IssueStageRepository::migrate_disabled_stages_to_backlog_in_transaction(
        &transaction,
        &disabled_statuses,
    )
    .map_err(stage_settings_database_error)?;

    let updated_counts = IssueStageRepository::count_optional_stage_issues(&transaction)
        .map_err(stage_settings_database_error)?;
    transaction
        .commit()
        .map_err(stage_settings_database_error)?;

    if !migration.affected_project_ids.is_empty() {
        let now_ms = current_epoch_millis();
        let project_repo = ProjectRepository::new(&database.connection);
        for &project_id in &migration.affected_project_ids {
            project_repo
                .touch_issue_activity_monotonic(project_id, now_ms)
                .map_err(stage_settings_database_error)?;
        }
    }

    if !migration.cleaned_sessions.is_empty() {
        let session_repo = AgentSessionRepository::new(&database.connection);
        for session in &migration.cleaned_sessions {
            let runtime_log_path = session_repo
                .find_runtime_log_path_for_cleanup(session.session_id)
                .ok()
                .flatten();
            cleanup_backlog_session_storage(
                data_dir,
                session.session_id,
                session.log_path.as_deref(),
                runtime_log_path.as_deref(),
            );
        }
        reclaim_incremental_pages(&database.connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
    }

    let settings = IssueBoardStageSettingsRecord {
        enable_planning_stage: next_flags.enable_planning_stage,
        enable_blocked_stage: next_flags.enable_blocked_stage,
        enable_cancelled_stage: next_flags.enable_cancelled_stage,
        planning_count: updated_counts.planning_count,
        blocked_count: updated_counts.blocked_count,
        cancelled_count: updated_counts.cancelled_count,
    };

    Ok(UpdateIssueBoardStageSettingsOutcome {
        settings,
        migrated_issue_count: migration.migrated_issue_count,
        affected_project_ids: migration.affected_project_ids,
        cleaned_sessions: migration.cleaned_sessions,
    })
}

pub(super) fn build_issue_board_stage_settings_changed_event(
    outcome: &UpdateIssueBoardStageSettingsOutcome,
) -> IssueBoardStageSettingsChangedEvent {
    IssueBoardStageSettingsChangedEvent {
        settings: outcome.settings,
        migrated_issue_count: outcome.migrated_issue_count,
        affected_project_ids: outcome.affected_project_ids.clone(),
    }
}

fn open_issue_board_stage_database(data_dir: &Path) -> Result<Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(stage_settings_database_error)?;
    Ok(database)
}

fn stage_settings_database_error(error: impl ToString) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to save issue board stage settings.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn current_epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
