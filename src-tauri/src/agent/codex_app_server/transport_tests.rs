use super::*;
use serde_json::json;

#[test]
fn split_command_line_preserves_program_and_args() {
    let (program, args) = split_command_line("codex --dangerously-bypass-approvals-and-sandbox");

    assert_eq!(program, "codex");
    assert_eq!(args, vec!["--dangerously-bypass-approvals-and-sandbox"]);
}

#[test]
fn dispatch_response_routes_result_to_pending() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let (tx, rx) = mpsc::channel();
    state
        .pending
        .lock()
        .unwrap()
        .insert(42, PendingRequest { sender: Some(tx) });

    dispatch_message(
        &state,
        json!({ "id": 42, "result": { "thread": { "id": "thr_1" } } }),
    );

    let result = rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
    assert_eq!(result.unwrap()["thread"]["id"], "thr_1");
}

#[test]
fn dispatch_response_routes_error_to_pending() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let (tx, rx) = mpsc::channel();
    state
        .pending
        .lock()
        .unwrap()
        .insert(7, PendingRequest { sender: Some(tx) });

    dispatch_message(&state, json!({ "id": 7, "error": { "message": "boom" } }));

    let result = rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
    match result {
        Err(CodexAppServerError::ServerError { message }) => assert_eq!(message, "boom"),
        other => panic!("期望 ServerError，实际 {other:?}"),
    }
}

#[test]
fn dispatch_notification_invokes_handler() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let captured: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_for_handler = Arc::clone(&captured);
    let handler: NotificationHandler = Arc::new(move |method, params| {
        captured_for_handler
            .lock()
            .unwrap()
            .push((method.to_string(), params.clone()));
    });
    if let Ok(mut notification_handler) = state.notification_handler.lock() {
        *notification_handler = Some(handler);
    }

    dispatch_message(
        &state,
        json!({ "method": "turn/started", "params": { "turn": { "id": "t1" } } }),
    );

    let captured = captured.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].0, "turn/started");
    assert_eq!(captured[0].1["turn"]["id"], "t1");
}

fn wait_until_child_reaped(
    child_slot: &Arc<Mutex<Option<Child>>>,
    timeout: std::time::Duration,
) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let reaped = child_slot
            .lock()
            .map(|guard| guard.is_none())
            .unwrap_or(false);
        if reaped || std::time::Instant::now() >= deadline {
            return reaped;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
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
fn write_executable_script(path: &std::path::Path, contents: &str) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(error) = std::fs::write(path, contents) {
        panic!("write script failed: {error}");
    }
    let mut perms = match std::fs::metadata(path) {
        Ok(metadata) => metadata.permissions(),
        Err(error) => panic!("read script metadata failed: {error}"),
    };
    perms.set_mode(0o755);
    if let Err(error) = std::fs::set_permissions(path, perms) {
        panic!("chmod script failed: {error}");
    }
}

