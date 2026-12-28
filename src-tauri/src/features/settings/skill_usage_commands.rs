use std::path::Path;

use tauri::Emitter;

use crate::db::connection::DatabaseConfig;
use crate::db::skill_usage_repository::SkillUsageRepository;
use crate::logging::CommandResultExt;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::skill_usage::{
    GetSkillUsageRankingInput, SkillUsageRankingResponse, SkillUsageScene, SkillUsageUpdatedEvent,
};

pub const SKILL_USAGE_UPDATED_EVENT: &str = "skill-usage-updated";

pub fn emit_skill_usage_updated(app: &tauri::AppHandle, scene: SkillUsageScene) {
    let _ = app.emit(SKILL_USAGE_UPDATED_EVENT, SkillUsageUpdatedEvent { scene });
}

#[tauri::command]
pub async fn get_skill_usage_ranking(
    app: tauri::AppHandle,
    input: GetSkillUsageRankingInput,
) -> Result<SkillUsageRankingResponse, CommandError> {
    let data_dir =
        crate::local_data_path::redwhisk_data_dir(&app).map_err(skill_usage_query_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_skill_usage_ranking_in_data_dir(&data_dir, input)
    })
    .await
    .map_err(skill_usage_query_error)?
    .log_if_error("get_skill_usage_ranking")
}

pub fn get_skill_usage_ranking_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetSkillUsageRankingInput,
) -> Result<SkillUsageRankingResponse, CommandError> {
    let database = DatabaseConfig::new(&data_dir)
        .open_or_migrate_with(skill_usage_query_error, skill_usage_query_error)?;
    let repo = SkillUsageRepository::new(&database.connection);
    let recent_usage = repo
        .list_usage_stats(input.scene)
        .map_err(skill_usage_query_error)?;
    let team_role_skills = repo
        .list_team_role_skill_rankings()
        .map_err(skill_usage_query_error)?;
    Ok(SkillUsageRankingResponse {
        scene: input.scene,
        recent_usage,
        team_role_skills,
    })
}

fn skill_usage_query_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to load skill usage ranking.",
    )
    .with_reason("skillUsageQueryFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

#[cfg(test)]
#[path = "skill_usage_commands_tests.rs"]
mod tests;
