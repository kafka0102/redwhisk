use tauri::{Emitter, State};

use super::service::SettingsService;
use crate::app_state::AppState;
use crate::types::agent_profile::{
    AgentCommandCheckResult, AgentProfileListResponse, AgentProfileRecord, AgentScope,
    DeleteAgentProfileInput, ListAgentProfilesInput, PreviewAgentCommandArgsInput,
    SaveAgentDisplayOrderInput, SaveAgentProfileInput, TestAgentCommandInput,
};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_label::{
    DeleteProjectLabelInput, ListProjectLabelsInput, ProjectLabelListResponse, ProjectLabelRecord,
    ProjectLabelScope, SaveProjectLabelInput,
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
    caller_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: SaveAgentProfileInput,
) -> Result<AgentProfileRecord, CommandError> {
    verify_agent_profile_save_scope(&state, caller_window.label(), &input)?;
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
    input: ListProjectLabelsInput,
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
    caller_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: SaveProjectLabelInput,
) -> Result<ProjectLabelRecord, CommandError> {
    verify_project_label_save_scope(&state, caller_window.label(), &input)?;
    let data_dir = prepare_settings_data_dir(&app, &state)?;
    SettingsService::save_project_label_in_data_dir(data_dir, input)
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
    caller_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: SaveSavedAgentSkillInput,
) -> Result<SavedAgentSkillRecord, CommandError> {
    verify_saved_agent_skill_save_scope(&state, caller_window.label(), &input)?;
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

fn verify_agent_profile_save_scope(
    state: &AppState,
    window_label: &str,
    input: &SaveAgentProfileInput,
) -> Result<(), CommandError> {
    if input.scope == AgentScope::Project {
        if let Some(project_id) = input.project_id {
            state.verify_window_project_scope(window_label, project_id)?;
        }
    }
    Ok(())
}

fn verify_saved_agent_skill_save_scope(
    state: &AppState,
    window_label: &str,
    input: &SaveSavedAgentSkillInput,
) -> Result<(), CommandError> {
    if input.scope == AgentSkillScope::Project {
        if let Some(project_id) = input.project_id {
            state.verify_window_project_scope(window_label, project_id)?;
        }
    }
    Ok(())
}

fn verify_project_label_save_scope(
    state: &AppState,
    window_label: &str,
    input: &SaveProjectLabelInput,
) -> Result<(), CommandError> {
    if input.scope == ProjectLabelScope::Project {
        if let Some(project_id) = input.project_id {
            state.verify_window_project_scope(window_label, project_id)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        verify_agent_profile_save_scope, verify_project_label_save_scope,
        verify_saved_agent_skill_save_scope,
    };
    use crate::app_state::AppState;
    use crate::local_data_service::LocalDataService;
    use crate::types::agent_profile::{AgentScope, AgentType, SaveAgentProfileInput};
    use crate::types::agent_skill::AgentSkillScope;
    use crate::types::errors::CommandErrorCode;
    use crate::types::project_label::{ProjectLabelScope, SaveProjectLabelInput};
    use crate::types::saved_agent_skill::SaveSavedAgentSkillInput;
    use crate::types::window_mode::WindowMode;

    fn sample_profile_input(scope: AgentScope, project_id: Option<i64>) -> SaveAgentProfileInput {
        SaveAgentProfileInput {
            id: None,
            name: "Codex".to_string(),
            agent_type: AgentType::Codex,
            command: "codex".to_string(),
            scope,
            project_id,
            mode: "auto".to_string(),
            dangerous: false,
            default_skill: String::new(),
            prompt_template: String::new(),
            display_mode: "json".to_string(),
            enabled: true,
        }
    }

    fn sample_skill_input(
        scope: AgentSkillScope,
        project_id: Option<i64>,
    ) -> SaveSavedAgentSkillInput {
        SaveSavedAgentSkillInput {
            id: None,
            name: "review".to_string(),
            scope,
            project_id,
            skill_paths: Vec::new(),
        }
    }

    fn sample_label_input(
        scope: ProjectLabelScope,
        project_id: Option<i64>,
    ) -> SaveProjectLabelInput {
        SaveProjectLabelInput {
            id: None,
            name: "bug".to_string(),
            scope,
            project_id,
            color: "#ff0000".to_string(),
            workflow_skill: None,
        }
    }

    #[test]
    fn settings_save_scope_allows_global_in_multi_mode_even_without_window_binding() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Multi);
        state.record_project_window(7, "main".to_string());

        verify_agent_profile_save_scope(
            &state,
            "unbound",
            &sample_profile_input(AgentScope::Global, None),
        )
        .expect("global agent profile must not be blocked");
        verify_saved_agent_skill_save_scope(
            &state,
            "unbound",
            &sample_skill_input(AgentSkillScope::Global, None),
        )
        .expect("global saved skill must not be blocked");
        verify_project_label_save_scope(
            &state,
            "unbound",
            &sample_label_input(ProjectLabelScope::Global, None),
        )
        .expect("global label must not be blocked");
    }

    #[test]
    fn settings_save_scope_allows_global_in_multi_mode_even_with_mismatched_project_id() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Multi);
        state.record_project_window(7, "main".to_string());

        for window_label in ["main", "unbound"] {
            verify_agent_profile_save_scope(
                &state,
                window_label,
                &sample_profile_input(AgentScope::Global, Some(9)),
            )
            .expect("global agent profile must bypass project_id scope check");
            verify_saved_agent_skill_save_scope(
                &state,
                window_label,
                &sample_skill_input(AgentSkillScope::Global, Some(9)),
            )
            .expect("global saved skill must bypass project_id scope check");
            verify_project_label_save_scope(
                &state,
                window_label,
                &sample_label_input(ProjectLabelScope::Global, Some(9)),
            )
            .expect("global label must bypass project_id scope check");
        }
    }

    #[test]
    fn settings_save_scope_enforces_project_window_binding_in_multi_mode() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Multi);
        state.record_project_window(7, "main".to_string());

        verify_agent_profile_save_scope(
            &state,
            "main",
            &sample_profile_input(AgentScope::Project, Some(7)),
        )
        .expect("matching project profile allowed");
        let profile_err = verify_agent_profile_save_scope(
            &state,
            "main",
            &sample_profile_input(AgentScope::Project, Some(9)),
        )
        .expect_err("mismatched project profile rejected");
        assert_eq!(profile_err.code, CommandErrorCode::ProjectValidationFailed);
        assert_eq!(
            profile_err.reason.as_deref(),
            Some("projectWindowScopeMismatch")
        );

        let skill_err = verify_saved_agent_skill_save_scope(
            &state,
            "main",
            &sample_skill_input(AgentSkillScope::Project, Some(9)),
        )
        .expect_err("mismatched project skill rejected");
        assert_eq!(
            skill_err.reason.as_deref(),
            Some("projectWindowScopeMismatch")
        );

        let label_err = verify_project_label_save_scope(
            &state,
            "main",
            &sample_label_input(ProjectLabelScope::Project, Some(9)),
        )
        .expect_err("mismatched project label rejected");
        assert_eq!(
            label_err.reason.as_deref(),
            Some("projectWindowScopeMismatch")
        );

        state.set_running_window_mode_on_startup(WindowMode::Single);
        verify_agent_profile_save_scope(
            &state,
            "main",
            &sample_profile_input(AgentScope::Project, Some(9)),
        )
        .expect("single mode allows cross-project profile save");
        verify_saved_agent_skill_save_scope(
            &state,
            "main",
            &sample_skill_input(AgentSkillScope::Project, Some(9)),
        )
        .expect("single mode allows cross-project skill save");
        verify_project_label_save_scope(
            &state,
            "main",
            &sample_label_input(ProjectLabelScope::Project, Some(9)),
        )
        .expect("single mode allows cross-project label save");
    }
}
