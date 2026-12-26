use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::Serialize;
use tauri::{Emitter, State};

use super::service::SettingsService;
use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::agent_profile::{
    AgentCommandCheckResult, AgentProfileListResponse, AgentProfileRecord, DeleteAgentProfileInput,
    ListAgentProfilesInput, PreviewAgentCommandArgsInput, SaveAgentDisplayOrderInput,
    SaveAgentProfileInput, TestAgentCommandInput,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_board_stage::{
    IssueBoardStageSettingsRecord, UpdateIssueBoardStageSettingsInput,
    ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT,
};
use crate::types::project_label::{
    DeleteProjectLabelInput, GetProjectLabelDeleteImpactInput, ListProjectLabelsInput,
    ProjectLabelDeleteImpact, ProjectLabelListResponse, ProjectLabelRecord, SaveProjectLabelInput,
};
use crate::types::saved_agent_skill::{
    DeleteSavedAgentSkillInput, ListSavedAgentSkillsInput, SaveSavedAgentSkillInput,
    SavedAgentSkillListResponse, SavedAgentSkillRecord,
};
use crate::types::user_profile::{
    UpdateUserProfileInput, UserProfileRecord, USER_PROFILE_CHANGED_EVENT,
};

#[tauri::command]
pub async fn detect_codex_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AgentCommandCheckResult, CommandError> {
    run_settings_blocking_with_error(
        &app,
        &state,
        CommandErrorCode::AgentCommandUnavailable,
        Some("agentCommandProbeFailed"),
        "Agent command probe failed.",
        SettingsService::detect_codex_command_in_data_dir,
    )
    .await
}

#[tauri::command]
pub async fn test_agent_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: TestAgentCommandInput,
) -> Result<AgentCommandCheckResult, CommandError> {
    run_settings_blocking_with_error(
        &app,
        &state,
        CommandErrorCode::AgentCommandUnavailable,
        Some("agentCommandProbeFailed"),
        "Agent command probe failed.",
        move |data_dir| SettingsService::test_agent_command_in_data_dir(data_dir, input),
    )
    .await
}

#[tauri::command]
pub async fn list_agent_profiles(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentProfilesInput,
) -> Result<AgentProfileListResponse, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::list_agent_profiles_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn save_agent_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveAgentProfileInput,
) -> Result<AgentProfileRecord, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::save_agent_profile_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn save_agent_display_order(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveAgentDisplayOrderInput,
) -> Result<(), CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::save_agent_display_order_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn delete_agent_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteAgentProfileInput,
) -> Result<(), CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::delete_agent_profile_in_data_dir(data_dir, input)
    })
    .await
}

