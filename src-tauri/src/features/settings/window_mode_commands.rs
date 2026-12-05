use std::path::Path;

use tauri::State;

use super::commands::prepare_settings_data_dir_for_hooks;
use crate::app_state::AppState;
use crate::db::app_preferences_repository::AppPreferencesRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::window_mode::{SetWindowModeInput, WindowMode, WindowModeState};

#[tauri::command]
pub fn get_window_mode(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<WindowModeState, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    get_window_mode_in_data_dir(data_dir, state.running_window_mode())
}

#[tauri::command]
pub fn set_window_mode(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetWindowModeInput,
) -> Result<WindowModeState, CommandError> {
    let data_dir = prepare_settings_data_dir_for_hooks(&app, &state)?;
    set_window_mode_in_data_dir(data_dir, state.running_window_mode(), input)
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), CommandError> {
    restart_app_with_runner(&state, || {
        app.restart();
    })
}

pub fn read_saved_window_mode_for_startup(data_dir: impl AsRef<Path>) -> WindowMode {
    get_window_mode_in_data_dir(data_dir, WindowMode::Single)
        .map(|state| state.saved_window_mode)
        .unwrap_or(WindowMode::Single)
}

pub fn get_window_mode_in_data_dir(
    data_dir: impl AsRef<Path>,
    running_window_mode: WindowMode,
) -> Result<WindowModeState, CommandError> {
    let database = open_and_migrate_preferences_db(data_dir)?;
    let repository = AppPreferencesRepository::new(&database.connection);
    let raw = repository
        .get_window_mode_raw()
        .map_err(|error| settings_persistence_error("Failed to read window mode.", error))?;
    let saved_window_mode = raw
        .as_deref()
        .and_then(WindowMode::parse_strict)
        .unwrap_or(WindowMode::Single);

    Ok(WindowModeState {
        running_window_mode,
        saved_window_mode,
    })
}

pub fn set_window_mode_in_data_dir(
    data_dir: impl AsRef<Path>,
    running_window_mode: WindowMode,
    input: SetWindowModeInput,
) -> Result<WindowModeState, CommandError> {
    let Some(saved_window_mode) = WindowMode::parse_strict(&input.window_mode) else {
        return Err(CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Window mode must be single or multi.",
        )
        .with_reason("windowModeInvalid")
        .with_detail(ErrorDetail::new("WindowMode").with_value("value", input.window_mode)));
    };

    let database = open_and_migrate_preferences_db(data_dir)?;
    let repository = AppPreferencesRepository::new(&database.connection);
    repository
        .set_window_mode_raw(saved_window_mode.as_db_str())
        .map_err(|error| settings_persistence_error("Failed to save window mode.", error))?;

    Ok(WindowModeState {
        running_window_mode,
        saved_window_mode,
    })
}

pub fn restart_app_with_runner<F>(state: &AppState, runner: F) -> Result<(), CommandError>
where
    F: FnOnce() -> Result<(), String>,
{
    state.terminate_all_project_runtimes();
    runner().map_err(|cause| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to restart application.",
        )
        .with_reason("appRestartFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause))
    })
}

fn open_and_migrate_preferences_db(
    data_dir: impl AsRef<Path>,
) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(|error| settings_persistence_error("Failed to open settings database.", error))?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(|error| {
            settings_persistence_error("Failed to migrate settings database.", error)
        })?;
    Ok(database)
}

