use std::sync::{Arc, Mutex};

use super::super::registry::ProjectTerminalRegistry;
use super::super::service::ProjectTerminalService;
use super::{
    apply_set_app_theme, run_project_terminal_blocking, run_project_terminal_blocking_in_data_dir,
};
use crate::agent::pty_osc_color_reply::format_theme_osc_color_reports;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::local_data_service::LocalDataService;
use crate::types::app_theme::{SetAppThemeInput, TerminalBackgroundTheme, ThemePreference};
use crate::types::errors::CommandErrorCode;
use crate::types::project_terminal::{ListProjectTerminalsInput, ReadProjectTerminalInput};
use crate::types::project_terminal_shortcut_command::{
    ListProjectTerminalShortcutCommandsInput, ReadProjectTerminalCwdInput,
    SaveProjectTerminalShortcutCommandInput,
};

fn poisoned_local_data() -> Arc<Mutex<LocalDataService>> {
    let shared = Arc::new(Mutex::new(LocalDataService::new()));
    let cloned = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = cloned.lock().expect("lock to poison");
        panic!("intentional poison");
    })
    .join();
    shared
}

#[test]
fn apply_set_app_theme_stores_resolved_theme_and_returns_preference_event() {
    let manager = PtySessionManager::new();
    let input = SetAppThemeInput {
        theme_preference: ThemePreference::System,
        theme: TerminalBackgroundTheme::Light,
    };

    let event = apply_set_app_theme(&manager, &input);

    assert_eq!(event.theme_preference, ThemePreference::System);
    assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);
}

#[test]
fn apply_set_app_theme_preserves_dark_preference_with_dark_resolved_theme() {
    let manager = PtySessionManager::new();
    let input = SetAppThemeInput {
        theme_preference: ThemePreference::Dark,
        theme: TerminalBackgroundTheme::Dark,
    };

    let event = apply_set_app_theme(&manager, &input);

    assert_eq!(event.theme_preference, ThemePreference::Dark);
    assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Dark);
}

#[test]
fn apply_set_app_theme_succeeds_with_no_live_sessions() {
    let manager = PtySessionManager::new();
    let input = SetAppThemeInput {
        theme_preference: ThemePreference::Light,
        theme: TerminalBackgroundTheme::Light,
    };
    let event = apply_set_app_theme(&manager, &input);
    assert_eq!(event.theme_preference, ThemePreference::Light);
    assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);
}

#[test]
fn apply_set_app_theme_pushes_osc_to_live_sessions_best_effort() {
    let manager = PtySessionManager::new();
    let buf = manager.insert_capturing_session_for_test(42);
    manager.insert_failing_session_for_test(43);

    let input = SetAppThemeInput {
        theme_preference: ThemePreference::System,
        theme: TerminalBackgroundTheme::Light,
    };
    let event = apply_set_app_theme(&manager, &input);

    assert_eq!(event.theme_preference, ThemePreference::System);
    assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);
    assert_eq!(
        buf.lock().expect("buf").as_slice(),
        format_theme_osc_color_reports(TerminalBackgroundTheme::Light).as_slice()
    );

    let _ = manager.kill(42);
    let _ = manager.kill(43);
}

