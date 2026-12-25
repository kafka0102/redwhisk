//! `OpenCodeTransport` 独立 `owner`、非 `owner` stderr 句柄断环与进程组回收测试。

#[cfg(unix)]
use std::fs;
#[cfg(unix)]
use std::path::Path;
#[cfg(unix)]
use std::time::{Duration, Instant};

use super::*;

#[cfg(unix)]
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

#[cfg(unix)]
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

#[cfg(unix)]
fn cleanup_remaining_child(child_slot: &Arc<Mutex<Option<Child>>>) {
    if let Some(mut child) = child_slot.lock().ok().and_then(|mut guard| guard.take()) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(unix)]
fn child_pid(child_slot: &Arc<Mutex<Option<Child>>>) -> u32 {
    child_slot
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(Child::id))
        .expect("spawn should store child pid")
}

#[cfg(unix)]
#[test]
fn drop_with_cloned_child_and_eof_thread_reaps_grandchild_holding_stdout() {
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
    let transport = OpenCodeTransport::spawn_with_env(
        &main_script.to_string_lossy(),
        &[
            grandchild.to_string_lossy().into(),
            pid_file.to_string_lossy().into(),
        ],
        None,
        &[],
    )
    .expect("spawn main_stdout script");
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

    let eof_rx = transport.subscribe_eof();
    let stderr_handle = transport.stderr_tail_handle();
    let eof_reason: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let eof_reason_ref = Arc::clone(&eof_reason);
    let eof_thread = thread::spawn(move || {
        let received = eof_rx.recv().ok();
        let _tail = stderr_handle.stderr_tail();
        if let Ok(mut guard) = eof_reason_ref.lock() {
            *guard = received;
        }
    });

    let started = Instant::now();
    drop(transport);
    let elapsed = started.elapsed();

    let closed_set = state_ref
        .closed
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    let stdin_closed = state_ref.stdin.lock().map(|g| g.is_none()).unwrap_or(false);
    let slot_is_none = child_slot.lock().map(|g| g.is_none()).unwrap_or(false);
    drop(child_slot);
    let main_reaped = process_is_reaped(main_pid);
    let grandchild_reaped =
        wait_until(Duration::from_secs(1), || process_is_reaped(grandchild_pid));
    let reader_exited = wait_until(Duration::from_secs(1), || weak_child.strong_count() == 0);
    let eof_exited = wait_until(Duration::from_secs(1), || eof_thread.is_finished());

    if !main_reaped {
        kill_pid_if_alive(main_pid);
    }
    if !grandchild_reaped {
        kill_pid_if_alive(grandchild_pid);
    }
    if !main_reaped || !grandchild_reaped {
        if let Some(child) = weak_child.upgrade() {
            cleanup_remaining_child(&child);
        }
    }
    let received_reason = if eof_exited {
        let _ = eof_thread.join();
        eof_reason.lock().ok().and_then(|g| g.clone())
    } else {
        let _ = wait_until(Duration::from_secs(1), || eof_thread.is_finished());
        let _ = eof_thread.join();
        None
    };

    assert!(closed_set, "drop must mark transport closed");
    assert!(stdin_closed, "drop must close child stdin");
    assert!(slot_is_none, "drop must clear child slot");
    assert!(main_reaped, "main process {main_pid} must be reaped");
    assert!(
        grandchild_reaped,
        "grandchild process {grandchild_pid} must be killed and reaped"
    );
    assert!(reader_exited, "stdout reader thread must exit");
    assert!(eof_exited, "eof listener thread must exit");
    assert!(
        matches!(received_reason.as_deref(), Some(r) if !r.is_empty() && r != "stdout EOF"),
        "eof reason must reflect client shutdown, got {received_reason:?}"
    );
    assert!(
        elapsed < Duration::from_millis(300),
        "drop with grandchild holding stdout should finish under 300ms, got {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn stdout_eof_with_lingering_child_allows_concurrent_shutdown_to_kill_and_wait() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script_path = temp_dir.path().join("eof_linger.sh");
    write_executable_script(&script_path, "#!/bin/sh\nexec >&-\nexec sleep 5\n");
    let transport = OpenCodeTransport::spawn(&script_path.to_string_lossy(), &[], None)
        .expect("spawn eof_linger script");
    let child_slot = Arc::clone(&transport.child);
    let pid = child_pid(&child_slot);

    assert!(
        wait_until(Duration::from_secs(5), || transport.is_closed()),
        "closing stdout must mark transport closed"
    );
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
fn stdout_invalid_utf8_reaps_hanging_child_quickly() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script_path = temp_dir.path().join("invalid_utf8.sh");
    write_executable_script(
        &script_path,
        "#!/bin/sh\nprintf '\\377\\376\\n'\nexec sleep 5\n",
    );
    let transport = OpenCodeTransport::spawn(&script_path.to_string_lossy(), &[], None)
        .expect("spawn invalid_utf8 script");
    let child_slot = Arc::clone(&transport.child);
    let pid = child_pid(&child_slot);
    assert!(
        wait_until(Duration::from_secs(5), || transport.is_closed()),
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
fn unexpected_exit_reads_stderr_tail_via_handle() {
    let temp_dir = tempfile::tempdir().expect("create temp dir");
    let script = temp_dir.path().join("crash_with_stderr.sh");
    write_executable_script(
        &script,
        "#!/bin/sh\necho 'boom stderr detail' >&2\nsleep 0.05\nexit 3\n",
    );
    let transport =
        OpenCodeTransport::spawn(&script.to_string_lossy(), &[], None).expect("spawn crash script");
    let eof_rx = transport.subscribe_eof();
    let stderr_handle = transport.stderr_tail_handle();

    let reason = eof_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("expected stdout EOF notification");
    assert_eq!(reason, "stdout EOF");
    let saw_stderr = wait_until(Duration::from_secs(2), || {
        stderr_handle.stderr_tail().contains("boom stderr detail")
    });
    let tail = stderr_handle.stderr_tail();
    assert!(
        saw_stderr,
        "non-owner stderr handle must expose stderr output, got {tail:?}"
    );
}

#[test]
fn stderr_tail_handle_returns_empty_on_poisoned_lock() {
    let buffer = Arc::new(Mutex::new("buffered".to_string()));
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _guard = buffer.lock().expect("lock stderr buffer");
        panic!("poison lock");
    }));
    let handle = StderrTailHandle(buffer);
    assert_eq!(handle.stderr_tail(), "");
}
