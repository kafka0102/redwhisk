use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::agent::command_detector::resolve_interactive_shell_path;

use super::state_machine::ScriptOutcome;

pub const MAX_SCRIPT_OUTPUT_BYTES: usize = 8 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const KILL_GRACE_STEPS: usize = 4;
const KILL_GRACE_STEP: Duration = Duration::from_millis(50);

pub fn run_script(
    command: &str,
    workspace_path: Option<&str>,
    timeout_sec: i64,
    cancel_flag: &AtomicBool,
) -> ScriptOutcome {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return ScriptOutcome::SpawnError {
            message: "Script command must not be empty.".to_string(),
        };
    }
    let Some(workdir) = workspace_path.map(str::trim).filter(|p| !p.is_empty()) else {
        return ScriptOutcome::SpawnError {
            message: "Script workspace directory is not configured.".to_string(),
        };
    };
    if !Path::new(workdir).is_dir() {
        return ScriptOutcome::SpawnError {
            message: format!("Script workspace directory does not exist: {workdir}"),
        };
    }

    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c")
        .arg(trimmed)
        .current_dir(workdir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(interactive_path) = resolve_interactive_shell_path() {
        cmd.env("PATH", interactive_path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            return ScriptOutcome::SpawnError {
                message: format!("Failed to spawn script: {err}"),
            };
        }
    };
    let pid = child.id();
    let stdout_reader = spawn_limited_reader(child.stdout.take());
    let stderr_reader = spawn_limited_reader(child.stderr.take());

    let deadline = Duration::from_secs(timeout_sec.max(1) as u64);
    let started = Instant::now();

    loop {
        if cancel_flag.load(Ordering::Acquire) {
            kill_process_group(pid, &mut child);
            let output = collect_outputs(stdout_reader, stderr_reader);
            return ScriptOutcome::SpawnError {
                message: if output.is_empty() {
                    "Script execution cancelled.".to_string()
                } else {
                    format!("Script execution cancelled.\n{output}")
                },
            };
        }

        match child.try_wait() {
            Ok(Some(status)) => {
                let output = collect_outputs(stdout_reader, stderr_reader);
                return ScriptOutcome::Exited {
                    exit_code: status.code().unwrap_or(-1),
                    output,
                };
            }
            Ok(None) => {
                if started.elapsed() >= deadline {
                    kill_process_group(pid, &mut child);
                    let output = collect_outputs(stdout_reader, stderr_reader);
                    return ScriptOutcome::TimedOut { output };
                }
                thread::sleep(POLL_INTERVAL);
            }
            Err(err) => {
                kill_process_group(pid, &mut child);
                let _ = collect_outputs(stdout_reader, stderr_reader);
                return ScriptOutcome::SpawnError {
                    message: format!("Failed to monitor script process: {err}"),
                };
            }
        }
    }
}

fn spawn_limited_reader<R: Read + Send + 'static>(stream: Option<R>) -> JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let Some(mut reader) = stream else {
            return Vec::new();
        };
        let mut captured = Vec::new();
        let mut buf = [0u8; 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if captured.len() < MAX_SCRIPT_OUTPUT_BYTES {
                        let remaining = MAX_SCRIPT_OUTPUT_BYTES - captured.len();
                        captured.extend_from_slice(&buf[..n.min(remaining)]);
                    }
                }
            }
        }
        captured
    })
}

