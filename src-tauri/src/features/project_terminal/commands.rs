use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use tauri::{Emitter, State};

use super::registry::ProjectTerminalRegistry;
use super::service::{project_terminal_inactive_error, ProjectTerminalService};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::app_theme::{AppThemePreferenceChangedEvent, SetAppThemeInput};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_terminal::{
    ClearProjectTerminalsInput, ClearProjectTerminalsResult, CloseProjectTerminalInput,
    CloseProjectTerminalsInput, CloseProjectTerminalsResult, CreateProjectTerminalInput,
    CreateProjectTerminalResult, CreateTemporaryProjectTerminalInput,
    CreateTemporaryProjectTerminalResult, DeleteProjectTerminalConfigInput,
    DeleteProjectTerminalConfigResult, EnsureProjectTerminalsInput, EnsureProjectTerminalsResult,
    ListProjectTerminalsInput, ListProjectTerminalsResult, ReadProjectTerminalInput,
    ReadProjectTerminalResult, ResetProjectTerminalsInput, ResetProjectTerminalsResult,
    ResizeProjectTerminalInput, RestoreProjectTerminalInput, RestoreProjectTerminalResult,
    StartProjectTerminalInput, StartProjectTerminalResult, SubscribeProjectTerminalOutputInput,
    UpdateProjectTerminalConfigInput, UpdateProjectTerminalConfigResult, WriteProjectTerminalInput,
};
use crate::types::project_terminal_shortcut_command::{
    DeleteProjectTerminalShortcutCommandInput, ListProjectTerminalShortcutCommandsInput,
    ListProjectTerminalShortcutCommandsResult, ProjectTerminalShortcutCommandRecord,
    ReadProjectTerminalCwdInput, ReadProjectTerminalCwdResult,
    SaveProjectTerminalShortcutCommandInput,
};

#[tauri::command]
pub async fn create_project_terminal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateProjectTerminalInput,
) -> Result<CreateProjectTerminalResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::create_terminal_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn create_temporary_project_terminal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateTemporaryProjectTerminalInput,
) -> Result<CreateTemporaryProjectTerminalResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

/// 全局主题偏好变更事件（跨窗 UI 同步）。
pub const APP_THEME_PREFERENCE_CHANGED_EVENT: &str = "app-theme-preference-changed";

/// 同步应用主题偏好与已解析终端背景主题：
/// - 更新 `PtySessionManager` 中的已解析主题（供后续 spawn 的 `COLORFGBG` / OSC 应答）
/// - 仅当已解析主题发生变化时，对接受主动推送的 Agent TUI PTY 尽力推送
///   OSC 10/11/12（主题未变不推，避免 Grok composer 回显 `10;rgb:...`；
///   项目终端 shell 与 Grok 不推送；写失败不阻断本 command）
/// - 广播偏好变更事件，供各窗 `I18nProvider` 同步 UI 与 Settings 选中态
#[tauri::command]
pub fn set_app_theme(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetAppThemeInput,
) -> Result<(), CommandError> {
    let event = apply_set_app_theme(&state.pty_sessions, &input);
    emit_app_theme_preference_changed(&app, &event);
    Ok(())
}

/// 应用主题写入核心：更新 PTY 主题状态并构造跨窗事件载荷（可单测）。
pub(crate) fn apply_set_app_theme(
    pty_sessions: &crate::agent::pty_session_manager::PtySessionManager,
    input: &SetAppThemeInput,
) -> AppThemePreferenceChangedEvent {
    pty_sessions.set_theme(input.theme);
    AppThemePreferenceChangedEvent {
        theme_preference: input.theme_preference,
    }
}

fn emit_app_theme_preference_changed(
    app: &tauri::AppHandle,
    event: &AppThemePreferenceChangedEvent,
) {
    let _ = app.emit(APP_THEME_PREFERENCE_CHANGED_EVENT, event);
}

