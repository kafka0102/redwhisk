use tauri::{Emitter, State};

use super::commands_guard::{
    cleanup_removed_project_registries, perform_project_removal, reconcile_and_check_running_turn,
    ProjectRemovalAction,
};
use super::service::ProjectService;
use crate::app_state::AppState;
use crate::features::project_terminal::ProjectTerminalService;
use crate::features::settings::agent_skill_commands::trigger_project_skill_refresh;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project::{
    CreateProjectInput, DeleteProjectInput, GetProjectIconInput, OpenProjectInput,
    ProjectIconResponse, ProjectListChangedEvent, ProjectListResponse, ProjectSummary,
    RemoveProjectFromListInput, SetProjectGlobalVisibilityInput, SetProjectPinnedInput,
    UpdateProjectSettingsInput, ValidateProjectRepoPathInput, ValidateProjectRepoPathResponse,
    PROJECT_LIST_CHANGED_EVENT,
};

#[tauri::command]
pub fn create_project(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateProjectInput,
) -> Result<ProjectSummary, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let project = ProjectService::create_project_in_data_dir(data_dir, input)?;
    emit_project_list_changed(&app, project.id, "created");
    trigger_project_skill_refresh(
        app,
        state.agent_skills.clone(),
        project.id,
        std::path::PathBuf::from(&project.repo_path),
    );
    Ok(project)
}

#[tauri::command]
pub async fn list_projects(app: tauri::AppHandle) -> Result<ProjectListResponse, CommandError> {
    let data_dir = project_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        ProjectService::list_projects_in_data_dir(data_dir)
    })
    .await
    .map_err(project_join_error)?
}

#[tauri::command]
pub async fn remove_project_from_list(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RemoveProjectFromListInput,
) -> Result<(), CommandError> {
    run_guarded_project_removal(app, state, input.project_id, ProjectRemovalAction::Remove).await
}

#[tauri::command]
pub async fn delete_project(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteProjectInput,
) -> Result<(), CommandError> {
    run_guarded_project_removal(app, state, input.project_id, ProjectRemovalAction::Delete).await
}

async fn run_guarded_project_removal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
    action: ProjectRemovalAction,
) -> Result<(), CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let reconcile_dir = data_dir.clone();
    let pty_sessions = state.pty_sessions.clone();
    let agent_sessions = state.agent_sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        reconcile_and_check_running_turn(&reconcile_dir, project_id, &pty_sessions, &agent_sessions)
    })
    .await
    .map_err(project_join_error)??;

    state.terminate_project_runtime(project_id);

    tauri::async_runtime::spawn_blocking(move || {
        perform_project_removal(&data_dir, project_id, action)
    })
    .await
    .map_err(project_join_error)??;

    cleanup_removed_project_registries(&state.agent_skills, &state.project_terminals, project_id);
    emit_project_list_changed(&app, project_id, action.event_reason());
    Ok(())
}

#[tauri::command]
pub async fn open_project(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OpenProjectInput,
) -> Result<ProjectSummary, CommandError> {
    let data_dir = project_data_dir(&app)?;
    let restore_data_dir = data_dir.clone();
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    let project = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::open_project_in_data_dir(data_dir, input)
    })
    .await
    .map_err(project_join_error)??;

    // 终端恢复可能包含交互 shell PATH 解析与 PTY 启动（冷启动可达数秒），
    // 不阻塞 open_project 返回，工作台可先渲染。
    let project_id = project.id;
    tauri::async_runtime::spawn(async move {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            ProjectTerminalService::restore_project_terminals_in_data_dir(
                restore_data_dir,
                project_id,
                &project_terminals,
                &pty_sessions,
            )
        })
        .await;
    });

    trigger_project_skill_refresh(
        app,
        state.agent_skills.clone(),
        project.id,
        std::path::PathBuf::from(&project.repo_path),
    );
    Ok(project)
}