fn collect_outputs(stdout: JoinHandle<Vec<u8>>, stderr: JoinHandle<Vec<u8>>) -> String {
    let out_bytes = stdout.join().unwrap_or_default();
    let err_bytes = stderr.join().unwrap_or_default();
    let out = String::from_utf8_lossy(&out_bytes).into_owned();
    let err = String::from_utf8_lossy(&err_bytes).into_owned();
    let combined = match (out.trim().is_empty(), err.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => out,
        (true, false) => err,
        (false, false) => format!("{out}\n[stderr]\n{err}"),
    };
    truncate_utf8_bytes(&combined, MAX_SCRIPT_OUTPUT_BYTES)
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

fn kill_process_group(pid: u32, child: &mut Child) {
    #[cfg(unix)]
    if pid > 0 {
        let pgid = format!("-{pid}");
        let _ = Command::new("kill")
            .args(["-TERM", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        for _ in 0..KILL_GRACE_STEPS {
            if matches!(child.try_wait(), Ok(Some(_))) {
                break;
            }
            thread::sleep(KILL_GRACE_STEP);
        }
        let _ = Command::new("kill")
            .args(["-KILL", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
    }
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::command_detector::pin_test_interactive_shell_path;
    use crate::agent::test_support::pty_test_lock;
    use std::ffi::OsString;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn script_runner_inherits_interactive_path_and_falls_back_when_none() {
        let _lock = pty_test_lock();
        let dir = tempfile::tempdir().unwrap();
        let bin_dir = dir.path().join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let tool = bin_dir.join("rw_probe_tool");
        fs::write(&tool, "#!/bin/sh\necho probed-tool-ok\n").unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();

        let original_path = std::env::var_os("PATH").unwrap_or_default();
        let custom_path = format!("{}:{}", bin_dir.display(), original_path.to_string_lossy());
        let _pin = pin_test_interactive_shell_path(Some(OsString::from(custom_path)));
        let cancel = AtomicBool::new(false);
        let outcome = run_script(
            "rw_probe_tool",
            Some(&dir.path().to_string_lossy()),
            5,
            &cancel,
        );
        match outcome {
            ScriptOutcome::Exited { exit_code, output } => {
                assert_eq!(exit_code, 0);
                assert!(output.contains("probed-tool-ok"), "got: {output}");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
        drop(_pin);

        let _pin_none = pin_test_interactive_shell_path(None);
        let fallback = run_script(
            "echo inherited-ok",
            Some(&dir.path().to_string_lossy()),
            5,
            &cancel,
        );
        assert!(matches!(
            fallback,
            ScriptOutcome::Exited { exit_code: 0, .. }
        ));
    }

    #[test]
    fn script_runner_truncates_large_output_to_8kb() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = AtomicBool::new(false);
        let outcome = run_script(
            "awk 'BEGIN { for (i = 0; i < 12000; i++) printf \"x\" }'",
            Some(&dir.path().to_string_lossy()),
            5,
            &cancel,
        );
        match outcome {
            ScriptOutcome::Exited { exit_code, output } => {
                assert_eq!(exit_code, 0);
                assert_eq!(output.len(), MAX_SCRIPT_OUTPUT_BYTES);
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }

    #[test]
    fn script_runner_timeout_kills_process_group_without_orphans() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("child.pid");
        let cmd = format!("sleep 30 & echo $! > \"{}\"; wait", pid_file.display());
        let cancel = AtomicBool::new(false);
        let outcome = run_script(&cmd, Some(&dir.path().to_string_lossy()), 1, &cancel);
        assert!(
            matches!(outcome, ScriptOutcome::TimedOut { .. }),
            "got: {outcome:?}"
        );

        let child_pid: i32 = fs::read_to_string(&pid_file)
            .expect("child pid written")
            .trim()
            .parse()
            .expect("valid pid");
        thread::sleep(Duration::from_millis(100));
        let alive = Command::new("kill")
            .args(["-0", &child_pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(
            !alive,
            "grandchild sleep process {child_pid} leaked after timeout"
        );
    }

    #[test]
    fn script_runner_cancel_flag_kills_running_process_group_quickly() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("cancel-child.pid");
        let cmd = format!("sleep 30 & echo $! > \"{}\"; wait", pid_file.display());
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let cancel_trigger = std::sync::Arc::clone(&cancel);
        let pid_wait_path = pid_file.clone();
        let trigger = thread::spawn(move || {
            let start_wait = Instant::now();
            while !pid_wait_path.exists()
                || fs::read_to_string(&pid_wait_path)
                    .map(|s| s.trim().is_empty())
                    .unwrap_or(true)
            {
                assert!(start_wait.elapsed() < Duration::from_secs(3));
                thread::sleep(Duration::from_millis(15));
            }
            cancel_trigger.store(true, Ordering::Release);
        });

        let started = Instant::now();
        let outcome = run_script(&cmd, Some(&dir.path().to_string_lossy()), 30, &cancel);
        let elapsed = started.elapsed();
        trigger.join().unwrap();

        assert!(
            elapsed < Duration::from_secs(5),
            "cancellation took too long: {elapsed:?}"
        );
        match outcome {
            ScriptOutcome::SpawnError { message } => {
                assert!(
                    message.contains("Script execution cancelled."),
                    "unexpected cancel message: {message}"
                );
            }
            other => panic!("expected cancellation SpawnError, got: {other:?}"),
        }

        let child_pid: i32 = fs::read_to_string(&pid_file)
            .expect("child pid written")
            .trim()
            .parse()
            .expect("valid pid");
        thread::sleep(Duration::from_millis(100));
        let alive = Command::new("kill")
            .args(["-0", &child_pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(
            !alive,
            "grandchild sleep process {child_pid} leaked after cancel"
        );
    }
}
