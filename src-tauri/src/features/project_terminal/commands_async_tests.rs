use std::sync::{mpsc, Arc, RwLock};
use std::time::Duration;

use super::super::registry::ProjectTerminalRegistry;
use super::super::service::ProjectTerminalService;
use super::{
    apply_set_app_theme, run_project_terminal_blocking, run_project_terminal_blocking_in_data_dir,
    run_project_terminal_write_blocking, write_project_terminal_blocking,
};
use crate::agent::pty_osc_color_reply::format_theme_osc_color_reports;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::local_data_service::LocalDataService;
use crate::types::app_theme::{SetAppThemeInput, TerminalBackgroundTheme, ThemePreference};
use crate::types::errors::CommandErrorCode;
use crate::types::project_terminal::{
    ListProjectTerminalsInput, ReadProjectTerminalInput, WriteProjectTerminalInput,
};
use crate::types::project_terminal_shortcut_command::{
    ListProjectTerminalShortcutCommandsInput, ReadProjectTerminalCwdInput,
    SaveProjectTerminalShortcutCommandInput,
};

fn poisoned_local_data() -> Arc<RwLock<LocalDataService>> {
    let shared = Arc::new(RwLock::new(LocalDataService::new()));
    let cloned = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = cloned.write().expect("lock to poison");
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
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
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
        .read()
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

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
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

#[test]
fn write_project_terminal_blocking_runs_off_caller_thread_and_writes_to_pty() {
    let caller_thread_id = std::thread::current().id();
    let worker_thread_id =
        tauri::async_runtime::block_on(run_project_terminal_write_blocking(|| {
            Ok(std::thread::current().id())
        }))
        .expect("write blocking task should return worker thread id");
    assert_ne!(worker_thread_id, caller_thread_id);

    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();
    let sid = registry.register_for_test_session(1, 10, true);
    let buf = pty_sessions.insert_capturing_session_for_project_for_test(sid, 1, false);

    let write_result = tauri::async_runtime::block_on(write_project_terminal_blocking(
        WriteProjectTerminalInput {
            project_id: 1,
            session_id: sid,
            data: "echo ok\r".to_string(),
        },
        registry,
        pty_sessions.clone(),
    ));
    let _ = pty_sessions.kill(sid);

    write_result.expect("write_project_terminal_blocking should succeed");
    assert_eq!(buf.lock().expect("buf lock").as_slice(), b"echo ok\r");
}

#[test]
fn write_project_terminal_blocking_does_not_block_concurrent_tasks_when_writer_stalls() {
    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();
    let fast_sid = registry.register_for_test_session(1, 10, true);
    let fast_buf = pty_sessions.insert_capturing_session_for_project_for_test(fast_sid, 1, false);

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();

    let stalled_result = tauri::async_runtime::block_on(async {
        let stalled_handle =
            tauri::async_runtime::spawn(run_project_terminal_write_blocking(move || {
                entered_tx.send(()).expect("signal entered");
                release_rx
                    .recv_timeout(Duration::from_secs(5))
                    .expect("wait for release");
                Ok(())
            }));

        entered_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("stalled writer should enter blocking pool");

        let fast_res = write_project_terminal_blocking(
            WriteProjectTerminalInput {
                project_id: 1,
                session_id: fast_sid,
                data: "fast\r".to_string(),
            },
            registry,
            pty_sessions.clone(),
        )
        .await;

        release_tx.send(()).expect("release stalled writer");
        let stalled_res = stalled_handle.await.expect("join stalled task");
        (fast_res, stalled_res)
    });
    let _ = pty_sessions.kill(fast_sid);

    stalled_result
        .0
        .expect("concurrent write to healthy terminal should succeed");
    stalled_result
        .1
        .expect("stalled write should finish once released");
    assert_eq!(
        fast_buf.lock().expect("fast buf lock").as_slice(),
        b"fast\r"
    );
}

#[test]
fn write_project_terminal_blocking_maps_missing_failing_and_panic_errors() {
    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();

    let missing_err = tauri::async_runtime::block_on(write_project_terminal_blocking(
        WriteProjectTerminalInput {
            project_id: 1,
            session_id: -999,
            data: "x".to_string(),
        },
        registry.clone(),
        pty_sessions.clone(),
    ))
    .expect_err("missing session should fail");
    assert_eq!(
        missing_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );

    let inactive_sid = registry.register_for_test_session(1, 10, false);
    let inactive_err = tauri::async_runtime::block_on(write_project_terminal_blocking(
        WriteProjectTerminalInput {
            project_id: 1,
            session_id: inactive_sid,
            data: "x".to_string(),
        },
        registry.clone(),
        pty_sessions.clone(),
    ))
    .expect_err("inactive session should fail");
    assert_eq!(
        inactive_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(inactive_err.reason.as_deref(), Some("terminalUnavailable"));

    let failing_sid = registry.register_for_test_session(1, 11, true);
    pty_sessions.insert_failing_session_for_test(failing_sid);
    let failing_res = tauri::async_runtime::block_on(write_project_terminal_blocking(
        WriteProjectTerminalInput {
            project_id: 1,
            session_id: failing_sid,
            data: "x".to_string(),
        },
        registry,
        pty_sessions.clone(),
    ));
    let _ = pty_sessions.kill(failing_sid);
    let failing_err = failing_res.expect_err("failing writer should fail");
    assert_eq!(
        failing_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(failing_err.reason.as_deref(), Some("terminalUnavailable"));

    let join_err =
        tauri::async_runtime::block_on(run_project_terminal_write_blocking(|| -> Result<(), _> {
            panic!("boom in write blocking")
        }))
        .expect_err("blocking panic should map to JoinError");
    assert_eq!(
        join_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(join_err.message, "Project Terminal 不可用。");
    assert_eq!(join_err.reason.as_deref(), Some("terminalUnavailable"));
}
