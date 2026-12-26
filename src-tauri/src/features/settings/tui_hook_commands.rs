use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use tauri::State;

use crate::app_state::AppState;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::tui_hook_preference_repository::TuiHookPreferenceRepository;
use crate::features::agent_session::{
    apply_tui_hook_registration, channel_unavailable_error,
    detect_tui_hook_registration_with_feature, enable_codex_hooks_feature_file,
    query_codex_hooks_feature, uninstall_tui_hook_registration, CodexHooksFeature,
    TuiHookAgentKind, TuiHookRegistrationStatus,
};
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TuiHookAgentInput {
    pub agent: TuiHookAgentKind,
}

#[tauri::command]
pub async fn detect_tui_hook_registration(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    let channel_available = state.tui_hook_channel_available();
    let data_dir = resolve_tui_hook_data_dir(&app)?;
    let local_data = state.local_data.clone();
    run_tui_hook_blocking_in_data_dir(local_data, data_dir, move |dir| {
        detect_with_live_feature(dir, &user_home()?, &current_exe_path()?, channel_available)
    })
    .await
}

#[tauri::command]
pub async fn install_tui_hook(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: TuiHookAgentInput,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    if !state.tui_hook_channel_available() {
        return Err(channel_unavailable_error());
    }
    let data_dir = resolve_tui_hook_data_dir(&app)?;
    let local_data = state.local_data.clone();
    run_tui_hook_blocking_in_data_dir(local_data, data_dir, move |dir| {
        install_in_data_dir(
            dir,
            &user_home()?,
            &current_exe_path()?,
            input.agent,
            true,
            query_codex_hooks_feature(Path::new("codex")),
        )
    })
    .await
}

#[tauri::command]
pub async fn uninstall_tui_hook(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: TuiHookAgentInput,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    let channel_available = state.tui_hook_channel_available();
    let data_dir = resolve_tui_hook_data_dir(&app)?;
    let local_data = state.local_data.clone();
    run_tui_hook_blocking_in_data_dir(local_data, data_dir, move |dir| {
        uninstall_in_data_dir(
            dir,
            &user_home()?,
            &current_exe_path()?,
            input.agent,
            channel_available,
            query_codex_hooks_feature(Path::new("codex")),
        )
    })
    .await
}

#[tauri::command]
pub async fn enable_codex_hooks_feature(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    let channel_available = state.tui_hook_channel_available();
    let data_dir = resolve_tui_hook_data_dir(&app)?;
    let local_data = state.local_data.clone();
    run_tui_hook_blocking_in_data_dir(local_data, data_dir, move |dir| {
        enable_feature_in_data_dir(
            dir,
            &user_home()?,
            &current_exe_path()?,
            channel_available,
            query_codex_hooks_feature(Path::new("codex")),
        )
    })
    .await
}

pub(crate) fn detect_with_connection(
    connection: &rusqlite::Connection,
    home: &Path,
    command_path: &str,
    channel_available: bool,
    codex_hooks_feature: Option<CodexHooksFeature>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    let allowed = TuiHookPreferenceRepository::new(connection)
        .registration_allowed()
        .map_err(preference_error)?;
    detect_tui_hook_registration_with_feature(
        home,
        command_path,
        channel_available,
        allowed,
        codex_hooks_feature,
    )
    .map_err(hook_io_error)
}

pub(crate) fn detect_in_data_dir(
    data_dir: &Path,
    home: &Path,
    command_path: &str,
    channel_available: bool,
    codex_hooks_feature: Option<CodexHooksFeature>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    let database = open_database(data_dir)?;
    detect_with_connection(
        &database.connection,
        home,
        command_path,
        channel_available,
        codex_hooks_feature,
    )
}

pub(crate) fn install_in_data_dir(
    data_dir: &Path,
    home: &Path,
    command_path: &str,
    agent: TuiHookAgentKind,
    channel_available: bool,
    codex_hooks_feature: Option<CodexHooksFeature>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    apply_tui_hook_registration(home, agent, command_path, channel_available)?;
    let database = open_database(data_dir)?;
    TuiHookPreferenceRepository::new(&database.connection)
        .set_registration_allowed(true)
        .map_err(preference_error)?;
    detect_with_connection(
        &database.connection,
        home,
        command_path,
        channel_available,
        codex_hooks_feature,
    )
}

pub(crate) fn uninstall_in_data_dir(
    data_dir: &Path,
    home: &Path,
    command_path: &str,
    agent: TuiHookAgentKind,
    channel_available: bool,
    codex_hooks_feature: Option<CodexHooksFeature>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    uninstall_tui_hook_registration(home, agent, command_path).map_err(hook_io_error)?;
    detect_in_data_dir(
        data_dir,
        home,
        command_path,
        channel_available,
        codex_hooks_feature,
    )
}

pub(crate) fn enable_feature_in_data_dir(
    data_dir: &Path,
    home: &Path,
    command_path: &str,
    channel_available: bool,
    codex_hooks_feature: Option<CodexHooksFeature>,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    enable_codex_hooks_feature_file(&home.join(".codex").join("config.toml"))
        .map_err(hook_io_error)?;
    detect_in_data_dir(
        data_dir,
        home,
        command_path,
        channel_available,
        codex_hooks_feature,
    )
}

fn detect_with_live_feature(
    data_dir: &Path,
    home: &Path,
    command_path: &str,
    channel_available: bool,
) -> Result<TuiHookRegistrationStatus, CommandError> {
    detect_in_data_dir(
        data_dir,
        home,
        command_path,
        channel_available,
        query_codex_hooks_feature(Path::new("codex")),
    )
}

/// 测试注入 `codex features list` 文本，避免依赖本机 Codex。
#[cfg(test)]
pub(crate) fn codex_feature_from_list(features_list: &str) -> Option<CodexHooksFeature> {
    crate::features::agent_session::parse_codex_hooks_feature(features_list)
}

fn current_exe_path() -> Result<String, CommandError> {
    std::env::current_exe()
        .map(|path| path.to_string_lossy().to_string())
        .map_err(hook_io_error)
}

fn user_home() -> Result<PathBuf, CommandError> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to update the TUI hook registration.",
            )
            .with_reason("homeUnavailable")
        })
}

fn resolve_tui_hook_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    crate::local_data_path::redwhisk_data_dir(app).map_err(hook_io_error)
}

fn open_database(data_dir: &Path) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(preference_error)?;
    Ok(database)
}

fn preference_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to save settings.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn hook_io_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to update the TUI hook registration.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn tui_hook_blocking_error(cause: impl Into<String>) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to update TUI hook registration.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

pub(crate) async fn run_tui_hook_blocking_in_data_dir<F>(
    local_data: Arc<RwLock<LocalDataService>>,
    data_dir: PathBuf,
    task: F,
) -> Result<TuiHookRegistrationStatus, CommandError>
where
    F: FnOnce(&Path) -> Result<TuiHookRegistrationStatus, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, || {
            tui_hook_blocking_error("local_data mutex poisoned")
        })?;
        task(&data_dir)
    })
    .await
    .map_err(|error| tui_hook_blocking_error(error.to_string()))?
}
