use super::*;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

struct ChildGuard(Option<Child>);

impl ChildGuard {
    fn as_mut(&mut self) -> &mut Child {
        self.0.as_mut().expect("child should still be present")
    }

    fn pid(&self) -> u32 {
        self.0.as_ref().expect("child should still be present").id()
    }

    fn cleanup(&mut self) {
        if let Some(mut child) = self.0.take() {
            force_kill_and_wait_child_group(&mut child);
        }
    }
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        self.cleanup();
    }
}

struct SlotGuard {
    slot: Arc<Mutex<Option<Child>>>,
    #[cfg(unix)]
    pgid: Option<i32>,
    #[cfg(unix)]
    extra_pids: Vec<u32>,
}

impl Drop for SlotGuard {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid {
            send_signal_to_group(pgid, libc::SIGKILL);
        }
        #[cfg(unix)]
        for pid in &self.extra_pids {
            if let Ok(raw_pid) = i32::try_from(*pid) {
                if raw_pid > 0 {
                    unsafe {
                        let _ = libc::kill(raw_pid, libc::SIGKILL);
                    }
                }
            }
        }
        force_kill_and_wait_slot(&self.slot);
    }
}

fn process_is_reaped(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(raw_pid) = i32::try_from(pid) else {
            return false;
        };
        if raw_pid <= 0 {
            return false;
        }
        let rc = unsafe { libc::kill(raw_pid, 0) };
        rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }
    #[cfg(not(unix))]
    {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| !status.success())
            .unwrap_or(false)
    }
}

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
fn write_script(path: &Path, contents: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, contents).expect("write script failed");
    let mut perms = std::fs::metadata(path).expect("metadata").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(path, perms).expect("chmod script failed");
}

#[cfg(unix)]
fn wait_for_text(path: &Path, timeout: Duration) -> String {
    let mut value = String::new();
    let ready = wait_until(timeout, || match std::fs::read_to_string(path) {
        Ok(text) if !text.trim().is_empty() => {
            value = text.trim().to_string();
            true
        }
        _ => false,
    });
    assert!(ready, "timed out waiting for {}", path.display());
    value
}

#[cfg(unix)]
fn spawn_with_stdio(stdin: Stdio, stdout: Stdio, stderr: Stdio) -> ChildGuard {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", "exec sleep 30"])
        .stdin(stdin)
        .stdout(stdout)
        .stderr(stderr);
    configure_process_group(&mut cmd);
    ChildGuard(Some(cmd.spawn().expect("spawn sleep failed")))
}

#[cfg(unix)]
fn spawn_slot(mut cmd: Command) -> (Arc<Mutex<Option<Child>>>, SlotGuard, u32) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    configure_process_group(&mut cmd);
    let child = cmd.spawn().expect("spawn child failed");
    let pid = child.id();
    let slot = Arc::new(Mutex::new(Some(child)));
    let guard = SlotGuard {
        slot: Arc::clone(&slot),
        pgid: positive_pgid(pid),
        extra_pids: Vec::new(),
    };
    (slot, guard, pid)
}

#[cfg(unix)]
fn spawn_shell_slot(script: &str) -> (Arc<Mutex<Option<Child>>>, SlotGuard, u32) {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", script]);
    spawn_slot(cmd)
}

#[cfg(unix)]
fn spawn_ready_script(dir: &Path, body: &str) -> (Arc<Mutex<Option<Child>>>, SlotGuard, u32) {
    let script = dir.join("script.sh");
    let ready = dir.join("ready");
    write_script(&script, body);
    let mut cmd = Command::new(&script);
    cmd.arg(&ready);
    let spawned = spawn_slot(cmd);
    assert_eq!(wait_for_text(&ready, Duration::from_secs(5)), "ready");
    spawned
}

#[cfg(unix)]
fn spawn_grandchild_case(
    dir: &Path,
    main_body: &str,
    extra_arg: Option<&Path>,
) -> (Arc<Mutex<Option<Child>>>, SlotGuard, u32, u32) {
    let grandchild = dir.join("grandchild.sh");
    let main_script = dir.join("main.sh");
    let pid_file = dir.join("grandchild.pid");
    write_script(
        &grandchild,
        "#!/bin/sh\ntrap '' TERM\necho $$ > \"$1\"\nwhile :; do sleep 1; done\n",
    );
    write_script(&main_script, main_body);
    let mut cmd = Command::new(&main_script);
    cmd.arg(&grandchild).arg(&pid_file);
    if let Some(arg) = extra_arg {
        cmd.arg(arg);
    }
    let (slot, mut guard, main_pid) = spawn_slot(cmd);
    let grandchild_pid: u32 = wait_for_text(&pid_file, Duration::from_secs(5))
        .parse()
        .expect("parse grandchild pid");
    guard.extra_pids.push(grandchild_pid);
    (slot, guard, main_pid, grandchild_pid)
}

