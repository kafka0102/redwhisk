use std::sync::mpsc;
use std::time::Duration;

use super::super::service::inactive_terminal_error;
use super::{
    resize_agent_session_terminal_blocking, run_agent_session_terminal_write_blocking,
    subscribe_agent_session_terminal_output_blocking, write_agent_session_terminal_blocking,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::types::agent_session_terminal::{
    ResizeAgentSessionTerminalInput, SubscribeAgentSessionTerminalOutputInput,
    WriteAgentSessionTerminalInput,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

fn assert_non_empty_cause(error: &CommandError) {
    let details = error.details.as_ref().expect("error details should exist");
    let cause_message = details.iter().find_map(|detail| {
        let json = serde_json::to_value(detail).expect("error detail should serialize");
        if json.get("@type").and_then(|value| value.as_str()) == Some("Cause") {
            json.get("message")
                .and_then(|value| value.as_str())
                .map(str::to_string)
        } else {
            None
        }
    });
    let message = cause_message.expect("Cause detail message should exist");
    assert!(
        !message.trim().is_empty(),
        "Cause detail message should not be empty"
    );
}

#[test]
fn write_agent_session_terminal_blocking_runs_off_caller_thread_and_writes_to_pty() {
    let caller_thread_id = std::thread::current().id();
    let worker_thread_id =
        tauri::async_runtime::block_on(run_agent_session_terminal_write_blocking(|| {
            Ok(std::thread::current().id())
        }))
        .expect("write blocking task should return worker thread id");
    assert_ne!(worker_thread_id, caller_thread_id);

    let pty_sessions = PtySessionManager::new();
    let sid = 101;
    let buf = pty_sessions.insert_capturing_session_for_test(sid);

    let write_result = tauri::async_runtime::block_on(write_agent_session_terminal_blocking(
        WriteAgentSessionTerminalInput {
            project_id: 1,
            session_id: sid,
            data: "echo ok\r".to_string(),
        },
        pty_sessions.clone(),
    ));
    let _ = pty_sessions.kill(sid);

    write_result.expect("write_agent_session_terminal_blocking should succeed");
    assert_eq!(buf.lock().expect("buf lock").as_slice(), b"echo ok\r");

    let empty_result = tauri::async_runtime::block_on(write_agent_session_terminal_blocking(
        WriteAgentSessionTerminalInput {
            project_id: 1,
            session_id: -999,
            data: String::new(),
        },
        pty_sessions,
    ));
    empty_result.expect("empty data write should succeed even for missing session");
}

#[test]
fn write_agent_session_terminal_blocking_does_not_block_concurrent_tasks_when_writer_stalls() {
    let pty_sessions = PtySessionManager::new();
    let fast_sid = 201;
    let fast_buf = pty_sessions.insert_capturing_session_for_test(fast_sid);

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();

    let (fast_res, stalled_res) = tauri::async_runtime::block_on(async {
        let stalled_handle =
            tauri::async_runtime::spawn(run_agent_session_terminal_write_blocking(move || {
                entered_tx.send(()).expect("signal entered");
                release_rx
                    .recv_timeout(Duration::from_secs(5))
                    .expect("wait for release");
                Ok(())
            }));

        entered_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("stalled writer should enter blocking pool");

        let fast_res = write_agent_session_terminal_blocking(
            WriteAgentSessionTerminalInput {
                project_id: 1,
                session_id: fast_sid,
                data: "fast\r".to_string(),
            },
            pty_sessions.clone(),
        )
        .await;

        release_tx.send(()).expect("release stalled writer");
        let stalled_res = stalled_handle.await.expect("join stalled task");
        (fast_res, stalled_res)
    });
    let _ = pty_sessions.kill(fast_sid);

    fast_res.expect("concurrent write to healthy session should succeed");
    stalled_res.expect("stalled write should finish once released");
    assert_eq!(
        fast_buf.lock().expect("fast buf lock").as_slice(),
        b"fast\r"
    );
}

#[test]
fn write_agent_session_terminal_blocking_maps_missing_failing_and_panic_errors() {
    let expected_message = inactive_terminal_error(String::new()).message;
    let pty_sessions = PtySessionManager::new();

    let missing_err = tauri::async_runtime::block_on(write_agent_session_terminal_blocking(
        WriteAgentSessionTerminalInput {
            project_id: 1,
            session_id: -999,
            data: "x".to_string(),
        },
        pty_sessions.clone(),
    ))
    .expect_err("missing session should fail");
    assert_eq!(
        missing_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(missing_err.reason.as_deref(), Some("noActiveTerminal"));
    assert_eq!(missing_err.message, expected_message);
    assert_eq!(
        missing_err.details,
        Some(vec![
            ErrorDetail::new("Cause").with_value("message", "session not found")
        ])
    );

    let failing_sid = 301;
    pty_sessions.insert_failing_session_for_test(failing_sid);
    let failing_res = tauri::async_runtime::block_on(write_agent_session_terminal_blocking(
        WriteAgentSessionTerminalInput {
            project_id: 1,
            session_id: failing_sid,
            data: "x".to_string(),
        },
        pty_sessions.clone(),
    ));
    let _ = pty_sessions.kill(failing_sid);
    let failing_err = failing_res.expect_err("failing writer should fail");
    assert_eq!(
        failing_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(failing_err.reason.as_deref(), Some("noActiveTerminal"));
    assert_eq!(failing_err.message, expected_message);
    assert_non_empty_cause(&failing_err);

    let join_err = tauri::async_runtime::block_on(run_agent_session_terminal_write_blocking(
        || -> Result<(), _> { panic!("boom in agent write blocking") },
    ))
    .expect_err("blocking panic should map to JoinError");
    assert_eq!(
        join_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(join_err.reason.as_deref(), Some("noActiveTerminal"));
    assert_eq!(join_err.message, expected_message);
    assert_non_empty_cause(&join_err);
}

#[test]
fn resize_and_subscribe_agent_session_terminal_blocking_handle_success_missing_and_concurrency() {
    let pty_sessions = PtySessionManager::new();
    let sid = 401;
    let _buf = pty_sessions.insert_capturing_session_for_test(sid);
    let expected_message = inactive_terminal_error(String::new()).message;

    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();

    let (resize_res, subscribe_res, stalled_res) = tauri::async_runtime::block_on(async {
        let stalled_handle =
            tauri::async_runtime::spawn(run_agent_session_terminal_write_blocking(move || {
                entered_tx.send(()).expect("signal entered");
                release_rx
                    .recv_timeout(Duration::from_secs(5))
                    .expect("wait for release");
                Ok(())
            }));

        entered_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("stalled task should enter blocking pool");

        let resize_res = resize_agent_session_terminal_blocking(
            ResizeAgentSessionTerminalInput {
                project_id: 1,
                session_id: sid,
                rows: 40,
                cols: 120,
            },
            pty_sessions.clone(),
        )
        .await;

        let subscribe_res = subscribe_agent_session_terminal_output_blocking(
            SubscribeAgentSessionTerminalOutputInput {
                project_id: 1,
                session_id: sid,
            },
            pty_sessions.clone(),
        )
        .await;

        release_tx.send(()).expect("release stalled task");
        let stalled_res = stalled_handle.await.expect("join stalled task");
        (resize_res, subscribe_res, stalled_res)
    });

    stalled_res.expect("stalled task should finish");
    resize_res.expect("resize should succeed on active capturing session");
    subscribe_res.expect("subscribe should succeed on active session");
    let _ = pty_sessions.kill(sid);

    let missing_resize_err =
        tauri::async_runtime::block_on(resize_agent_session_terminal_blocking(
            ResizeAgentSessionTerminalInput {
                project_id: 1,
                session_id: -999,
                rows: 24,
                cols: 80,
            },
            pty_sessions.clone(),
        ))
        .expect_err("resize on missing session should fail");
    assert_eq!(
        missing_resize_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        missing_resize_err.reason.as_deref(),
        Some("noActiveTerminal")
    );
    assert_eq!(missing_resize_err.message, expected_message);

    // 缺失会话订阅保持既有幂等语义（返回 Ok(())）。
    tauri::async_runtime::block_on(subscribe_agent_session_terminal_output_blocking(
        SubscribeAgentSessionTerminalOutputInput {
            project_id: 1,
            session_id: -999,
        },
        pty_sessions,
    ))
    .expect("subscribe on missing session should remain no-op ok");
}
