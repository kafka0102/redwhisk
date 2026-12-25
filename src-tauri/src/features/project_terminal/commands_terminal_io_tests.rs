use std::sync::mpsc;
use std::time::Duration;

use super::super::registry::ProjectTerminalRegistry;
use super::super::service::project_terminal_inactive_error;
use super::{
    resize_project_terminal_blocking, run_project_terminal_write_blocking,
    subscribe_project_terminal_output_blocking,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::types::errors::CommandErrorCode;
use crate::types::project_terminal::{
    ResizeProjectTerminalInput, SubscribeProjectTerminalOutputInput,
};

#[test]
fn subscribe_and_resize_project_terminal_blocking_run_off_thread_and_handle_errors() {
    let registry = ProjectTerminalRegistry::new();
    let pty_sessions = PtySessionManager::new();
    let project_id = 1;
    let active_sid = registry.register_for_test_session(project_id, 1, true);
    let inactive_sid = registry.register_for_test_session(project_id, 2, false);
    let _buf =
        pty_sessions.insert_capturing_session_for_project_for_test(active_sid, project_id, true);

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();

    let (subscribe_res, resize_res, stalled_res) = tauri::async_runtime::block_on(async {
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
            .expect("stalled task should enter blocking pool");

        let subscribe_res = subscribe_project_terminal_output_blocking(
            SubscribeProjectTerminalOutputInput {
                project_id,
                session_id: active_sid,
            },
            registry.clone(),
            pty_sessions.clone(),
        )
        .await;

        let resize_res = resize_project_terminal_blocking(
            ResizeProjectTerminalInput {
                project_id,
                session_id: active_sid,
                rows: 36,
                cols: 120,
            },
            registry.clone(),
            pty_sessions.clone(),
        )
        .await;

        release_tx.send(()).expect("release stalled task");
        let stalled_res = stalled_handle.await.expect("join stalled task");
        (subscribe_res, resize_res, stalled_res)
    });

    stalled_res.expect("stalled task should finish");
    subscribe_res.expect("subscribe should succeed for active session");
    resize_res.expect("resize should succeed for active session");
    let _ = pty_sessions.kill(active_sid);

    let missing_subscribe_err =
        tauri::async_runtime::block_on(subscribe_project_terminal_output_blocking(
            SubscribeProjectTerminalOutputInput {
                project_id: 999,
                session_id: -999,
            },
            registry.clone(),
            pty_sessions.clone(),
        ))
        .expect_err("subscribe on missing terminal should fail");
    assert_eq!(
        missing_subscribe_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(
        missing_subscribe_err.reason.as_deref(),
        Some("terminalNotFound")
    );

    let inactive_resize_err = tauri::async_runtime::block_on(resize_project_terminal_blocking(
        ResizeProjectTerminalInput {
            project_id,
            session_id: inactive_sid,
            rows: 24,
            cols: 80,
        },
        registry,
        pty_sessions,
    ))
    .expect_err("resize on inactive terminal should fail");
    assert_eq!(
        inactive_resize_err.code,
        CommandErrorCode::ProjectTerminalValidationFailed
    );
    assert_eq!(
        inactive_resize_err.reason.as_deref(),
        Some("terminalUnavailable")
    );

    let expected_join = project_terminal_inactive_error("boom");
    let join_err =
        tauri::async_runtime::block_on(run_project_terminal_write_blocking(|| -> Result<(), _> {
            panic!("boom in project terminal io blocking")
        }))
        .expect_err("blocking panic should map to JoinError");
    assert_eq!(join_err.code, expected_join.code);
    assert_eq!(join_err.reason, expected_join.reason);
}
