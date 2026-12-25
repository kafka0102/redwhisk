use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};

pub const DEFAULT_LOOKUP_TIMEOUT: Duration = Duration::from_secs(2);
/// nvm 等写在 `.zshrc` 的 hook 在无 TTY 时会卡住或自报 timeout；
/// 走 PTY 解析交互式 `$PATH` 的总预算（多次尝试共享，见 `command_detector`）。
///
/// 真实 `.zshrc`（nvm / compinit / pyenv / rbenv / 多条 PATH export）空闲约 1–3s，
/// 重载机器实测 5–15s，负载 100+ 时可达 40s。预算给到 45s 才能覆盖重载场景；
/// 此前 15s 一旦被越过，调用方只能拿到缺 nvm 目录的降级 PATH，spawn 出的终端与
/// Agent 会话随即报 `env: node: No such file or directory` / `codex: No such file
/// or directory`。
pub const INTERACTIVE_PATH_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Debug)]
pub enum LookupProcessError {
    Spawn(String),
    Timeout,
    Wait(String),
}

/// 跑短命令并在超时后杀掉，stdin 接 `/dev/null`，避免交互式 shell 卡在 TTY。
pub fn output_with_timeout(
    mut command: Command,
    timeout: Duration,
) -> Result<Output, LookupProcessError> {
    crate::agent::child_process_reaper::configure_process_group(&mut command);
    command.stdin(Stdio::null());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| LookupProcessError::Spawn(error.to_string()))?;
    let (mut stdout, mut stderr) =
        crate::agent::child_process_reaper::take_piped_stdout_stderr(&mut child)
            .map_err(|message| LookupProcessError::Wait(message.to_string()))?;
    let stdout_thread = thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout.read_to_end(&mut buffer);
        buffer
    });
    let stderr_thread = thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stderr.read_to_end(&mut buffer);
        buffer
    });

    let status = collect_output_with_timeout_using(
        &mut child,
        stdout_thread,
        stderr_thread,
        timeout,
        Child::try_wait,
    );
    status
}

fn collect_output_with_timeout_using<F>(
    child: &mut Child,
    stdout_thread: thread::JoinHandle<Vec<u8>>,
    stderr_thread: thread::JoinHandle<Vec<u8>>,
    timeout: Duration,
    mut try_wait_fn: F,
) -> Result<Output, LookupProcessError>
where
    F: FnMut(&mut Child) -> std::io::Result<Option<ExitStatus>>,
{
    let started = Instant::now();
    let status = loop {
        match try_wait_fn(child) {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < timeout => {
                thread::sleep(Duration::from_millis(15));
            }
            Ok(None) => {
                crate::agent::child_process_reaper::force_kill_and_wait_child_group(child);
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(LookupProcessError::Timeout);
            }
            Err(error) => {
                crate::agent::child_process_reaper::force_kill_and_wait_child_group(child);
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(LookupProcessError::Wait(error.to_string()));
            }
        }
    };

    Ok(Output {
        status,
        stdout: stdout_thread.join().unwrap_or_default(),
        stderr: stderr_thread.join().unwrap_or_default(),
    })
}

impl LookupProcessError {
    pub fn to_lookup_message(self, command: &str) -> String {
        match self {
            LookupProcessError::Timeout => {
                format!("查找命令超时：{}。", command)
            }
            LookupProcessError::Spawn(message) | LookupProcessError::Wait(message) => message,
        }
    }
}

/// 从 shell 探测输出中取出 PATH 标记值，忽略 prompt / PTY 控制序列。
pub fn extract_marked_path(output: &[u8], marker: &str) -> Option<OsString> {
    let text = String::from_utf8_lossy(output);
    let rest = text.split(marker).nth(1)?;
    let value = rest
        .split(|ch| ch == '\n' || ch == '\r')
        .next()
        .unwrap_or("")
        .trim();
    if value.is_empty() {
        None
    } else {
        Some(OsString::from(value))
    }
}

pub(super) fn find_byte_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

pub(super) fn parse_environment_entries(environment_bytes: &[u8]) -> Vec<(OsString, OsString)> {
    environment_bytes
        .split(|byte| *byte == b'\0')
        .filter_map(|entry| {
            if entry.is_empty() {
                return None;
            }

            let entry = String::from_utf8_lossy(entry);
            let (key, value) = entry.split_once('=')?;
            Some((OsString::from(key), OsString::from(value)))
        })
        .collect()
}

pub(super) fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

