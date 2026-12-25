//! `AntigravityStreamingTransport` 独立 `owner`、断环释放与进程组回收测试。

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::session_runtime::{
    attach_transport_handlers, SessionState,
};
use crate::agent::antigravity_streaming::session_test_support::base_config;
use crate::agent::antigravity_streaming::subagent_watcher::SubagentWatcher;
use crate::agent::antigravity_streaming::transient_retry::RetryCoordinator;
use crate::types::agent_session_stream::AgentStreamEvent;

fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while !check() {
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(5));
    }
    true
}

fn process_is_reaped(pid: u32) -> bool {
    // POSIX `kill -0` 对僵尸进程仍返回 0；只有父进程完成 wait() 回收后才返回非 0。
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| !status.success())
        .unwrap_or(false)
}

#[cfg(unix)]
fn write_executable_script(path: &Path, contents: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, contents).expect("write script failed");
    let mut perms = fs::metadata(path).expect("read metadata").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod script failed");
}

#[cfg(unix)]
fn kill_pid_if_alive(pid: u32) {
    if let Ok(raw_pid) = i32::try_from(pid) {
        if raw_pid > 0 {
            // SAFETY: 已校验 raw_pid > 0，仅在测试失败收尾时清理残留进程。
            unsafe {
                let _ = libc::kill(raw_pid, libc::SIGKILL);
            }
        }
    }
}

fn cleanup_remaining_child(child_slot: &Arc<Mutex<Option<Child>>>) {
    if let Some(mut child) = child_slot.lock().ok().and_then(|mut guard| guard.take()) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn child_pid(child_slot: &Arc<Mutex<Option<Child>>>) -> u32 {
    child_slot
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(Child::id))
        .expect("spawn should store child pid")
}

#[cfg(unix)]
fn attach_session_fixture(
    transport: &AntigravityStreamingTransport,
    script: &Path,
    cwd: &Path,
    parent_id: &str,
    turn_id: Option<&str>,
) -> (Arc<SubagentWatcher>, Arc<Mutex<Vec<AgentStreamEvent>>>) {
    let event_log = Arc::new(Mutex::new(Vec::new()));
    let cfg = base_config(script, cwd, Arc::clone(&event_log));
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id(parent_id.into());
    if let Some(tid) = turn_id {
        let _ = mapper.begin_turn(tid.into());
    }
    let state = Arc::new(Mutex::new(SessionState {
        session_id: Some(parent_id.into()),
        mapper,
        ..SessionState::default()
    }));
    let emitter = AcpSessionEmitter::new(
        Arc::clone(&state),
        cfg.broadcaster.clone(),
        cfg.project_id,
        cfg.session_id,
        Some(Arc::clone(&event_log)),
    );
    let retry = Arc::new(RetryCoordinator::default());
    let watcher = Arc::new(SubagentWatcher::start(
        parent_id.into(),
        transport.client(),
        Arc::clone(&state),
        emitter.clone(),
        cfg.clone(),
        false,
    ));
    if let Ok(mut guard) = state.lock() {
        guard.watcher = Some(Arc::downgrade(&watcher));
        guard.retry = Some(Arc::downgrade(&retry));
    }
    attach_transport_handlers(transport, &state, &emitter, &cfg, &watcher, &retry);
    (watcher, event_log)
}

#[test]
fn drop_reaps_running_child_even_while_child_arc_is_cloned() {
    let transport =
        AntigravityStreamingTransport::spawn("sh", &["-c".into(), "sleep 30".into()], None)
            .expect("spawn sleep child");
    let child_slot = Arc::clone(&transport.child);
    let state_ref = Arc::clone(&transport.state);
    let pid = child_pid(&child_slot);

    drop(transport);

    let closed_set = state_ref
        .closed
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    let stdin_closed = state_ref.stdin.lock().map(|g| g.is_none()).unwrap_or(false);
    let slot_is_none = child_slot.lock().map(|g| g.is_none()).unwrap_or(false);
    let reaped = process_is_reaped(pid);
    if !reaped || !slot_is_none {
        cleanup_remaining_child(&child_slot);
    }
    assert!(closed_set, "drop must mark transport closed");
    assert!(stdin_closed, "drop must close child stdin");
    assert!(slot_is_none, "drop must clear child slot");
    assert!(
        reaped,
        "last transport drop must reap child {pid} even while child Arc is cloned"
    );
}

