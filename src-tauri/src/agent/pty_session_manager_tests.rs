use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{PtyCommandMode, PtySessionManager, PtySpawnRequest};
use crate::agent::command_detector::pin_test_interactive_shell_path;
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
