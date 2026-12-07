use tauri::{Emitter, Manager, State};

use super::commands_guard::{
    ensure_project_window_not_open, perform_project_removal, reconcile_and_check_running_turn,
    ProjectRemovalAction,
};
use super::service::ProjectService;
use crate::app_state::AppState;
use crate::features::project_terminal::ProjectTerminalService;
use crate::features::settings::agent_skill_commands::trigger_project_skill_refresh;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project::{
    CreateProjectInput, DeleteProjectInput, GetProjectIconInput, OpenProjectInput,
    OpenProjectWindowResponse, ProjectIconResponse, ProjectListChangedEvent, ProjectListResponse,
    ProjectSummary, RemoveProjectFromListInput, SetProjectGlobalVisibilityInput,
    SetProjectPinnedInput, UpdateProjectSettingsInput, ValidateProjectRepoPathInput,
    ValidateProjectRepoPathResponse, PROJECT_LIST_CHANGED_EVENT,
};
use crate::types::window_mode::WindowMode;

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
pub async fn list_projects(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ProjectListResponse, CommandError> {
    let data_dir = project_data_dir(&app)?;
    let mut response = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::list_projects_in_data_dir(data_dir)
    })
    .await
    .map_err(project_join_error)??;

    for project in &mut response.projects {
        project.has_open_window = project_has_live_window(&app, &state, project.id);
    }

    Ok(response)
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
    ensure_project_window_not_open(&state, project_id, || {
        project_has_live_window(&app, &state, project_id)
    })?;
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

    state.forget_project_window(project_id);
    emit_project_list_changed(&app, project_id, action.event_reason());
    Ok(())
}

#[tauri::command]
pub async fn open_project(
    app: tauri::AppHandle,
    caller_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: OpenProjectInput,
) -> Result<ProjectSummary, CommandError> {
    let window_label = caller_window.label().to_string();
    let data_dir = project_data_dir(&app)?;
    let restore_data_dir = data_dir.clone();
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    let project = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::open_project_in_data_dir(data_dir, input)
    })
    .await
    .map_err(project_join_error)??;

    // 登记该项目当前显示在调用方窗口，切换菜单据此去重聚焦（含 main 原地占用的情况）。
    // 同一窗口换项目时，多窗口下若被顶掉的旧项目已不显示在任何存活窗口，则终止其运行态；
    // 单窗口下保留其它项目后台运行态。
    for (displaced_project_id, terminated_count) in record_opened_project_and_cleanup_displaced(
        &state,
        project.id,
        window_label,
        |displaced_id| project_has_live_window(&app, &state, displaced_id),
    ) {
        crate::logging::info_kv(
            "terminate_displaced_project_runtime",
            "project runtime terminated after window switched away",
            &[
                ("projectId", &displaced_project_id.to_string()),
                ("terminatedSessions", &terminated_count.to_string()),
            ],
        );
    }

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
    caller_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: UpdateProjectSettingsInput,
) -> Result<ProjectSummary, CommandError> {
    state.verify_window_project_scope(caller_window.label(), input.project_id)?;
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

#[tauri::command]
pub async fn open_project_window(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OpenProjectInput,
) -> Result<OpenProjectWindowResponse, CommandError> {
    let project_id = input.project_id;

    // 已打开则聚焦：优先查窗口归属映射（覆盖项目被 main 原地占用的情况），再兜底 project-{id} label。
    if let Some(label) = state.find_project_window(project_id) {
        if let Some(existing_window) = app.get_webview_window(&label) {
            focus_existing_window(&existing_window, project_id)?;
            return Ok(OpenProjectWindowResponse {
                project_id,
                window_label: label,
            });
        }
        state.forget_project_window(project_id);
    }
    let fallback_label = format!("project-{}", project_id);
    if let Some(existing_window) = app.get_webview_window(&fallback_label) {
        focus_existing_window(&existing_window, project_id)?;
        state.record_project_window(project_id, fallback_label.clone());
        return Ok(OpenProjectWindowResponse {
            project_id,
            window_label: fallback_label,
        });
    }

    // 轻量打开：仅取项目记录用于窗口标题，不做恢复终端 / worktree 探测 / 更新 last_opened
    // ——这些由新窗口启动后的 open_project 完成并登记其窗口归属，避免一次切换跑两遍重活。
    let data_dir = project_data_dir(&app)?;
    let project = tauri::async_runtime::spawn_blocking(move || {
        ProjectService::project_for_window_in_data_dir(data_dir, input)
    })
    .await
    .map_err(project_join_error)??;

    let window_label = format!("project-{}", project.id);
    tauri::WebviewWindowBuilder::new(
        &app,
        window_label.clone(),
        tauri::WebviewUrl::App(format!("index.html?projectId={}", project.id).into()),
    )
    .title(format!("RedWhisk - {}", project.name))
    .inner_size(800.0, 600.0)
    .title_bar_style(tauri::TitleBarStyle::Overlay)
    .hidden_title(true)
    .traffic_light_position(tauri::LogicalPosition::new(16.0, 22.0))
    .build()
    .map_err(|error| {
        project_window_error(project.id, "Project 窗口打开失败。", error.to_string())
            .with_reason("windowOpenFailed")
    })?;

    state.record_project_window(project.id, window_label.clone());
    Ok(OpenProjectWindowResponse {
        project_id: project.id,
        window_label,
    })
}

fn project_has_live_window(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    project_id: i64,
) -> bool {
    if let Some(label) = state.find_project_window(project_id) {
        if app.get_webview_window(&label).is_some() {
            return true;
        }
        state.forget_project_window(project_id);
    }

    let fallback_label = format!("project-{}", project_id);
    if app.get_webview_window(&fallback_label).is_some() {
        state.record_project_window(project_id, fallback_label);
        return true;
    }

    false
}

fn focus_existing_window(
    window: &tauri::WebviewWindow,
    project_id: i64,
) -> Result<(), CommandError> {
    window.show().map_err(|error| {
        project_window_error(project_id, "Project 窗口显示失败。", error.to_string())
            .with_reason("windowShowFailed")
    })?;
    window.set_focus().map_err(|error| {
        project_window_error(project_id, "Project 窗口聚焦失败。", error.to_string())
            .with_reason("windowFocusFailed")
    })?;
    Ok(())
}

fn project_window_error(project_id: i64, message: &str, cause: String) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause))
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

