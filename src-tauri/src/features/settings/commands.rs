use serde::Serialize;
use tauri::{Emitter, State};

use super::service::SettingsService;
use crate::app_state::AppState;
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
pub fn detect_codex_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AgentCommandCheckResult, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::detect_codex_command_in_data_dir(data_dir)
}

#[tauri::command]
pub async fn test_agent_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: TestAgentCommandInput,
) -> Result<AgentCommandCheckResult, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        SettingsService::test_agent_command_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentCommandUnavailable,
            "Agent command probe failed.",
        )
        .with_reason("agentCommandProbeFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub fn list_agent_profiles(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentProfilesInput,
) -> Result<AgentProfileListResponse, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::list_agent_profiles_in_data_dir(data_dir, input)
}

#[tauri::command]
pub async fn save_agent_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveAgentProfileInput,
) -> Result<AgentProfileRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        SettingsService::save_agent_profile_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Settings persistence failed.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub fn save_agent_display_order(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveAgentDisplayOrderInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::save_agent_display_order_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn delete_agent_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteAgentProfileInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::delete_agent_profile_in_data_dir(data_dir, input)
}

/// 预览给定 profile 启动 PTY 时实际带上的 CLI 参数（ADR-0020）。
///
/// 入参：`agentType` + `command` + `mode` + `dangerous`（profile 启动相关字段）。
/// 出参：`Vec<String>`，参数数组（不含命令本身）；Grok 与 `dangerous=false` 返回空；OpenCode dangerous 时含 `--auto`。
#[tauri::command]
pub fn preview_agent_command_args(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PreviewAgentCommandArgsInput,
) -> Result<Vec<String>, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::preview_agent_command_args_in_data_dir(data_dir, input)
}

#[tauri::command]
pub async fn list_project_labels(
    app: tauri::AppHandle,
    input: Option<ListProjectLabelsInput>,
) -> Result<ProjectLabelListResponse, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "设置保存失败。",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        SettingsService::list_project_labels_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "设置查询失败。",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub fn save_project_label(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveProjectLabelInput,
) -> Result<ProjectLabelRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::save_project_label_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn get_project_label_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetProjectLabelDeleteImpactInput,
) -> Result<ProjectLabelDeleteImpact, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::get_project_label_delete_impact_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn delete_project_label(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteProjectLabelInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::delete_project_label_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn list_saved_agent_skills(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListSavedAgentSkillsInput,
) -> Result<SavedAgentSkillListResponse, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::list_saved_agent_skills_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn save_saved_agent_skill(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveSavedAgentSkillInput,
) -> Result<SavedAgentSkillRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::save_saved_agent_skill_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn delete_saved_agent_skill(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteSavedAgentSkillInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::delete_saved_agent_skill_in_data_dir(data_dir, input)
}

#[tauri::command]
pub fn get_user_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<UserProfileRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    super::user_profile::UserProfileService::get_profile_in_data_dir(data_dir)
}

#[tauri::command]
pub fn update_user_profile(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateUserProfileInput,
) -> Result<UserProfileRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    let profile =
        super::user_profile::UserProfileService::update_profile_in_data_dir(data_dir, input)?;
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
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        super::issue_board_stage_settings::get_issue_board_stage_settings_in_data_dir(data_dir)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to load issue board stage settings.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
}

#[tauri::command]
pub async fn update_issue_board_stage_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateIssueBoardStageSettingsInput,
) -> Result<IssueBoardStageSettingsRecord, CommandError> {
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    let project_terminals = state.project_terminals.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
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
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to save issue board stage settings.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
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
) -> Result<std::path::PathBuf, CommandError> {
    prepare_settings_data_dir(app, state)
}

fn prepare_settings_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "设置保存失败。",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "设置保存失败。",
            )
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    Ok(data_dir)
}