#[cfg(unix)]
fn assert_missing_pipe_reaps_child<T>(
    stdin: Stdio,
    stdout: Stdio,
    stderr: Stdio,
    label: &str,
    take: impl FnOnce(&mut Child) -> Result<T, &'static str>,
) {
    let mut guard = spawn_with_stdio(stdin, stdout, stderr);
    let pid = guard.pid();
    let result = take(guard.as_mut());
    let reaped = process_is_reaped(pid);
    if !reaped {
        guard.cleanup();
    }
    assert!(result.is_err(), "missing {label} should return Err");
    assert!(reaped, "child {pid} must be reaped when {label} is missing");
}

#[cfg(unix)]
#[test]
fn positive_pgid_rejects_zero_and_overflow() {
    assert_eq!(positive_pgid(0), None);
    assert_eq!(positive_pgid(u32::MAX), None);
    assert_eq!(positive_pgid((i32::MAX as u32) + 1), None);
    assert_eq!(positive_pgid(1), Some(1));
    assert_eq!(positive_pgid(i32::MAX as u32), Some(i32::MAX));
}

#[cfg(unix)]
#[test]
fn killpg_probe_indicates_members_handles_zero_eperm_and_esrch() {
    assert!(killpg_probe_indicates_members(0, None));
    assert!(killpg_probe_indicates_members(-1, Some(libc::EPERM)));
    assert!(!killpg_probe_indicates_members(-1, Some(libc::ESRCH)));
    assert!(!killpg_probe_indicates_members(-1, None));
}

#[cfg(unix)]
#[test]
fn configure_process_group_assigns_child_as_group_leader() {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", "ps -o pgid= -p $$"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    configure_process_group(&mut cmd);
    let output = cmd.output().expect("spawn pgid probe failed");
    assert!(output.status.success(), "pgid probe should succeed");
    let pgid: u32 = String::from_utf8(output.stdout)
        .expect("utf8 output")
        .trim()
        .parse()
        .expect("parse pgid");
    let parent_pgid = unsafe { libc::getpgrp() } as u32;
    assert_ne!(
        pgid, parent_pgid,
        "child must not share parent pgid {parent_pgid}"
    );
}

#[cfg(unix)]
#[test]
fn take_piped_stdio_reaps_child_when_stdin_is_missing() {
    assert_missing_pipe_reaps_child(
        Stdio::null(),
        Stdio::piped(),
        Stdio::piped(),
        "stdin",
        take_piped_stdio,
    );
}

#[cfg(unix)]
#[test]
fn take_piped_stdio_reaps_child_when_stdout_is_missing() {
    assert_missing_pipe_reaps_child(
        Stdio::piped(),
        Stdio::null(),
        Stdio::piped(),
        "stdout",
        take_piped_stdio,
    );
}

#[cfg(unix)]
#[test]
fn take_piped_stdio_reaps_child_when_stderr_is_missing() {
    assert_missing_pipe_reaps_child(
        Stdio::piped(),
        Stdio::piped(),
        Stdio::null(),
        "stderr",
        take_piped_stdio,
    );
}

#[cfg(unix)]
#[test]
fn take_piped_stdout_stderr_reaps_child_when_stdout_is_missing() {
    assert_missing_pipe_reaps_child(
        Stdio::null(),
        Stdio::null(),
        Stdio::piped(),
        "stdout",
        take_piped_stdout_stderr,
    );
}

#[cfg(unix)]
#[test]
fn take_piped_stdout_stderr_reaps_child_when_stderr_is_missing() {
    assert_missing_pipe_reaps_child(
        Stdio::null(),
        Stdio::piped(),
        Stdio::null(),
        "stderr",
        take_piped_stdout_stderr,
    );
}