#[tauri::command]
pub fn update_project_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateProjectSettingsInput,
) -> Result<ProjectSummary, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let project = ProjectService::update_project_settings_in_data_dir(data_dir, input)?;
    emit_project_list_changed(&app, project.id, "settings_updated");
    Ok(project)
}

#[tauri::command]
pub async fn set_project_global_visibility(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetProjectGlobalVisibilityInput,
) -> Result<ProjectSummary, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let project = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::set_project_global_visibility_in_data_dir(data_dir, input)
    })
    .await
    .map_err(project_join_error)??;
    emit_project_list_changed(&app, project.id, "visibility_updated");
    Ok(project)
}

#[tauri::command]
pub async fn set_project_pinned(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetProjectPinnedInput,
) -> Result<ProjectSummary, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let project = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::set_project_pinned_in_data_dir(data_dir, input)
    })
    .await
    .map_err(project_join_error)??;
    emit_project_list_changed(&app, project.id, "pin_updated");
    Ok(project)
}

pub(crate) fn emit_project_list_changed(app: &tauri::AppHandle, project_id: i64, reason: &str) {
    let _ = app.emit(
        PROJECT_LIST_CHANGED_EVENT,
        ProjectListChangedEvent {
            project_id,
            reason: reason.to_string(),
        },
    );
}

#[tauri::command]
pub async fn inspect_project_forge(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<crate::types::project::ProjectForgeInspection, CommandError> {
    // 变更页和设置页挂载就会调用。gh/glab auth status 打网络且没有超时，
    // 同步 command 会占住主线程，窗口转圈、页面出不来。
    let data_dir = prepare_project_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        ProjectService::inspect_forge_in_data_dir(data_dir, project_id)
    })
    .await
    .map_err(project_join_error)?
}

#[tauri::command]
pub async fn get_project_completion_card(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: i64,
) -> Result<crate::types::project::ProjectCompletionCard, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        ProjectService::get_project_completion_card_in_data_dir(data_dir, project_id)
    })
    .await
    .map_err(project_join_error)?
}

#[tauri::command]
pub async fn get_project_icon(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetProjectIconInput,
) -> Result<ProjectIconResponse, CommandError> {
    let data_dir = prepare_project_data_dir(&app, &state)?;
    let cache = std::sync::Arc::clone(&state.project_icons);
    tauri::async_runtime::spawn_blocking(move || {
        ProjectService::get_project_icon_in_data_dir(data_dir, input.project_id, &cache)
    })
    .await
    .map_err(project_join_error)?
}

#[tauri::command]
pub async fn validate_project_repo_path(
    app: tauri::AppHandle,
    input: ValidateProjectRepoPathInput,
) -> Result<ValidateProjectRepoPathResponse, CommandError> {
    let data_dir = project_data_dir(&app)?;
    let probe_connection = input.probe_connection;
    let repo_path = input.repo_path;
    tauri::async_runtime::spawn_blocking(move || {
        ProjectService::validate_project_repo_path_in_data_dir_with_probe(
            data_dir,
            &repo_path,
            probe_connection,
            None,
        )
    })
    .await
    .map_err(project_join_error)?
}

fn project_data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, CommandError> {
    crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectPersistenceFailed,
            "Project 保存失败。",
        )
        .with_reason("saveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })
}

/// spawn_blocking 任务 Join 失败（panic / 取消）的错误映射。
fn project_join_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectPersistenceFailed,
        "Project 操作失败。",
    )
    .with_reason("joinFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(crate) fn prepare_project_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<std::path::PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectPersistenceFailed,
            "Project 保存失败。",
        )
        .with_reason("saveFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    {
        let mut local_data = state.local_data.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::ProjectPersistenceFailed,
                "Project 保存失败。",
            )
            .with_reason("saveFailed")
        })?;
        local_data
            .initialize(&data_dir)
            .map_err(CommandError::from)?;
    }

    Ok(data_dir)
}