#[test]
fn shutdown_clears_notification_request_and_exit_handlers() {
    let transport =
        AntigravityStreamingTransport::spawn("sh", &["-c".into(), "sleep 30".into()], None)
            .expect("spawn sleep child");
    let (notif_token, req_token, exit_token) = (Arc::new(()), Arc::new(()), Arc::new(()));

    let notif_captured = Arc::clone(&notif_token);
    transport.set_notification_handler(Arc::new(move |_, _| {
        let _keep = &notif_captured;
    }));
    let req_captured = Arc::clone(&req_token);
    transport.set_request_handler(Arc::new(move |_, _, _| {
        let _keep = &req_captured;
        Ok(json!({}))
    }));
    let exit_captured = Arc::clone(&exit_token);
    transport.set_exit_handler(Arc::new(move |_| {
        let _keep = &exit_captured;
    }));

    assert_eq!(Arc::strong_count(&notif_token), 2);
    assert_eq!(Arc::strong_count(&req_token), 2);
    assert_eq!(Arc::strong_count(&exit_token), 2);

    transport.shutdown();

    let n = Arc::strong_count(&notif_token);
    let r = Arc::strong_count(&req_token);
    let e = Arc::strong_count(&exit_token);
    assert_eq!(n, 1, "shutdown drops notification_handler");
    assert_eq!(r, 1, "shutdown drops request_handler");
    assert_eq!(e, 1, "shutdown drops exit_state.handler");
}

#[cfg(unix)]
#[test]
fn stdout_eof_with_lingering_child_allows_concurrent_shutdown_to_kill_and_wait() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script_path = temp_dir.path().join("eof_linger.sh");
    write_executable_script(
        &script_path,
        "#!/bin/sh\nprintf '{\"jsonrpc\":\"2.0\",\"method\":\"ready\",\"params\":{}}\\n'\nexec >&-\nexec sleep 5\n",
    );
    let transport = AntigravityStreamingTransport::spawn(&script_path.to_string_lossy(), &[], None)
        .expect("spawn eof_linger script");
    let ready = Arc::new(AtomicBool::new(false));
    let ready_flag = Arc::clone(&ready);
    transport.set_notification_handler(Arc::new(move |method, _| {
        if method == "ready" {
            ready_flag.store(true, Ordering::SeqCst);
        }
    }));
    let child_slot = Arc::clone(&transport.child);
    let pid = child_pid(&child_slot);

    assert!(
        wait_until(Duration::from_secs(2), || ready.load(Ordering::SeqCst)),
        "ready notification not observed"
    );
    assert!(
        wait_until(Duration::from_secs(2), || transport.is_closed()),
        "closing stdout must mark transport closed"
    );
    // 等待读线程进入 EOF 回收路径，复现并发 shutdown 场景。
    // allow-test-sleep: wait for stdout reader to enter EOF reap window before concurrent shutdown
    thread::sleep(Duration::from_millis(30));

    let shutdown_at = Instant::now();
    transport.shutdown();
    let elapsed = shutdown_at.elapsed();
    let slot_is_none = child_slot.lock().map(|g| g.is_none()).unwrap_or(false);
    let reaped = process_is_reaped(pid);
    if !reaped || !slot_is_none {
        cleanup_remaining_child(&child_slot);
    }
    assert!(slot_is_none, "shutdown must leave child slot empty");
    assert!(
        elapsed < Duration::from_millis(300),
        "concurrent shutdown should complete under 300ms, got {elapsed:?}"
    );
    assert!(
        reaped,
        "child process {pid} must be reaped when shutdown returns"
    );
}

