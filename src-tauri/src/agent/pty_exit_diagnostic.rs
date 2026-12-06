const EARLY_EXIT_COMMAND_MAX_CHARS: usize = 160;
const EARLY_EXIT_OUTPUT_MAX_CHARS: usize = 240;

pub(crate) fn format_pty_early_exit_error(
    command: &str,
    exit_code: u32,
    raw_output: &[u8],
) -> String {
    let output_excerpt = summarize_pty_output(raw_output, EARLY_EXIT_OUTPUT_MAX_CHARS);
    if !output_excerpt.is_empty() {
        return format!("exited early with code {exit_code}: {output_excerpt}");
    }
    let command_excerpt = truncate_with_ellipsis(command.trim(), EARLY_EXIT_COMMAND_MAX_CHARS);
    format!("{command_excerpt} exited early with code {exit_code}")
}

fn summarize_pty_output(raw_output: &[u8], max_chars: usize) -> String {
    let text = String::from_utf8_lossy(raw_output);
    let stripped = crate::agent::command_verifier::strip_ansi_escapes(&text);
    let lines: Vec<&str> = stripped
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    truncate_with_ellipsis(&lines.join(" | "), max_chars)
}

fn truncate_with_ellipsis(text: &str, max_chars: usize) -> String {
    let mut iter = text.chars();
    let collected: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{collected}...")
    } else {
        collected
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use crate::agent::command_detector::pin_test_interactive_shell_path;
    use crate::agent::pty_session_manager::{PtyCommandMode, PtySessionManager, PtySpawnRequest};
    use crate::agent::test_support::pty_test_lock;

    use super::*;

    struct TestEnvGuard(Vec<(&'static str, Option<OsString>)>);

    impl TestEnvGuard {
        fn set(vars: &[(&'static str, &std::path::Path)]) -> Self {
            let mut saved = Vec::with_capacity(vars.len());
            for (key, value) in vars {
                saved.push((*key, std::env::var_os(key)));
                std::env::set_var(key, value);
            }
            Self(saved)
        }
    }

    impl Drop for TestEnvGuard {
        fn drop(&mut self) {
            for (key, prev) in self.0.drain(..) {
                match prev {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    #[test]
    fn format_pty_early_exit_error_strips_ansi_and_falls_back_to_command() {
        let with_ansi = format_pty_early_exit_error(
            "agy --model foo",
            127,
            b"\x1b[31mzsh:1: command not found: agy\x1b[0m\r\n",
        );
        assert_eq!(
            with_ansi,
            "exited early with code 127: zsh:1: command not found: agy"
        );

        let long_cmd = format!("agy -i '{}'", "x".repeat(220));
        let without_output = format_pty_early_exit_error(&long_cmd, 1, b"   \r\n");
        assert!(without_output.contains("exited early with code 1"));
        assert!(without_output.len() < 210);
    }

    #[cfg(unix)]
    #[test]
    fn spawn_pending_surfaces_early_exit_pty_stderr_and_exit_code() {
        let _pty_guard = pty_test_lock();
        let _pin =
            pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
        let temp = tempfile::tempdir().expect("temp dir");
        let empty_home = temp.path().join("empty-home");
        fs::create_dir_all(&empty_home).expect("empty home");
        let _env_guard = TestEnvGuard::set(&[
            ("SHELL", std::path::Path::new("/bin/sh")),
            ("HOME", &empty_home),
        ]);
        let script = temp.path().join("early-exit.sh");
        fs::write(
            &script,
            "#!/bin/sh\nprintf 'zsh:1: command not found: nonexistent-agy-cmd\\n' >&2\nexit 127\n",
        )
        .expect("write script");
        let mut perms = fs::metadata(&script).expect("meta").permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).expect("chmod");

        let manager = PtySessionManager::new();
        let log_path = temp.path().join("early-exit.log");
        let error = manager
            .spawn_pending(&PtySpawnRequest {
                mode: PtyCommandMode::ExecReplace,
                command: script.to_string_lossy().to_string(),
                working_dir: temp.path().to_string_lossy().to_string(),
                log_path: log_path.to_string_lossy().to_string(),
                discard_log: false,
                initial_prompt: None,
                rows: 24,
                cols: 80,
                startup_check_total_ms: 2000,
                startup_check_interval_ms: 25,
                extra_env: Vec::new(),
            })
            .err()
            .expect("early exit command must return Err");

        assert!(error.contains("127"), "missing exit code: {error}");
        assert!(
            error.contains("command not found: nonexistent-agy-cmd"),
            "missing PTY stderr in error: {error}"
        );
    }
}