/// 在伪终端里跑短命令并在超时后杀掉。
///
/// 交互式 `.zshrc`（nvm 等）依赖 TTY；管道 + stdin=/dev/null 会让 nvm 报 timeout，
/// 进而拿不到完整 PATH。PTY 与真实项目终端一致，才能解析出 pnpm 所在目录。
pub fn output_on_pty_with_timeout(
    program: &str,
    args: &[&str],
    environment_overrides: &[(&str, &OsStr)],
    timeout: Duration,
) -> Result<Vec<u8>, LookupProcessError> {
    output_on_pty_with_timeout_using(program, args, environment_overrides, timeout, |master| {
        master.try_clone_reader().map_err(|error| error.to_string())
    })
}

struct PtyChildGuard {
    child: Option<Box<dyn portable_pty::Child + Send + Sync>>,
    killer: Option<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
}

impl PtyChildGuard {
    fn new(child: Box<dyn portable_pty::Child + Send + Sync>) -> Self {
        let killer = child.clone_killer();
        Self {
            child: Some(child),
            killer: Some(killer),
        }
    }

    fn disarm(
        mut self,
    ) -> (
        Box<dyn portable_pty::Child + Send + Sync>,
        Box<dyn portable_pty::ChildKiller + Send + Sync>,
    ) {
        (
            self.child.take().expect("PTY child still present"),
            self.killer.take().expect("PTY killer still present"),
        )
    }
}

impl Drop for PtyChildGuard {
    fn drop(&mut self) {
        if let Some(mut killer) = self.killer.take() {
            let _ = killer.kill();
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
    }
}

fn output_on_pty_with_timeout_using<F>(
    program: &str,
    args: &[&str],
    environment_overrides: &[(&str, &OsStr)],
    timeout: Duration,
    clone_reader: F,
) -> Result<Vec<u8>, LookupProcessError>
where
    F: FnOnce(&dyn portable_pty::MasterPty) -> Result<Box<dyn Read + Send>, String>,
{
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| LookupProcessError::Spawn(error.to_string()))?;
    let mut builder = CommandBuilder::new(program);
    for arg in args {
        builder.arg(arg);
    }
    for (key, value) in environment_overrides {
        builder.env(*key, value);
    }
    builder.env("TERM", "xterm-256color");

    let child = pair
        .slave
        .spawn_command(builder)
        .map_err(|error| LookupProcessError::Spawn(error.to_string()))?;
    let child_guard = PtyChildGuard::new(child);
    drop(pair.slave);
    let mut reader = clone_reader(pair.master.as_ref()).map_err(LookupProcessError::Wait)?;
    let (mut child, mut killer) = child_guard.disarm();

