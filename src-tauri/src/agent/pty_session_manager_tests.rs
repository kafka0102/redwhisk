use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{
    accepts_proactive_theme_osc, PtyCommandMode, PtySessionManager, PtySpawnRequest,
    TerminalBackgroundTheme,
};
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::pty_osc_color_reply::format_theme_osc_color_reports;
use crate::agent::test_support::pty_test_lock;

#[test]
fn kill_project_terminates_only_target_project_sessions() {
    let manager = PtySessionManager::new();
    manager.insert_capturing_session_for_project_for_test(11, 7, true);
    manager.insert_capturing_session_for_project_for_test(22, 9, true);

    let killed = manager.kill_project(7);

    assert_eq!(killed, vec![11]);
    assert_eq!(manager.kill_project(7), vec![11]);
    assert_eq!(manager.kill_project(9), vec![22]);
}

#[test]
fn kill_project_without_registered_sessions_is_noop() {
    let manager = PtySessionManager::new();
    manager.insert_capturing_session_for_project_for_test(11, 7, true);

    assert!(manager.kill_project(404).is_empty());
    assert!(manager.kill_project(404).is_empty());
}

#[test]
fn kill_project_tolerates_failing_kill_without_blocking_others() {
    let manager = PtySessionManager::new();
    manager.insert_capturing_session_for_project_for_test(11, 7, true);
    manager.insert_capturing_session_for_project_for_test(22, 7, true);
    manager.insert_capturing_session_for_project_for_test(33, 9, true);
    manager.fail_kill_for_session_for_test(11);

    assert_eq!(manager.kill_project(7), vec![22]);
    assert_eq!(manager.kill_project(9), vec![33]);
}

#[test]
fn registered_project_ids_lists_each_project_once() {
    let manager = PtySessionManager::new();
    assert!(manager.registered_project_ids().is_empty());

    manager.insert_capturing_session_for_project_for_test(11, 7, true);
    manager.insert_capturing_session_for_project_for_test(22, 7, true);
    manager.insert_capturing_session_for_project_for_test(33, 9, true);

    assert_eq!(manager.registered_project_ids(), vec![7, 9]);

    let _ = manager.kill_project(7);
    let _ = manager.kill_project(9);
}

#[cfg(unix)]
#[test]
fn title_sink_captures_osc_title_on_exec_replace_without_output_subscribers() {
    let _env_guard = pty_test_lock();
    let _pin = pin_test_interactive_shell_path(Some(std::ffi::OsString::from(
        "/usr/bin:/bin:/usr/sbin:/sbin",
    )));

    let temp = tempfile::tempdir().expect("temp dir");
    let manager = PtySessionManager::new();
    let captured: Arc<Mutex<Vec<(i64, i64, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = Arc::clone(&captured);
    manager.set_title_sink(move |project_id, session_id, title| {
        captured_clone
            .lock()
            .expect("lock captured")
            .push((project_id, session_id, title));
    });

    let exec_log = temp.path().join("exec-title.log");
    let pending_exec = manager
        .spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::ExecReplace,
            command: "sh -c 'sleep 0.15; printf \"\\033]0;Captured PTY Title\\007\"; sleep 0.2'"
                .to_string(),
            working_dir: temp.path().to_string_lossy().to_string(),
            log_path: exec_log.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 50,
            startup_check_interval_ms: 10,
            extra_env: Vec::new(),
        })
        .expect("spawn exec_replace");
    manager
        .register_for_project(12, 34, pending_exec, |_| {})
        .expect("register exec");

    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if !captured.lock().expect("lock captured").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }

    assert_eq!(
        *captured.lock().expect("lock captured"),
        vec![(12, 34, "Captured PTY Title".to_string())]
    );

    // InteractiveRun (project shell) must not trigger title_sink.
    let interactive_log = temp.path().join("interactive-title.log");
    let pending_interactive = manager
        .spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::InteractiveRun,
            command: "printf '\\033]0;Shell Title\\007'".to_string(),
            working_dir: temp.path().to_string_lossy().to_string(),
            log_path: interactive_log.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 50,
            startup_check_interval_ms: 10,
            extra_env: Vec::new(),
        })
        .expect("spawn interactive");
    manager
        .register_for_project(12, 35, pending_interactive, |_| {})
        .expect("register interactive");
    std::thread::sleep(Duration::from_millis(200));
    let _ = manager.kill(34);
    let _ = manager.kill(35);

    assert_eq!(
        *captured.lock().expect("lock captured"),
        vec![(12, 34, "Captured PTY Title".to_string())]
    );
}