#[tauri::command]
pub async fn read_project_terminal(
    state: State<'_, AppState>,
    input: ReadProjectTerminalInput,
) -> Result<ReadProjectTerminalResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking(move || {
        ProjectTerminalService::read_terminal_snapshot(input, &project_terminals, &pty_sessions)
    })
    .await
}

#[tauri::command]
pub async fn list_project_terminals(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListProjectTerminalsInput,
) -> Result<ListProjectTerminalsResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "queryFailed", move |data_dir| {
        ProjectTerminalService::list_project_terminals_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn ensure_project_terminals(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: EnsureProjectTerminalsInput,
) -> Result<EnsureProjectTerminalsResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::ensure_project_terminals_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn write_project_terminal(
    state: State<'_, AppState>,
    input: WriteProjectTerminalInput,
) -> Result<(), CommandError> {
    // 热路径：禁止 prepare_data_dir / open SQLite（每个按键一次），
    // 同时派发到阻塞线程池避免 PTY 缓冲区写满时卡死主线程。
    write_project_terminal_blocking(
        input,
        state.project_terminals.clone(),
        state.pty_sessions.clone(),
    )
    .await
}

#[tauri::command]
pub fn restore_project_terminal(
    state: State<'_, AppState>,
    input: RestoreProjectTerminalInput,
) -> Result<RestoreProjectTerminalResult, CommandError> {
    ProjectTerminalService::restore_terminal(input, &state.project_terminals, &state.pty_sessions)
}

#[tauri::command]
pub async fn subscribe_project_terminal_output(
    state: State<'_, AppState>,
    input: SubscribeProjectTerminalOutputInput,
) -> Result<(), CommandError> {
    // subscribe 内部触发 flush_log 写盘，必须移出主线程。
    subscribe_project_terminal_output_blocking(
        input,
        state.project_terminals.clone(),
        state.pty_sessions.clone(),
    )
    .await
}

#[tauri::command]
pub fn unsubscribe_project_terminal_output(
    state: State<'_, AppState>,
    input: SubscribeProjectTerminalOutputInput,
) -> Result<(), CommandError> {
    ProjectTerminalService::unsubscribe_terminal_output(
        input,
        &state.project_terminals,
        &state.pty_sessions,
    )
}

#[tauri::command]
pub async fn resize_project_terminal(
    state: State<'_, AppState>,
    input: ResizeProjectTerminalInput,
) -> Result<(), CommandError> {
    // 热路径：FitAddon 频繁触发，禁止 open SQLite，并派发到阻塞线程池避免 ioctl 阻塞主线程。
    resize_project_terminal_blocking(
        input,
        state.project_terminals.clone(),
        state.pty_sessions.clone(),
    )
    .await
}

#[tauri::command]
pub async fn close_project_terminal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CloseProjectTerminalInput,
) -> Result<(), CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::close_terminal_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn update_project_terminal_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: UpdateProjectTerminalConfigInput,
) -> Result<UpdateProjectTerminalConfigResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::update_project_terminal_config_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_project_terminal_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteProjectTerminalConfigInput,
) -> Result<DeleteProjectTerminalConfigResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::delete_project_terminal_config_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn reset_project_terminals(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ResetProjectTerminalsInput,
) -> Result<ResetProjectTerminalsResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::reset_project_terminals_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn clear_project_terminals(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ClearProjectTerminalsInput,
) -> Result<ClearProjectTerminalsResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::clear_project_terminals_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn close_project_terminals(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CloseProjectTerminalsInput,
) -> Result<CloseProjectTerminalsResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::close_project_terminals_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn start_project_terminal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: StartProjectTerminalInput,
) -> Result<StartProjectTerminalResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::start_project_terminal_in_data_dir(
            data_dir,
            input,
            &project_terminals,
            &pty_sessions,
        )
    })
    .await
}