    let reader_thread = thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = reader.read_to_end(&mut buffer);
        buffer
    });

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < timeout => {
                thread::sleep(Duration::from_millis(15));
            }
            Ok(None) => {
                let _ = killer.kill();
                let _ = child.wait();
                let _ = reader_thread.join();
                return Err(LookupProcessError::Timeout);
            }
            Err(error) => {
                let _ = killer.kill();
                let _ = child.wait();
                let _ = reader_thread.join();
                return Err(LookupProcessError::Wait(error.to_string()));
            }
        }
    }

    Ok(reader_thread.join().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn output_with_timeout_kills_hanging_process() {
        let mut command = Command::new("sleep");
        command.arg("20");
        let started = Instant::now();
        let error = output_with_timeout(command, Duration::from_millis(250)).expect_err("timeout");
        assert!(matches!(error, LookupProcessError::Timeout));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "超时后应立刻返回，实际 {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn output_with_timeout_returns_successful_output() {
        let mut command = Command::new("/bin/echo");
        command.arg("redwhisk-lookup");
        let output = output_with_timeout(command, Duration::from_secs(2)).expect("echo");
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "redwhisk-lookup"
        );
    }

    #[test]
    fn extract_marked_path_ignores_prompt_noise() {
        let output = b"\x1b[1m%\x1b[0m\r\n__REDWHISK_LOOKUP_PATH__=/opt/bin:/usr/bin\r\nmore";
        assert_eq!(
            extract_marked_path(output, "__REDWHISK_LOOKUP_PATH__=").as_deref(),
            Some(std::ffi::OsStr::new("/opt/bin:/usr/bin"))
        );
    }

    #[cfg(unix)]
    fn process_is_reaped(pid: u32) -> bool {
        let Ok(raw_pid) = i32::try_from(pid) else {
            return false;
        };
        if raw_pid <= 0 {
            return false;
        }
        let rc = unsafe { libc::kill(raw_pid, 0) };
        rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }

    #[cfg(unix)]
    fn wait_for_pid_file(path: &std::path::Path, timeout: Duration) -> u32 {
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(content) = std::fs::read_to_string(path) {
                if let Ok(pid) = content.trim().parse::<u32>() {
                    return pid;
                }
            }
            assert!(Instant::now() < deadline, "timed out waiting for pid file");
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[cfg(unix)]
    struct PidCleanupGuard(Vec<u32>);

    #[cfg(unix)]
    impl Drop for PidCleanupGuard {
        fn drop(&mut self) {
            for pid in self.0.drain(..) {
                if let Ok(raw_pid) = i32::try_from(pid) {
                    if raw_pid > 0 {
                        unsafe {
                            let _ = libc::kill(raw_pid, libc::SIGKILL);
                        }
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn output_with_timeout_kills_grandchild_group_on_timeout() {
        let dir = tempfile::tempdir().expect("temp dir");
        let pid_file = dir.path().join("grandchild.pid");
        let script = format!("sleep 20 & echo $! > '{}'; wait", pid_file.display());
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &script]);
        let error = output_with_timeout(command, Duration::from_millis(250)).expect_err("timeout");
        assert!(matches!(error, LookupProcessError::Timeout));
        let grandchild_pid = wait_for_pid_file(&pid_file, Duration::from_secs(1));
        let _cleanup = PidCleanupGuard(vec![grandchild_pid]);
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut reaped = process_is_reaped(grandchild_pid);
        while !reaped && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(15));
            reaped = process_is_reaped(grandchild_pid);
        }
        assert!(
            reaped,
            "grandchild {grandchild_pid} must be terminated on timeout"
        );
    }

    #[cfg(unix)]
    #[test]
    fn collect_output_with_timeout_reaps_child_and_joins_threads_on_try_wait_error() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let mut command = Command::new("sleep");
        command
            .arg("20")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().expect("spawn sleep");
        let pid = child.id();
        let _cleanup = PidCleanupGuard(vec![pid]);
        let mut stdout = child.stdout.take().expect("stdout");
        let mut stderr = child.stderr.take().expect("stderr");
        let stdout_done = Arc::new(AtomicBool::new(false));
        let stderr_done = Arc::new(AtomicBool::new(false));
        let stdout_flag = Arc::clone(&stdout_done);
        let stderr_flag = Arc::clone(&stderr_done);
        let stdout_thread = thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = stdout.read_to_end(&mut buffer);
            stdout_flag.store(true, Ordering::Release);
            buffer
        });
        let stderr_thread = thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = stderr.read_to_end(&mut buffer);
            stderr_flag.store(true, Ordering::Release);
            buffer
        });

        let error = collect_output_with_timeout_using(
            &mut child,
            stdout_thread,
            stderr_thread,
            Duration::from_secs(2),
            |_| Err(std::io::Error::other("injected try_wait error")),
        )
        .expect_err("try_wait error must fail");
        assert!(matches!(error, LookupProcessError::Wait(_)));
        assert!(
            process_is_reaped(pid),
            "child {pid} must be reaped on try_wait error"
        );
        assert!(
            stdout_done.load(Ordering::Acquire),
            "stdout thread must be joined"
        );
        assert!(
            stderr_done.load(Ordering::Acquire),
            "stderr thread must be joined"
        );
    }

    #[cfg(unix)]
    #[test]
    fn output_on_pty_with_timeout_reaps_child_when_clone_reader_fails() {
        let dir = tempfile::tempdir().expect("temp dir");
        let pid_file = dir.path().join("pty-child.pid");
        let script = format!("echo $$ > '{}'; exec sleep 20", pid_file.display());
        let captured_pid = std::cell::Cell::new(None);
        let result = output_on_pty_with_timeout_using(
            "/bin/sh",
            &["-c", &script],
            &[],
            Duration::from_secs(2),
            |_| {
                let pid = wait_for_pid_file(&pid_file, Duration::from_secs(2));
                captured_pid.set(Some(pid));
                Err("injected clone reader failure".to_string())
            },
        );
        let pid = captured_pid
            .get()
            .expect("child pid captured before clone failure");
        let _cleanup = PidCleanupGuard(vec![pid]);
        let error = result.expect_err("clone reader failure must return Err");
        assert!(matches!(error, LookupProcessError::Wait(_)));
        assert!(
            process_is_reaped(pid),
            "PTY child {pid} must be reaped on clone reader error"
        );
    }
}