#[test]
fn queue_output_chunk_does_not_coalesce_across_restore_boundary() {
    use std::sync::atomic::{AtomicU64, Ordering};

    let manager = PtySessionManager::new();
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_clone = Arc::clone(&emitted);
    manager.set_output_sink(move |event| {
        emitted_clone.lock().expect("lock emitted").push(event);
    });

    let boundary = AtomicU64::new(5);
    super::queue_output_chunk(&manager.store, 1, 78, 5, b"in-restore-", &boundary);
    super::queue_output_chunk(&manager.store, 1, 78, 6, b"after-restore", &boundary);
    super::flush_pending_session(&manager.store, 78);

    let events = emitted.lock().expect("lock emitted");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].sequence, 5);
    assert_eq!(events[0].data, b"in-restore-");
    assert_eq!(events[1].sequence, 6);
    assert_eq!(events[1].data, b"after-restore");

    // restore_delta updates restore_boundary_sequence and flushes stale pending <= sequence.
    drop(events);
    emitted.lock().expect("lock emitted").clear();
    manager.insert_capturing_session_for_project_for_test(79, 1, true);
    {
        let sessions = manager.store.sessions.lock().expect("lock sessions");
        let handle = sessions.get(&79).expect("session 79");
        handle
            .restore_buffer
            .lock()
            .expect("lock restore")
            .push(10, b"delta-part");
        super::queue_output_chunk(
            &manager.store,
            1,
            79,
            10,
            b"delta-part",
            &handle.restore_boundary_sequence,
        );
    }

    let delta = manager.restore_delta(79, Some(9)).expect("restore delta");
    assert_eq!(delta.sequence, 10);
    assert_eq!(delta.delta.as_deref(), Some(b"delta-part".as_slice()));

    {
        let sessions = manager.store.sessions.lock().expect("lock sessions");
        let handle = sessions.get(&79).expect("session 79");
        assert_eq!(handle.restore_boundary_sequence.load(Ordering::Acquire), 10);
        super::queue_output_chunk(
            &manager.store,
            1,
            79,
            11,
            b"live-part",
            &handle.restore_boundary_sequence,
        );
    }
    super::flush_pending_session(&manager.store, 79);

    let events = emitted.lock().expect("lock emitted");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].sequence, 10);
    assert_eq!(events[0].data, b"delta-part");
    assert_eq!(events[1].sequence, 11);
    assert_eq!(events[1].data, b"live-part");

    let _ = manager.kill(79);
}

#[test]
fn coalesce_thread_flushes_pending_chunk_via_condvar_without_manual_flush() {
    use std::sync::atomic::AtomicU64;

    let manager = PtySessionManager::new();
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_clone = Arc::clone(&emitted);
    manager.set_output_sink(move |event| {
        emitted_clone.lock().expect("lock emitted").push(event);
    });

    let boundary = AtomicU64::new(0);
    super::queue_output_chunk(&manager.store, 3, 101, 1, b"coalesced-chunk", &boundary);

    let deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < deadline {
        if !emitted.lock().expect("lock emitted").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(2));
    }

    let events = emitted.lock().expect("lock emitted");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].session_id, 101);
    assert_eq!(events[0].data, b"coalesced-chunk");
}