fn record_opened_project_and_cleanup_displaced<F>(
    state: &AppState,
    project_id: i64,
    window_label: String,
    mut has_live_window: F,
) -> Vec<(i64, usize)>
where
    F: FnMut(i64) -> bool,
{
    let displaced = state.record_project_window(project_id, window_label);
    if state.running_window_mode() == WindowMode::Single {
        return Vec::new();
    }
    let mut terminated_projects = Vec::new();
    for displaced_project_id in displaced {
        if has_live_window(displaced_project_id) {
            continue;
        }
        let terminated = state.terminate_project_runtime(displaced_project_id);
        if !terminated.is_empty() {
            terminated_projects.push((displaced_project_id, terminated.len()));
        }
    }
    terminated_projects
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::record_opened_project_and_cleanup_displaced;
    use crate::agent::session_handle::AgentSessionHandle;
    use crate::agent::session_registry::test_support::RecordingStubHandle;
    use crate::app_state::AppState;
    use crate::local_data_service::LocalDataService;
    use crate::types::window_mode::WindowMode;

    #[test]
    fn open_project_preserves_displaced_runtime_in_single_window_mode() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Single);
        state.record_project_window(7, "main".to_string());
        let handle = Arc::new(RecordingStubHandle::new());
        state
            .agent_sessions
            .register(7, 11, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

        let terminated =
            record_opened_project_and_cleanup_displaced(&state, 9, "main".to_string(), |_| false);

        assert!(terminated.is_empty());
        assert_eq!(handle.shutdown_count(), 0);
        assert!(state.agent_sessions.contains(11));
    }

    #[test]
    fn open_project_terminates_displaced_runtime_in_multi_window_mode() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Multi);
        state.record_project_window(7, "main".to_string());
        let handle = Arc::new(RecordingStubHandle::new());
        state
            .agent_sessions
            .register(7, 11, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

        let terminated =
            record_opened_project_and_cleanup_displaced(&state, 9, "main".to_string(), |_| false);

        assert_eq!(terminated, vec![(7, 1)]);
        assert_eq!(handle.shutdown_count(), 1);
        assert!(!state.agent_sessions.contains(11));
    }

    #[test]
    fn open_project_skips_displaced_termination_when_project_has_another_live_window() {
        let state = AppState::new(LocalDataService::new());
        state.set_running_window_mode_on_startup(WindowMode::Multi);
        state.record_project_window(7, "main".to_string());
        let handle = Arc::new(RecordingStubHandle::new());
        state
            .agent_sessions
            .register(7, 11, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

        let terminated =
            record_opened_project_and_cleanup_displaced(&state, 9, "main".to_string(), |_| true);

        assert!(terminated.is_empty());
        assert_eq!(handle.shutdown_count(), 0);
        assert!(state.agent_sessions.contains(11));
    }
}