#[test]
fn run_project_terminal_blocking_in_data_dir_initializes_shared_local_data_and_executes_task() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let local_data = Arc::new(Mutex::new(LocalDataService::new()));
    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();

    let result = tauri::async_runtime::block_on(run_project_terminal_blocking_in_data_dir(
        Arc::clone(&local_data),
        temp_dir.path().to_path_buf(),
        "queryFailed",
        move |data_dir| {
            ProjectTerminalService::list_project_terminals_in_data_dir(
                data_dir,
                ListProjectTerminalsInput { project_id: 999 },
                &registry,
                &pty_sessions,
            )
        },
    ))
    .expect_err("missing project should return ProjectNotFound after initializing db");

    assert_eq!(result.code, CommandErrorCode::ProjectNotFound);
    assert!(local_data
        .lock()
        .expect("local_data lock")
        .is_initialized(temp_dir.path()));

    let db = crate::db::connection::DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("open db");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p', '/tmp/p', 1, 1)",
            [],
        )
        .expect("insert project");
    drop(db);

    let saved = tauri::async_runtime::block_on(run_project_terminal_blocking_in_data_dir(
        Arc::clone(&local_data),
        temp_dir.path().to_path_buf(),
        "saveFailed",
        move |data_dir| {
            ProjectTerminalService::save_shortcut_command_in_data_dir(
                data_dir,
                SaveProjectTerminalShortcutCommandInput {
                    id: None,
                    project_id: 1,
                    command: "cargo check".to_string(),
                    sort_order: 1,
                },
            )
        },
    ))
    .expect("shortcut save should succeed");
    assert_eq!(saved.command, "cargo check");
    assert_eq!(saved.sort_order, 1);

    let listed = tauri::async_runtime::block_on(run_project_terminal_blocking_in_data_dir(
        local_data,
        temp_dir.path().to_path_buf(),
        "queryFailed",
        move |data_dir| {
            ProjectTerminalService::list_shortcut_commands_in_data_dir(
                data_dir,
                ListProjectTerminalShortcutCommandsInput { project_id: 1 },
            )
        },
    ))
    .expect("shortcut list should succeed");
    assert_eq!(listed.commands.len(), 1);
    assert_eq!(listed.commands[0].command, "cargo check");
}

#[test]
fn run_project_terminal_blocking_in_data_dir_maps_poisoned_lock_and_join_panic() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let poisoned = poisoned_local_data();

    let lock_err = tauri::async_runtime::block_on(run_project_terminal_blocking_in_data_dir(
        poisoned,
        temp_dir.path().to_path_buf(),
        "saveFailed",
        |_| Ok(()),
    ))
    .expect_err("poisoned lock should fail");
    assert_eq!(
        lock_err.code,
        CommandErrorCode::ProjectTerminalPersistenceFailed
    );
    assert_eq!(lock_err.message, "Project terminal persistence failed.");
    assert_eq!(lock_err.reason.as_deref(), Some("saveFailed"));

    let local_data = Arc::new(Mutex::new(LocalDataService::new()));
    let join_err = tauri::async_runtime::block_on(run_project_terminal_blocking_in_data_dir(
        local_data,
        temp_dir.path().to_path_buf(),
        "queryFailed",
        |_| -> Result<(), _> { panic!("boom inside blocking task") },
    ))
    .expect_err("blocking panic should map to JoinError");
    assert_eq!(
        join_err.code,
        CommandErrorCode::ProjectTerminalPersistenceFailed
    );
    assert_eq!(join_err.message, "Project terminal persistence failed.");
    assert_eq!(join_err.reason.as_deref(), Some("queryFailed"));
}

#[test]
fn run_project_terminal_blocking_reads_snapshot_cwd_and_maps_join_panic() {
    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();

    let read_err = tauri::async_runtime::block_on({
        let registry = registry.clone();
        let pty_sessions = pty_sessions.clone();
        run_project_terminal_blocking(move || {
            ProjectTerminalService::read_terminal_snapshot(
                ReadProjectTerminalInput {
                    project_id: 1,
                    session_id: -999,
                    max_bytes: None,
                },
                &registry,
                &pty_sessions,
            )
        })
    })
    .expect_err("missing session snapshot should return error");
    assert_eq!(
        read_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );

    let cwd_err = tauri::async_runtime::block_on(run_project_terminal_blocking(move || {
        ProjectTerminalService::read_terminal_cwd(
            ReadProjectTerminalCwdInput {
                project_id: 1,
                session_id: -999,
            },
            &registry,
            &pty_sessions,
        )
    }))
    .expect_err("missing session cwd should return error");
    assert_eq!(
        cwd_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );

    let join_err =
        tauri::async_runtime::block_on(run_project_terminal_blocking(|| -> Result<(), _> {
            panic!("boom in read blocking")
        }))
        .expect_err("blocking panic should map to JoinError");
    assert_eq!(
        join_err.code,
        CommandErrorCode::ProjectTerminalPersistenceFailed
    );
    assert_eq!(join_err.message, "Failed to read project terminal state.");
    assert_eq!(join_err.reason.as_deref(), Some("queryFailed"));
}
