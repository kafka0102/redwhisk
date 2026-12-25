#[cfg(unix)]
mod unix_tests {
    use std::cell::Cell;
    use std::ffi::OsString;

    use crate::agent::command_detector::pin_test_interactive_shell_path;
    use crate::agent::pty_session_manager::{PtyCommandMode, PtySessionManager, PtySpawnRequest};
    use crate::agent::test_support::pty_test_lock;

    struct PidCleanupGuard(Option<u32>);

    impl Drop for PidCleanupGuard {
        fn drop(&mut self) {
            if let Some(pid) = self.0.take() {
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

    fn build_request(working_dir: String, log_path: String) -> PtySpawnRequest {
        PtySpawnRequest {
            command: "sleep 20".to_string(),
            initial_prompt: None,
            working_dir,
            log_path,
            rows: 24,
            cols: 80,
            mode: PtyCommandMode::ExecReplace,
            startup_check_total_ms: 200,
            startup_check_interval_ms: 25,
            discard_log: false,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn spawn_pending_reaps_child_when_log_open_fails() {
        let _env_guard = pty_test_lock();
        let _pin =
            pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
        let temp = tempfile::tempdir().expect("temp dir");
        let existing_dir_as_log = temp.path().join("log-dir");
        std::fs::create_dir(&existing_dir_as_log).expect("create log dir");
        let manager = PtySessionManager::new();
        let spawned_pid = Cell::new(None);
        let request = build_request(
            temp.path().to_string_lossy().to_string(),
            existing_dir_as_log.to_string_lossy().to_string(),
        );

        let result = manager.spawn_pending_inner(&request, |pid| spawned_pid.set(pid));
        let pid = spawned_pid.get().expect("child pid should be recorded");
        let _cleanup = PidCleanupGuard(Some(pid));

        assert!(result.is_err(), "opening a directory as log_path must fail");
        assert!(
            process_is_reaped(pid),
            "spawned PTY child {pid} must be killed and waited on log open failure"
        );
    }

    #[test]
    fn spawn_pending_reaps_child_when_sessions_lock_is_poisoned() {
        let _env_guard = pty_test_lock();
        let _pin =
            pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
        let temp = tempfile::tempdir().expect("temp dir");
        let log_path = temp.path().join("session.log");
        let manager = PtySessionManager::new();
        manager.poison_sessions_for_test();
        let spawned_pid = Cell::new(None);
        let request = build_request(
            temp.path().to_string_lossy().to_string(),
            log_path.to_string_lossy().to_string(),
        );

        let result = manager.spawn_pending_inner(&request, |pid| spawned_pid.set(pid));
        let pid = spawned_pid.get().expect("child pid should be recorded");
        let _cleanup = PidCleanupGuard(Some(pid));

        assert!(result.is_err(), "poisoned sessions lock must fail");
        assert!(
            process_is_reaped(pid),
            "spawned PTY child {pid} must be killed and waited when sessions lock fails"
        );
    }
}