#[tauri::command]
pub async fn list_project_terminal_shortcut_commands(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListProjectTerminalShortcutCommandsInput,
) -> Result<ListProjectTerminalShortcutCommandsResult, CommandError> {
    run_project_terminal_blocking_with_data_dir(&app, &state, "queryFailed", move |data_dir| {
        ProjectTerminalService::list_shortcut_commands_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn save_project_terminal_shortcut_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveProjectTerminalShortcutCommandInput,
) -> Result<ProjectTerminalShortcutCommandRecord, CommandError> {
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::save_shortcut_command_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn delete_project_terminal_shortcut_command(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteProjectTerminalShortcutCommandInput,
) -> Result<(), CommandError> {
    run_project_terminal_blocking_with_data_dir(&app, &state, "saveFailed", move |data_dir| {
        ProjectTerminalService::delete_shortcut_command_in_data_dir(data_dir, input)
    })
    .await
}

#[tauri::command]
pub async fn read_project_terminal_cwd(
    state: State<'_, AppState>,
    input: ReadProjectTerminalCwdInput,
) -> Result<ReadProjectTerminalCwdResult, CommandError> {
    let project_terminals = state.project_terminals.clone();
    let pty_sessions = state.pty_sessions.clone();
    run_project_terminal_blocking(move || {
        ProjectTerminalService::read_terminal_cwd(input, &project_terminals, &pty_sessions)
    })
    .await
}

fn project_terminal_persistence_error(
    message: &'static str,
    reason: &'static str,
    cause: impl Into<String>,
) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectTerminalPersistenceFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

pub(super) async fn run_project_terminal_blocking_in_data_dir<T, F>(
    local_data: Arc<RwLock<LocalDataService>>,
    data_dir: PathBuf,
    reason: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, || {
            project_terminal_persistence_error(
                "Project terminal persistence failed.",
                reason,
                "local_data mutex poisoned",
            )
        })?;
        task(data_dir)
    })
    .await
    .map_err(|error| {
        project_terminal_persistence_error(
            "Project terminal persistence failed.",
            reason,
            error.to_string(),
        )
    })?
}

async fn run_project_terminal_blocking_with_data_dir<T, F>(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
    reason: &'static str,
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(PathBuf) -> Result<T, CommandError> + Send + 'static,
{
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        project_terminal_persistence_error(
            "Project terminal persistence failed.",
            reason,
            error.to_string(),
        )
    })?;
    run_project_terminal_blocking_in_data_dir(state.local_data.clone(), data_dir, reason, task)
        .await
}

pub(super) async fn run_project_terminal_blocking<T, F>(task: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| {
            project_terminal_persistence_error(
                "Failed to read project terminal state.",
                "queryFailed",
                error.to_string(),
            )
        })?
}

pub(super) async fn run_project_terminal_write_blocking<T, F>(task: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| project_terminal_inactive_error(error.to_string()))?
}

pub(super) async fn write_project_terminal_blocking(
    input: WriteProjectTerminalInput,
    project_terminals: ProjectTerminalRegistry,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_project_terminal_write_blocking(move || {
        ProjectTerminalService::write_terminal_input(input, &project_terminals, &pty_sessions)
    })
    .await
}

pub(super) async fn subscribe_project_terminal_output_blocking(
    input: SubscribeProjectTerminalOutputInput,
    project_terminals: ProjectTerminalRegistry,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_project_terminal_write_blocking(move || {
        ProjectTerminalService::subscribe_terminal_output(input, &project_terminals, &pty_sessions)
    })
    .await
}

pub(super) async fn resize_project_terminal_blocking(
    input: ResizeProjectTerminalInput,
    project_terminals: ProjectTerminalRegistry,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_project_terminal_write_blocking(move || {
        ProjectTerminalService::resize_terminal(input, &project_terminals, &pty_sessions)
    })
    .await
}

#[cfg(test)]
#[path = "commands_async_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "commands_terminal_io_tests.rs"]
mod io_tests;