#[cfg(unix)]
#[test]
fn drop_with_watcher_and_handlers_breaks_cycle_and_reaps_grandchild_holding_stdout() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let grandchild = temp_dir.path().join("grandchild_stdout.sh");
    let main_script = temp_dir.path().join("main_stdout.sh");
    let pid_file = temp_dir.path().join("grandchild.pid");
    write_executable_script(
        &grandchild,
        "#!/bin/sh\ntrap '' TERM\necho $$ > \"$1\"\nwhile :; do sleep 1; done\n",
    );
    write_executable_script(
        &main_script,
        "#!/bin/sh\n\"$1\" \"$2\" </dev/null 2>/dev/null &\nexec sleep 30\n",
    );
    let transport = AntigravityStreamingTransport::spawn_with_env(
        &main_script.to_string_lossy(),
        &[
            grandchild.to_string_lossy().into(),
            pid_file.to_string_lossy().into(),
        ],
        None,
        &[],
    )
    .expect("spawn main_stdout script");
    let (watcher, _log) = attach_session_fixture(
        &transport,
        &main_script,
        temp_dir.path(),
        "parent-cycle",
        None,
    );

    let weak_watcher = Arc::downgrade(&watcher);
    let state_ref = Arc::clone(&transport.state);
    let child_slot = Arc::clone(&transport.child);
    let weak_child = Arc::downgrade(&child_slot);
    let main_pid = child_pid(&child_slot);
    let ready = wait_until(Duration::from_secs(5), || {
        fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
            .is_some()
    });
    if !ready {
        transport.shutdown();
        panic!("timed out waiting for pid file: {}", pid_file.display());
    }
    let grandchild_pid: u32 = fs::read_to_string(&pid_file)
        .expect("read pid file")
        .trim()
        .parse()
        .expect("parse grandchild pid");
    drop(child_slot);

    let started = Instant::now();
    drop(transport);
    let elapsed = started.elapsed();

    let closed_set = state_ref
        .closed
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    let stdin_closed = state_ref.stdin.lock().map(|g| g.is_none()).unwrap_or(false);
    let main_reaped = process_is_reaped(main_pid);
    let grandchild_reaped =
        wait_until(Duration::from_secs(1), || process_is_reaped(grandchild_pid));
    let reader_exited = wait_until(Duration::from_secs(1), || weak_child.strong_count() == 0);
    drop(watcher);
    let watcher_released = weak_watcher.upgrade().is_none();

    if !main_reaped || !grandchild_reaped || !watcher_released {
        clear_handlers(&state_ref);
        if !main_reaped {
            kill_pid_if_alive(main_pid);
        }
        if !grandchild_reaped {
            kill_pid_if_alive(grandchild_pid);
        }
    }

    assert!(
        closed_set,
        "drop must trigger shutdown and mark transport closed"
    );
    assert!(stdin_closed, "drop must close child stdin");
    assert!(main_reaped, "main process {main_pid} must be reaped");
    assert!(
        grandchild_reaped,
        "grandchild process {grandchild_pid} must be killed and reaped"
    );
    assert!(reader_exited, "stdout reader thread must exit");
    assert!(
        watcher_released,
        "SubagentWatcher must be released with no reference cycle once dropped"
    );
    assert!(
        elapsed < Duration::from_millis(300),
        "drop with grandchild holding stdout should finish under 300ms, got {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn exit_handler_reads_stderr_tail_on_unexpected_exit() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script = temp_dir.path().join("crash_with_stderr.sh");
    write_executable_script(
        &script,
        "#!/bin/sh\necho 'boom stderr detail' >&2\nsleep 0.05\nexit 3\n",
    );
    let transport = AntigravityStreamingTransport::spawn(&script.to_string_lossy(), &[], None)
        .expect("spawn crash script");
    let (watcher, event_log) = attach_session_fixture(
        &transport,
        &script,
        temp_dir.path(),
        "parent-exit",
        Some("t-exit"),
    );

    let failed_error = wait_until(Duration::from_secs(2), || {
        event_log.lock().ok().is_some_and(|events| {
            events.iter().any(|event| {
                matches!(
                    event,
                    AgentStreamEvent::TurnFailed { error, .. }
                        if error.contains("stdout EOF") && error.contains("boom stderr detail")
                )
            })
        })
    });
    let observed = event_log.lock().expect("event log").clone();
    assert!(
        failed_error,
        "exit handler must include stderr_tail in TurnFailed error, got {observed:?}"
    );
    watcher.stop_and_join();
    transport.shutdown();
}