fn settings_persistence_error(message: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Arc;

    use super::{
        get_window_mode_in_data_dir, read_saved_window_mode_for_startup, restart_app_with_runner,
        set_window_mode_in_data_dir,
    };
    use crate::agent::session_handle::AgentSessionHandle;
    use crate::agent::session_registry::test_support::RecordingStubHandle;
    use crate::app_state::AppState;
    use crate::db::app_preferences_repository::AppPreferencesRepository;
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::local_data_service::LocalDataService;
    use crate::types::errors::CommandErrorCode;
    use crate::types::window_mode::{SetWindowModeInput, WindowMode};

    fn initialized_data_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut service = LocalDataService::new();
        service.initialize(dir.path()).expect("init local data");
        dir
    }

    #[test]
    fn get_window_mode_defaults_to_single_when_preference_is_absent() {
        let dir = initialized_data_dir();
        let state =
            get_window_mode_in_data_dir(dir.path(), WindowMode::Single).expect("get window mode");
        assert_eq!(state.running_window_mode, WindowMode::Single);
        assert_eq!(state.saved_window_mode, WindowMode::Single);
    }

    #[test]
    fn get_window_mode_returns_saved_single_and_multi_values() {
        let dir = initialized_data_dir();
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        let repo = AppPreferencesRepository::new(&db.connection);

        repo.set_window_mode_raw("single").expect("save single");
        let single =
            get_window_mode_in_data_dir(dir.path(), WindowMode::Multi).expect("get single");
        assert_eq!(single.running_window_mode, WindowMode::Multi);
        assert_eq!(single.saved_window_mode, WindowMode::Single);

        repo.set_window_mode_raw("multi").expect("save multi");
        let multi = get_window_mode_in_data_dir(dir.path(), WindowMode::Single).expect("get multi");
        assert_eq!(multi.running_window_mode, WindowMode::Single);
        assert_eq!(multi.saved_window_mode, WindowMode::Multi);

        repo.set_window_mode_raw("invalid")
            .expect("save invalid raw");
        let fallback = get_window_mode_in_data_dir(dir.path(), WindowMode::Multi)
            .expect("get fallback for invalid raw");
        assert_eq!(fallback.running_window_mode, WindowMode::Multi);
        assert_eq!(fallback.saved_window_mode, WindowMode::Single);
    }

    #[test]
    fn get_window_mode_fails_when_data_dir_is_not_a_directory() {
        let dir = tempfile::tempdir().expect("temp dir");
        let file_path = dir.path().join("not-a-dir");
        fs::write(&file_path, "blocked").expect("create file");

        let error = get_window_mode_in_data_dir(&file_path, WindowMode::Multi)
            .expect_err("get_window_mode must fail when database cannot open");
        assert_eq!(error.code, CommandErrorCode::SettingsPersistenceFailed);
    }

    #[test]
    fn set_window_mode_persists_valid_values_without_mutating_running_mode() {
        let dir = initialized_data_dir();

        let saved_single = set_window_mode_in_data_dir(
            dir.path(),
            WindowMode::Multi,
            SetWindowModeInput {
                window_mode: "single".to_string(),
            },
        )
        .expect("set single");
        assert_eq!(saved_single.running_window_mode, WindowMode::Multi);
        assert_eq!(saved_single.saved_window_mode, WindowMode::Single);
        assert_eq!(
            read_saved_window_mode_for_startup(dir.path()),
            WindowMode::Single
        );

        let saved_multi = set_window_mode_in_data_dir(
            dir.path(),
            WindowMode::Single,
            SetWindowModeInput {
                window_mode: "multi".to_string(),
            },
        )
        .expect("set multi");
        assert_eq!(saved_multi.running_window_mode, WindowMode::Single);
        assert_eq!(saved_multi.saved_window_mode, WindowMode::Multi);
        assert_eq!(
            read_saved_window_mode_for_startup(dir.path()),
            WindowMode::Multi
        );
    }

    #[test]
    fn set_window_mode_rejects_invalid_values_without_writing_database() {
        let dir = initialized_data_dir();
        set_window_mode_in_data_dir(
            dir.path(),
            WindowMode::Multi,
            SetWindowModeInput {
                window_mode: "single".to_string(),
            },
        )
        .expect("seed single");

        for invalid in ["", "tabs", "SINGLE", "MULTI", " single ", "multi\n"] {
            let error = set_window_mode_in_data_dir(
                dir.path(),
                WindowMode::Multi,
                SetWindowModeInput {
                    window_mode: invalid.to_string(),
                },
            )
            .expect_err("set_window_mode must reject invalid value");
            assert_eq!(error.code, CommandErrorCode::SettingsPersistenceFailed);
            assert_eq!(error.reason.as_deref(), Some("windowModeInvalid"));
        }

        let current = get_window_mode_in_data_dir(dir.path(), WindowMode::Multi)
            .expect("read after invalid attempts");
        assert_eq!(
            current.saved_window_mode,
            WindowMode::Single,
            "invalid set_window_mode calls must not overwrite stored preference"
        );
    }

    #[test]
    fn restart_app_terminates_all_project_runtimes_before_restarting() {
        let state = AppState::new(LocalDataService::new());
        state
            .pty_sessions
            .insert_capturing_session_for_project_for_test(11, 7, true);
        let structured_a = Arc::new(RecordingStubHandle::new());
        let structured_b = Arc::new(RecordingStubHandle::new());
        state.agent_sessions.register(
            7,
            21,
            Arc::clone(&structured_a) as Arc<dyn AgentSessionHandle>,
        );
        state.agent_sessions.register(
            9,
            22,
            Arc::clone(&structured_b) as Arc<dyn AgentSessionHandle>,
        );

        let mut runner_called = false;
        restart_app_with_runner(&state, || {
            assert!(
                state.agent_sessions.registered_project_ids().is_empty(),
                "structured sessions must be terminated before runner executes"
            );
            assert_eq!(
                structured_a.shutdown_count(),
                1,
                "project 7 runtime must be shut down before runner executes"
            );
            assert_eq!(
                structured_b.shutdown_count(),
                1,
                "project 9 runtime must be shut down before runner executes"
            );
            runner_called = true;
            Ok(())
        })
        .expect("restart_app succeeds");

        assert!(runner_called, "restart runner must be invoked");
    }

    #[test]
    fn restart_app_returns_structured_error_when_runner_fails() {
        let state = AppState::new(LocalDataService::new());
        let error = restart_app_with_runner(&state, || Err("restart blocked".to_string()))
            .expect_err("restart_app must propagate runner failure");
        assert_eq!(error.code, CommandErrorCode::SettingsPersistenceFailed);
        assert_eq!(error.reason.as_deref(), Some("appRestartFailed"));
    }

    #[test]
    fn read_saved_window_mode_for_startup_falls_back_to_single_on_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let file_path = dir.path().join("blocked");
        fs::write(&file_path, "not-a-dir").expect("write file");

        assert_eq!(
            read_saved_window_mode_for_startup(&file_path),
            WindowMode::Single
        );
    }
}