/// 预览给定 profile 启动 PTY 时实际带上的 CLI 参数（ADR-0020）。
///
/// 入参：`agentType` + `command` + `mode` + `dangerous`（profile 启动相关字段）。
/// 出参：`Vec<String>`，参数数组（不含命令本身）；Grok 与 `dangerous=false` 返回空；OpenCode dangerous 时含 `--auto`。
#[tauri::command]
pub async fn preview_agent_command_args(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PreviewAgentCommandArgsInput,
) -> Result<Vec<String>, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::preview_agent_command_args_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn list_project_labels(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: Option<ListProjectLabelsInput>,
) -> Result<ProjectLabelListResponse, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::list_project_labels_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn save_project_label(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveProjectLabelInput,
) -> Result<ProjectLabelRecord, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::save_project_label_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn get_project_label_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetProjectLabelDeleteImpactInput,
) -> Result<ProjectLabelDeleteImpact, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::get_project_label_delete_impact_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn delete_project_label(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteProjectLabelInput,
) -> Result<(), CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::delete_project_label_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn list_saved_agent_skills(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListSavedAgentSkillsInput,
) -> Result<SavedAgentSkillListResponse, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::list_saved_agent_skills_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn save_saved_agent_skill(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveSavedAgentSkillInput,
) -> Result<SavedAgentSkillRecord, CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::save_saved_agent_skill_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn delete_saved_agent_skill(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteSavedAgentSkillInput,
) -> Result<(), CommandError> {
    run_settings_blocking(&app, &state, move |data_dir| {
        SettingsService::delete_saved_agent_skill_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn get_user_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<UserProfileRecord, CommandError> {
    run_settings_blocking(
        &app,
        &state,
        super::user_profile::UserProfileService::get_profile_in_data_dir,
    )
    .await
}

#[tauri::command]
pub async fn update_user_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateUserProfileInput,
) -> Result<UserProfileRecord, CommandError> {
    let profile = run_settings_blocking(&app, &state, move |data_dir| {
        super::user_profile::UserProfileService::update_profile_in_data_dir(data_dir, input)
    })
    .await?;
    emit_user_profile_changed(&app, &profile);
    Ok(profile)
}

fn emit_user_profile_changed(app: &tauri::AppHandle, profile: &UserProfileRecord) {
    let event = super::user_profile::build_user_profile_changed_event(profile);
    let _ = app.emit(USER_PROFILE_CHANGED_EVENT, event);
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueBoardStageAgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

#[tauri::command]
pub async fn get_issue_board_stage_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<IssueBoardStageSettingsRecord, CommandError> {
    run_settings_blocking(
        &app,
        &state,
        super::issue_board_stage_settings::get_issue_board_stage_settings_in_data_dir,
    )
    .await
}

#[tauri::command]
pub async fn update_issue_board_stage_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateIssueBoardStageSettingsInput,
) -> Result<IssueBoardStageSettingsRecord, CommandError> {
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let app_handle = app.clone();
    run_settings_blocking(&app, &state, move |data_dir| {
        let outcome =
            super::issue_board_stage_settings::update_issue_board_stage_settings_with_outcome_in_data_dir(
                data_dir, input,
            )?;

        for session in &outcome.cleaned_sessions {
            crate::features::issue::shutdown_runtime_session(
                &pty_sessions,
                &agent_sessions,
                &project_terminals,
                session.session_id,
            );
            let reason = if session.was_running {
                "session_closed"
            } else {
                "session_updated"
            };
            emit_issue_board_stage_agent_session_list_changed(
                &app_handle,
                session.project_id,
                session.session_id,
                reason,
            );
        }

        for &project_id in &outcome.affected_project_ids {
            crate::features::project::commands::emit_project_list_changed(
                &app_handle,
                project_id,
                "issue_activity",
            );
        }

        let event =
            super::issue_board_stage_settings::build_issue_board_stage_settings_changed_event(
                &outcome,
            );
        emit_issue_board_stage_settings_changed(&app_handle, &event);

        Ok(outcome.settings)
    })
    .await
}

fn emit_issue_board_stage_agent_session_list_changed(
    app: &tauri::AppHandle,
    project_id: i64,
    session_id: i64,
    reason: &'static str,
) {
    let _ = app.emit(
        "agent-session-list-changed",
        IssueBoardStageAgentSessionListChangedPayload {
            project_id,
            session_id: Some(session_id),
            reason,
        },
    );
}

fn emit_issue_board_stage_settings_changed(
    app: &tauri::AppHandle,
    event: &crate::types::issue_board_stage::IssueBoardStageSettingsChangedEvent,
) {
    let _ = app.emit(ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT, event);
}

pub(crate) fn prepare_settings_data_dir_for_hooks(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<PathBuf, CommandError> {
    let data_dir = resolve_settings_data_dir(app)?;
    initialize_shared_local_data(&state.local_data, &data_dir, || {
        settings_command_error(
            CommandErrorCode::SettingsPersistenceFailed,
            None,
            "Settings persistence failed.",
            "local_data mutex poisoned",
        )
    })?;
    Ok(data_dir)
}

fn resolve_settings_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        settings_command_error(
            CommandErrorCode::SettingsPersistenceFailed,
            None,
            "Settings persistence failed.",
            error.to_string(),
        )
    })
}

fn settings_command_error(
    code: CommandErrorCode,
    reason: Option<&'static str>,
    message: &'static str,
    cause: impl Into<String>,
) -> CommandError {
    let mut err = CommandError::new(code, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()));
    if let Some(reason) = reason {
        err = err.with_reason(reason);
    }
    err
}

async fn run_settings_blocking<T, F>(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    run_settings_blocking_with_error(
        app,
        state,
        CommandErrorCode::SettingsPersistenceFailed,
        None,
        "Settings persistence failed.",
        task,
    )
    .await
}

async fn run_settings_blocking_with_error<T, F>(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    join_code: CommandErrorCode,
    join_reason: Option<&'static str>,
    join_message: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    let data_dir = resolve_settings_data_dir(app)?;
    run_settings_blocking_in_data_dir(
        state.local_data.clone(),
        data_dir,
        join_code,
        join_reason,
        join_message,
        task,
    )
    .await
}

pub(super) async fn run_settings_blocking_in_data_dir<T, F>(
    local_data: Arc<RwLock<LocalDataService>>,
    data_dir: PathBuf,
    join_code: CommandErrorCode,
    join_reason: Option<&'static str>,
    join_message: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    let lock_code = join_code.clone();
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, || {
            settings_command_error(
                lock_code,
                join_reason,
                join_message,
                "local_data mutex poisoned",
            )
        })?;
        task(data_dir)
    })
    .await
    .map_err(|error| {
        settings_command_error(join_code, join_reason, join_message, error.to_string())
    })?
}

#[cfg(test)]
#[path = "commands_async_tests.rs"]
mod tests;