#[cfg(unix)]
#[test]
fn stdout_invalid_utf8_reaps_hanging_child_quickly() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script_path = temp_dir.path().join("invalid_utf8.sh");
    write_executable_script(
        &script_path,
        "#!/bin/sh\nprintf '\\377\\376\\n'\nexec sleep 5\n",
    );
    let transport = AntigravityStreamingTransport::spawn(&script_path.to_string_lossy(), &[], None)
        .expect("spawn invalid_utf8 script");
    let child_slot = Arc::clone(&transport.child);
    let pid = child_pid(&child_slot);
    assert!(
        wait_until(Duration::from_secs(2), || transport.is_closed()),
        "invalid UTF-8 stdout must mark transport closed"
    );
    let closed_at = Instant::now();
    let reaped = wait_until(Duration::from_secs(2), || {
        child_slot.lock().map(|g| g.is_none()).unwrap_or(false)
    });
    let elapsed = closed_at.elapsed();
    let os_reaped = process_is_reaped(pid);
    if !reaped || !os_reaped {
        cleanup_remaining_child(&child_slot);
    }
    assert!(reaped, "invalid UTF-8 stdout must clear child slot");
    assert!(
        elapsed < Duration::from_millis(300),
        "invalid UTF-8 stdout must kill+wait immediately, got {elapsed:?}"
    );
    assert!(
        os_reaped,
        "child process {pid} must be reaped on read error"
    );
}

#[cfg(unix)]
#[test]
fn handlers_tolerate_dropped_watcher_on_notification_and_exit() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script = temp_dir.path().join("notify_then_exit.sh");
    write_executable_script(
        &script,
        "#!/bin/sh\nread _\nprintf '{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"p-dead\",\"update\":{\"sessionUpdate\":\"usage_update\",\"used\":1,\"size\":10}}}\\n'\necho 'late stderr' >&2\nsleep 0.05\nexit 2\n",
    );
    let transport = AntigravityStreamingTransport::spawn(&script.to_string_lossy(), &[], None)
        .expect("spawn script");
    let (watcher, event_log) = attach_session_fixture(
        &transport,
        &script,
        temp_dir.path(),
        "p-dead",
        Some("t-dead"),
    );
    let weak_watcher = Arc::downgrade(&watcher);
    watcher.stop_and_join();
    drop(watcher);
    assert!(
        weak_watcher.upgrade().is_none(),
        "watcher must drop immediately while transport handlers remain attached"
    );
    transport.notify("go", json!({})).expect("trigger child");
    let (mut saw_usage, mut saw_failed) = (false, false);
    let _ = wait_until(Duration::from_secs(2), || {
        event_log.lock().ok().is_some_and(|events| {
            saw_usage = events
                .iter()
                .any(|event| matches!(event, AgentStreamEvent::UsageUpdated { .. }));
            saw_failed = events.iter().any(|event| {
                matches!(
                    event,
                    AgentStreamEvent::TurnFailed { error, .. }
                        if error.contains("stdout EOF") && error.contains("late stderr")
                )
            });
            saw_usage && saw_failed
        })
    });
    let observed = event_log.lock().expect("event log").clone();
    assert!(
        saw_usage,
        "notification handler must emit UsageUpdated without watcher, got {observed:?}"
    );
    assert!(
        saw_failed,
        "exit handler must still emit TurnFailed without watcher, got {observed:?}"
    );
    transport.shutdown();
}

#[test]
fn client_fallbacks_handle_poisoned_locks() {
    let state = Arc::new(TransportState {
        pending: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        request_handler: Mutex::new(None),
        exit_state: Mutex::new(ExitState::default()),
        stderr_buffer: Mutex::new("buffered".into()),
        closed: Mutex::new(None),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
    });
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _g1 = state.stderr_buffer.lock().expect("lock stderr");
        let _g2 = state.closed.lock().expect("lock closed");
        panic!("poison locks");
    }));
    let client = AntigravityTransportClient { state };
    assert_eq!(client.stderr_tail(), "");
    assert!(client.is_closed());
}