#[cfg(unix)]
#[test]
fn shutdown_child_group_force_kills_sigterm_ignoring_process_under_300ms() {
    let dir = tempfile::tempdir().expect("tempdir failed");
    let (slot, _guard, pid) = spawn_ready_script(
        dir.path(),
        "#!/bin/sh\ntrap '' TERM\necho ready > \"$1\"\nwhile :; do sleep 1; done\n",
    );
    let started = Instant::now();
    shutdown_child_group(&slot);
    let elapsed = started.elapsed();
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(process_is_reaped(pid), "child {pid} must be reaped");
    assert!(
        elapsed < Duration::from_millis(300),
        "shutdown took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn shutdown_child_group_kills_surviving_grandchild_after_main_exits() {
    let dir = tempfile::tempdir().expect("tempdir failed");
    let done = dir.path().join("main.done");
    let (slot, _guard, main_pid, grandchild_pid) = spawn_grandchild_case(
        dir.path(),
        "#!/bin/sh\n\"$1\" \"$2\" </dev/null >/dev/null 2>&1 &\nwhile [ ! -s \"$2\" ]; do sleep 0.01; done\necho done > \"$3\"\nexit 0\n",
        Some(&done),
    );
    assert_eq!(wait_for_text(&done, Duration::from_secs(5)), "done");
    let is_zombie = wait_until(Duration::from_secs(2), || {
        Command::new("ps")
            .args(["-o", "stat=", "-p", &main_pid.to_string()])
            .output()
            .map(|out| {
                let s = String::from_utf8_lossy(&out.stdout);
                let t = s.trim();
                !out.status.success() || t.is_empty() || t.starts_with('Z')
            })
            .unwrap_or(false)
    });
    assert!(is_zombie, "main {main_pid} should exit before shutdown");
    let started = Instant::now();
    shutdown_child_group(&slot);
    let elapsed = started.elapsed();
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(
        process_is_reaped(main_pid),
        "main {main_pid} must be reaped"
    );
    assert!(
        wait_until(Duration::from_secs(1), || process_is_reaped(grandchild_pid)),
        "grandchild {grandchild_pid} must be killed"
    );
    assert!(
        elapsed < Duration::from_millis(300),
        "cleanup took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn shutdown_child_group_terminates_sigterm_responsive_process_quickly() {
    let dir = tempfile::tempdir().expect("tempdir failed");
    let (slot, _guard, pid) = spawn_ready_script(
        dir.path(),
        "#!/bin/sh\necho ready > \"$1\"\nexec sleep 30\n",
    );
    let started = Instant::now();
    shutdown_child_group(&slot);
    let elapsed = started.elapsed();
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(process_is_reaped(pid), "child {pid} must be reaped");
    assert!(
        elapsed < Duration::from_millis(120),
        "SIGTERM-responsive child took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn shutdown_child_group_on_empty_slot_is_noop() {
    let slot = Arc::new(Mutex::new(None));
    shutdown_child_group(&slot);
    assert!(slot.lock().expect("lock slot").is_none());
}

#[cfg(unix)]
#[test]
fn reap_child_on_eof_immediately_kills_group_on_read_error() {
    let dir = tempfile::tempdir().expect("tempdir failed");
    let (slot, _guard, main_pid, grandchild_pid) = spawn_grandchild_case(
        dir.path(),
        "#!/bin/sh\n\"$1\" \"$2\" </dev/null >/dev/null 2>&1 &\nexec sleep 30\n",
        None,
    );
    let started = Instant::now();
    reap_child_on_eof(&slot, true);
    let elapsed = started.elapsed();
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(
        process_is_reaped(main_pid),
        "main {main_pid} must be reaped"
    );
    assert!(
        wait_until(Duration::from_secs(1), || process_is_reaped(grandchild_pid)),
        "grandchild {grandchild_pid} must be killed"
    );
    assert!(
        elapsed < Duration::from_millis(300),
        "read error reap took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn reap_child_on_eof_kills_lingering_child_after_grace_timeout() {
    let (slot, _guard, pid) = spawn_shell_slot("exec sleep 30");
    reap_child_on_eof(&slot, false);
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(process_is_reaped(pid), "child {pid} must be reaped");
}

#[cfg(unix)]
#[test]
fn reap_child_on_eof_reaps_exited_child_without_waiting_full_grace() {
    let (slot, _guard, pid) = spawn_shell_slot("exit 0");
    let started = Instant::now();
    reap_child_on_eof(&slot, false);
    let elapsed = started.elapsed();
    assert!(slot.lock().expect("lock slot").is_none());
    assert!(process_is_reaped(pid), "child {pid} must be reaped");
    assert!(
        elapsed < Duration::from_millis(300),
        "exited child reap took {elapsed:?}"
    );
}

#[cfg(unix)]
#[test]
fn configure_process_group_allows_interactive_shell_without_tty_stop() {
    let zsh = Path::new("/bin/zsh");
    if !zsh.exists() {
        return;
    }
    let dir = tempfile::tempdir().expect("tempdir failed");
    let mut cmd = Command::new(zsh);
    cmd.args(["-lic", "echo ok"])
        .env("HOME", dir.path())
        .env("ZDOTDIR", dir.path())
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_process_group(&mut cmd);
    let mut child = cmd.spawn().expect("spawn zsh failed");
    let started = Instant::now();
    let deadline = started + Duration::from_millis(1500);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                force_kill_and_wait_child_group(&mut child);
                panic!(
                    "interactive zsh stopped or timed out after {:?}",
                    started.elapsed()
                );
            }
            Err(err) => {
                force_kill_and_wait_child_group(&mut child);
                panic!("try_wait failed: {err}");
            }
        }
    };
    let elapsed = started.elapsed();
    let mut stdout = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        use std::io::Read;
        pipe.read_to_string(&mut stdout).expect("read stdout");
    }
    assert!(status.success(), "zsh exited with {status}");
    assert!(
        elapsed < Duration::from_millis(1500),
        "zsh took {elapsed:?}"
    );
    assert!(stdout.contains("ok"), "unexpected stdout: {stdout:?}");
}