#[test]
fn coalesce_thread_exits_only_after_last_manager_clone_drops() {
    use std::sync::atomic::AtomicU64;

    let manager_1 = PtySessionManager::new();
    let manager_2 = manager_1.clone();
    let weak_store = Arc::downgrade(&manager_1.store);

    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_clone = Arc::clone(&emitted);
    manager_2.set_output_sink(move |event| {
        emitted_clone.lock().expect("lock emitted").push(event);
    });

    drop(manager_1);
    std::thread::sleep(Duration::from_millis(25));
    assert!(
        weak_store.strong_count() > 0,
        "coalesce thread must stay alive while another PtySessionManager clone exists"
    );

    let boundary = AtomicU64::new(0);
    super::queue_output_chunk(&manager_2.store, 3, 102, 1, b"still-alive", &boundary);
    let flush_deadline = Instant::now() + Duration::from_millis(250);
    while Instant::now() < flush_deadline {
        if !emitted.lock().expect("lock emitted").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(emitted.lock().expect("lock emitted").len(), 1);

    drop(manager_2);
    let exit_deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < exit_deadline {
        if weak_store.strong_count() == 0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(
        weak_store.strong_count(),
        0,
        "coalesce thread must exit after last PtySessionManager clone drops"
    );
}

#[test]
fn coalesce_thread_re_waits_remaining_window_on_early_wakeup() {
    let manager = PtySessionManager::new();
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_clone = Arc::clone(&emitted);
    manager.set_output_sink(move |event| {
        emitted_clone.lock().expect("lock emitted").push(event);
    });

    {
        let mut pending = manager
            .store
            .pending_emits
            .lock()
            .expect("lock pending_emits");
        pending.entries.insert(
            103,
            super::PendingEmit {
                project_id: 3,
                session_id: 103,
                sequence: 1,
                data: b"delayed-window".to_vec(),
                first_at: Instant::now() + Duration::from_millis(30),
            },
        );
    }
    manager.store.coalesce_cvar.notify_one();

    std::thread::sleep(Duration::from_millis(12));
    assert!(
        emitted.lock().expect("lock emitted").is_empty(),
        "early wakeup before EMIT_COALESCE_MAX_MS must re-wait instead of flushing prematurely"
    );

    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline {
        if !emitted.lock().expect("lock emitted").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    let events = emitted.lock().expect("lock emitted");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].session_id, 103);
    assert_eq!(events[0].data, b"delayed-window");
}

#[test]
fn grok_tui_does_not_accept_proactive_theme_osc() {
    assert!(!accepts_proactive_theme_osc(
        PtyCommandMode::ExecReplace,
        "grok"
    ));
    assert!(!accepts_proactive_theme_osc(
        PtyCommandMode::ExecReplace,
        "/opt/homebrew/bin/grok --always-approve"
    ));
    assert!(!accepts_proactive_theme_osc(
        PtyCommandMode::ExecReplace,
        "\"/usr/local/bin/grok\""
    ));
    assert!(accepts_proactive_theme_osc(
        PtyCommandMode::ExecReplace,
        "codex"
    ));
    assert!(accepts_proactive_theme_osc(
        PtyCommandMode::ExecReplace,
        "/usr/local/bin/claude"
    ));
    assert!(!accepts_proactive_theme_osc(
        PtyCommandMode::InteractiveRun,
        "zsh"
    ));
    assert!(!accepts_proactive_theme_osc(
        PtyCommandMode::InteractiveRun,
        "grok"
    ));
}

#[test]
fn set_theme_swallows_writer_errors_and_continues() {
    let manager = PtySessionManager::new();
    manager.insert_failing_session_for_test(1);
    let ok_buf = manager.insert_capturing_session_for_test(2);

    manager.set_theme(TerminalBackgroundTheme::Light);

    let expected = format_theme_osc_color_reports(TerminalBackgroundTheme::Light);
    assert_eq!(
        ok_buf.lock().expect("ok buf").as_slice(),
        expected.as_slice()
    );
    assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);

    let _ = manager.kill(1);
    let _ = manager.kill(2);
}

#[cfg(unix)]
#[test]
fn exit_sinks_run_with_session_id_before_on_exit_on_process_exit() {
    let _env_guard = pty_test_lock();
    let _pin = pin_test_interactive_shell_path(Some(std::ffi::OsString::from(
        "/usr/bin:/bin:/usr/sbin:/sbin",
    )));

    let temp = tempfile::tempdir().expect("temp dir");
    let manager = PtySessionManager::new();
    let timeline: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

    let tl_sink1 = Arc::clone(&timeline);
    manager.add_exit_sink(Arc::new(move |session_id| {
        tl_sink1
            .lock()
            .expect("lock timeline")
            .push(format!("sink1:{session_id}"));
    }));

    let tl_sink2 = Arc::clone(&timeline);
    manager.add_exit_sink(Arc::new(move |session_id| {
        tl_sink2
            .lock()
            .expect("lock timeline")
            .push(format!("sink2:{session_id}"));
    }));

    let log_path = temp.path().join("exit-sink-order.log");
    let pending = manager
        .spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::ExecReplace,
            command: "sh -c 'printf \"done\\n\"'".to_string(),
            working_dir: temp.path().to_string_lossy().to_string(),
            log_path: log_path.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 50,
            startup_check_interval_ms: 10,
            extra_env: Vec::new(),
        })
        .expect("spawn exec_replace");

    let tl_exit = Arc::clone(&timeline);
    let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
    manager
        .register_for_project(9, 456, pending, move |status| {
            tl_exit
                .lock()
                .expect("lock timeline")
                .push(format!("on_exit:{:?}", status.exit_code));
            let _ = done_tx.send(());
        })
        .expect("register_for_project");

    done_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("wait for process exit");

    assert_eq!(
        *timeline.lock().expect("lock timeline"),
        vec![
            "sink1:456".to_string(),
            "sink2:456".to_string(),
            "on_exit:Some(0)".to_string(),
        ]
    );
}