fn cleanup_remaining_child(child_slot: &Arc<Mutex<Option<Child>>>) {
    let remaining = child_slot.lock().ok().and_then(|mut guard| guard.take());
    if let Some(mut child) = remaining {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[test]
fn stdout_eof_reaps_child_without_drop() {
    let transport = match CodexTransport::spawn("sh -c exit", None) {
        Ok(transport) => transport,
        Err(error) => panic!("spawn sh 失败: {error}"),
    };
    let child_slot = Arc::clone(&transport.child);

    let reaped = wait_until_child_reaped(&child_slot, std::time::Duration::from_secs(2));
    if !reaped {
        cleanup_remaining_child(&child_slot);
    }
    assert!(
        reaped,
        "未触发 Drop/shutdown 时，stdout EOF 后 child 槽位应被 reap 为 None"
    );

    // 回收后再次 shutdown 与 drop 必须安全无操作。
    transport.shutdown();
    let still_none = child_slot
        .lock()
        .map(|guard| guard.is_none())
        .unwrap_or(false);
    assert!(still_none, "回收后再次 shutdown 不应改变空槽位");
    drop(transport);
}

#[test]
fn drop_reaps_running_child_even_while_child_arc_is_cloned() {
    let transport = match CodexTransport::spawn("sh -c cat", None) {
        Ok(transport) => transport,
        Err(error) => panic!("spawn cat 失败: {error}"),
    };
    let child_slot = Arc::clone(&transport.child);

    drop(transport);

    let reaped = child_slot
        .lock()
        .map(|guard| guard.is_none())
        .unwrap_or(false);
    if !reaped {
        cleanup_remaining_child(&child_slot);
    }
    assert!(
        reaped,
        "最后一个 CodexTransport drop 时即使 child Arc 被共享也应 kill+wait 回收"
    );
}

#[cfg(unix)]
#[test]
fn stdout_invalid_utf8_reaps_hanging_child_quickly() {
    let Ok(temp_dir) = tempfile::tempdir() else {
        panic!("create temp dir failed");
    };
    let script_path = temp_dir.path().join("invalid_utf8.sh");
    write_executable_script(
        &script_path,
        "#!/bin/sh\nprintf '\\377\\376\\n'\nexec sleep 5\n",
    );
    let transport = match CodexTransport::spawn(&script_path.to_string_lossy(), None) {
        Ok(transport) => transport,
        Err(error) => panic!("spawn invalid_utf8 script 失败: {error}"),
    };
    let child_slot = Arc::clone(&transport.child);
    let Some(pid) = child_slot
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(Child::id))
    else {
        panic!("spawn 后应持有子进程 PID");
    };
    let closed_deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while !transport.is_closed() && std::time::Instant::now() < closed_deadline {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(
        transport.is_closed(),
        "非 UTF-8 stdout 应触发读线程关闭标记"
    );
    let closed_at = std::time::Instant::now();

    let reaped = wait_until_child_reaped(&child_slot, std::time::Duration::from_secs(2));
    let elapsed = closed_at.elapsed();
    if !reaped {
        cleanup_remaining_child(&child_slot);
    }
    assert!(reaped, "非 UTF-8 stdout 报错后应回收槽位为 None");
    assert!(
        elapsed < std::time::Duration::from_millis(300),
        "非 UTF-8 stdout 报错后应立即 kill+wait 而非等待宽限期，实际 {elapsed:?}"
    );
    assert!(
        process_is_reaped(pid),
        "非 UTF-8 stdout 报错后槽位变 None 时 OS 进程 {pid} 必须已完成 wait() 回收"
    );
    transport.shutdown();
    drop(transport);
}

#[cfg(unix)]
#[test]
fn stdout_eof_with_lingering_child_allows_concurrent_shutdown_to_kill_and_wait() {
    let Ok(temp_dir) = tempfile::tempdir() else {
        panic!("create temp dir failed");
    };
    let script_path = temp_dir.path().join("eof_linger.sh");
    write_executable_script(
        &script_path,
        "#!/bin/sh\nprintf '{\"method\":\"ready\",\"params\":{}}\\n'\nexec >&-\nexec sleep 5\n",
    );
    let transport = match CodexTransport::spawn(&script_path.to_string_lossy(), None) {
        Ok(transport) => transport,
        Err(error) => panic!("spawn eof_linger script 失败: {error}"),
    };
    let (ready_tx, ready_rx) = mpsc::channel::<()>();
    transport.set_notification_handler(Arc::new(move |method, _| {
        if method == "ready" {
            let _ = ready_tx.send(());
        }
    }));
    let child_slot = Arc::clone(&transport.child);
    let Some(pid) = child_slot
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(Child::id))
    else {
        panic!("spawn 后应持有子进程 PID");
    };

    if let Err(error) = ready_rx.recv_timeout(std::time::Duration::from_secs(2)) {
        cleanup_remaining_child(&child_slot);
        panic!("未收到 ready 通知: {error}");
    }
    let closed_deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while !transport.is_closed() && std::time::Instant::now() < closed_deadline {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(
        transport.is_closed(),
        "关闭 stdout 后应触发读线程 EOF 关闭标记"
    );
    // 等待读线程进入 reap_child(false) 路径，复现并发 shutdown 场景。
    std::thread::sleep(std::time::Duration::from_millis(30));

    let shutdown_at = std::time::Instant::now();
    transport.shutdown();
    let elapsed = shutdown_at.elapsed();
    let slot_is_none = child_slot
        .lock()
        .map(|guard| guard.is_none())
        .unwrap_or(false);
    let reaped = process_is_reaped(pid);
    if !reaped {
        cleanup_remaining_child(&child_slot);
    }
    assert!(slot_is_none, "shutdown 返回时槽位必须已为 None");
    assert!(
        elapsed < std::time::Duration::from_millis(300),
        "并发 shutdown 应立即 kill+wait 回收，不应等待宽限期，实际 {elapsed:?}"
    );
    assert!(
        reaped,
        "shutdown 返回时 OS 进程 {pid} 必须已完成 wait() 回收，不得因读线程提前 take() 而遗留存活进程"
    );
    drop(transport);
}

#[cfg(unix)]
fn wait_until_condition(timeout: std::time::Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while !check() {
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    true
}

#[cfg(unix)]
fn kill_pid_if_alive(pid: u32) {
    if let Ok(raw_pid) = i32::try_from(pid) {
        if raw_pid > 0 {
            unsafe {
                let _ = libc::kill(raw_pid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(unix)]
fn spawn_grandchild_holding_stdout(
    temp_dir: &std::path::Path,
) -> (
    CodexTransport,
    u32,
    u32,
    Arc<Mutex<Option<Child>>>,
    std::sync::Weak<Mutex<Option<Child>>>,
) {
    let grandchild = temp_dir.join("grandchild_stdout.sh");
    let main_script = temp_dir.join("main_stdout.sh");
    let pid_file = temp_dir.join("grandchild.pid");
    write_executable_script(
        &grandchild,
        "#!/bin/sh\ntrap '' TERM\necho $$ > \"$1\"\nwhile :; do sleep 1; done\n",
    );
    // CodexTransport appends "app-server" as $1 before extra_args ($2, $3).
    write_executable_script(
        &main_script,
        "#!/bin/sh\n\"$2\" \"$3\" </dev/null 2>/dev/null &\nexec sleep 30\n",
    );
    let transport = CodexTransport::spawn_with_options(
        &main_script.to_string_lossy(),
        None,
        &[
            grandchild.to_string_lossy().into(),
            pid_file.to_string_lossy().into(),
        ],
        &[],
    )
    .expect("spawn main_stdout script failed");
    let child_slot = Arc::clone(&transport.child);
    let weak_child = Arc::downgrade(&child_slot);
    let main_pid = child_slot
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(Child::id))
        .expect("spawn should store child pid");
    let ready = wait_until_condition(std::time::Duration::from_secs(5), || {
        std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
            .is_some()
    });
    if !ready {
        transport.shutdown();
        panic!("timed out waiting for pid file: {}", pid_file.display());
    }
    let grandchild_pid: u32 = std::fs::read_to_string(&pid_file)
        .expect("read pid file")
        .trim()
        .parse()
        .expect("parse grandchild pid");
    (transport, main_pid, grandchild_pid, child_slot, weak_child)
}

#[cfg(unix)]
fn assert_grandchild_cleaned_up(
    label: &str,
    main_pid: u32,
    grandchild_pid: u32,
    weak_child: &std::sync::Weak<Mutex<Option<Child>>>,
    elapsed: std::time::Duration,
) {
    let main_reaped = process_is_reaped(main_pid);
    let grandchild_reaped = wait_until_condition(std::time::Duration::from_secs(1), || {
        process_is_reaped(grandchild_pid)
    });
    let reader_exited = wait_until_condition(std::time::Duration::from_secs(1), || {
        weak_child.strong_count() == 0
    });
    if !main_reaped {
        kill_pid_if_alive(main_pid);
    }
    if !grandchild_reaped {
        kill_pid_if_alive(grandchild_pid);
    }
    assert!(
        main_reaped,
        "{label}: main process {main_pid} must be reaped"
    );
    assert!(
        grandchild_reaped,
        "{label}: grandchild {grandchild_pid} must be killed"
    );
    assert!(reader_exited, "{label}: stdout reader thread must exit");
    assert!(
        elapsed < std::time::Duration::from_millis(300),
        "{label} took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn shutdown_kills_grandchild_holding_stdout_and_exits_reader() {
    let temp_dir = tempfile::tempdir().expect("create temp dir failed");
    let (transport, main_pid, grandchild_pid, child_slot, weak_child) =
        spawn_grandchild_holding_stdout(temp_dir.path());
    let started = std::time::Instant::now();
    transport.shutdown();
    let elapsed = started.elapsed();
    drop(child_slot);
    drop(transport);
    assert_grandchild_cleaned_up("shutdown", main_pid, grandchild_pid, &weak_child, elapsed);
}

#[cfg(unix)]
#[test]
fn drop_kills_grandchild_holding_stdout_and_exits_reader() {
    let temp_dir = tempfile::tempdir().expect("create temp dir failed");
    let (transport, main_pid, grandchild_pid, child_slot, weak_child) =
        spawn_grandchild_holding_stdout(temp_dir.path());
    drop(child_slot);
    let started = std::time::Instant::now();
    drop(transport);
    let elapsed = started.elapsed();
    assert_grandchild_cleaned_up("drop", main_pid, grandchild_pid, &weak_child, elapsed);
}
