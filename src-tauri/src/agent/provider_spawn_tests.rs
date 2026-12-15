use super::*;

#[test]
fn split_command_line_preserves_program_and_args() {
    let (program, args) = split_command_line("opencode --foo");
    assert_eq!(program, "opencode");
    assert_eq!(args, vec!["--foo"]);
}

#[test]
fn split_command_line_handles_empty() {
    let (program, args) = split_command_line("   ");
    assert_eq!(program, "");
    assert!(args.is_empty());
}

#[test]
fn program_from_command_snapshot_strips_structured_args() {
    assert_eq!(program_from_command_snapshot("grok agent stdio"), "grok");
    assert_eq!(
        program_from_command_snapshot("opencode run --format json"),
        "opencode"
    );
    assert_eq!(
        program_from_command_snapshot("  /usr/local/bin/grok  "),
        "/usr/local/bin/grok"
    );
    assert_eq!(program_from_command_snapshot(""), "");
}

#[test]
fn build_shell_command_line_quotes_args_with_spaces() {
    let line = build_shell_command_line(
        "opencode",
        &[
            "run".into(),
            "--format".into(),
            "json".into(),
            "hello world".into(),
        ],
    );
    assert!(line.contains("\"hello world\""));
    assert!(line.starts_with("opencode run --format json "));
}

#[test]
fn resolve_spawn_program_keeps_path_commands() {
    assert_eq!(
        resolve_spawn_program("/opt/grok/bin/grok").program,
        "/opt/grok/bin/grok"
    );
    assert_eq!(
        resolve_spawn_program("/opt/grok/bin/grok").path_entries,
        vec![PathBuf::from("/opt/grok/bin")]
    );
    assert_eq!(resolve_spawn_program("./grok").program, "./grok");
}

#[test]
fn resolve_spawn_program_uses_shell_for_alias_lookup() {
    let resolved = resolve_spawn_program_from_lookup(
        "grok-alias",
        Some(CommandLookupResult {
            command: "alias grok-alias='grok agent stdio'".to_string(),
            path: None,
            environment: Vec::new(),
        }),
    );
    assert_eq!(resolved.program, "grok-alias");
    assert!(resolved.requires_shell);
}

#[test]
fn build_spawn_path_prepends_program_parent_to_existing_path() {
    let path = build_spawn_path(
        Some(OsStr::new("/usr/bin:/bin")),
        &[PathBuf::from("/opt/codex/bin")],
    )
    .expect("spawn path");

    assert_eq!(
        env::split_paths(&path).collect::<Vec<_>>(),
        vec![
            PathBuf::from("/opt/codex/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
        ]
    );
}

#[test]
fn build_spawn_path_preserves_lookup_shell_path_without_program_parent() {
    let path =
        build_spawn_path(Some(OsStr::new("/opt/node/bin:/usr/bin:/bin")), &[]).expect("spawn path");

    assert_eq!(
        env::split_paths(&path).collect::<Vec<_>>(),
        vec![
            PathBuf::from("/opt/node/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
        ]
    );
}

#[test]
fn apply_spawn_environment_skips_shell_runtime_variables() {
    let mut command = Command::new("/usr/bin/env");
    apply_spawn_environment(
        &mut command,
        Some(OsStr::new("/opt/node/bin:/usr/bin:/bin")),
        &[
            (
                OsString::from("GVM_ROOT"),
                OsString::from("/tmp/redwhisk-gvm"),
            ),
            (
                OsString::from("PWD"),
                OsString::from("/tmp/should-not-leak"),
            ),
        ],
        &[PathBuf::from("/opt/codex/bin")],
    );

    let envs: Vec<_> = command
        .get_envs()
        .map(|(key, value)| (key.to_os_string(), value.map(|entry| entry.to_os_string())))
        .collect();
    assert!(envs.iter().any(|(key, value)| {
        key == &OsString::from("GVM_ROOT")
            && value.as_ref() == Some(&OsString::from("/tmp/redwhisk-gvm"))
    }));
    assert!(!envs.iter().any(|(key, _)| key == &OsString::from("PWD")));
}

#[test]
fn apply_extra_env_sets_non_empty_keys_and_skips_blank_keys() {
    let mut command = Command::new("/usr/bin/env");
    apply_extra_env(
        &mut command,
        &[
            ("CODEX_HOME".to_string(), "/tmp/codex-home".to_string()),
            ("   ".to_string(), "ignored".to_string()),
        ],
    );
    let envs: Vec<_> = command
        .get_envs()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.map(|x| x.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert!(envs
        .iter()
        .any(|(k, v)| k == "CODEX_HOME" && v.as_deref() == Some("/tmp/codex-home")));
    assert!(!envs.iter().any(|(k, _)| k.trim().is_empty()));
}

#[test]
fn apply_spawn_environment_strips_multica_secrets_and_preserves_home() {
    let mut command = Command::new("/usr/bin/env");
    apply_spawn_environment(
        &mut command,
        Some(OsStr::new("/usr/bin:/bin")),
        &[
            (OsString::from("HOME"), OsString::from("/tmp/redwhisk-home")),
            (
                OsString::from("MULTICA_PAT"),
                OsString::from("mul_secret_pat"),
            ),
            (
                OsString::from("MULTICA_API_KEY"),
                OsString::from("mul_secret_key"),
            ),
            (
                OsString::from("multica_custom_token"),
                OsString::from("mul_lower_secret"),
            ),
        ],
        &[],
    );

    let envs: Vec<_> = command
        .get_envs()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.map(|x| x.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert!(envs
        .iter()
        .any(|(k, v)| k == "HOME" && v.as_deref() == Some("/tmp/redwhisk-home")));
    assert!(!envs
        .iter()
        .any(|(k, v)| k.to_ascii_uppercase().starts_with("MULTICA_") && v.is_some()));
    assert!(envs.iter().any(|(k, v)| k == "MULTICA_PAT" && v.is_none()));
    assert!(envs
        .iter()
        .any(|(k, v)| k == "MULTICA_API_KEY" && v.is_none()));
}

#[test]
fn apply_extra_env_drops_multica_prefixed_keys() {
    let mut command = Command::new("/usr/bin/env");
    apply_extra_env(
        &mut command,
        &[
            ("MULTICA_TOKEN".to_string(), "mul_leaked".to_string()),
            ("multica_pat".to_string(), "mul_leaked_lower".to_string()),
            ("CODEX_HOME".to_string(), "/tmp/codex-home".to_string()),
        ],
    );

    let envs: Vec<_> = command
        .get_envs()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.map(|x| x.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert!(envs
        .iter()
        .any(|(k, v)| k == "CODEX_HOME" && v.as_deref() == Some("/tmp/codex-home")));
    assert!(!envs
        .iter()
        .any(|(k, _)| k.to_ascii_uppercase().starts_with("MULTICA_")));
}

struct TestEnvGuard(Vec<(String, Option<OsString>)>);

impl TestEnvGuard {
    fn set(vars: &[(&str, &str)]) -> Self {
        let mut saved = Vec::with_capacity(vars.len());
        for (key, value) in vars {
            saved.push(((*key).to_string(), env::var_os(key)));
            env::set_var(key, value);
        }
        Self(saved)
    }
}

impl Drop for TestEnvGuard {
    fn drop(&mut self) {
        for (key, prev) in self.0.drain(..).rev() {
            match prev {
                Some(value) => env::set_var(&key, value),
                None => env::remove_var(&key),
            }
        }
    }
}

#[test]
fn is_multica_env_key_handles_multibyte_utf8_without_panicking() {
    assert!(!is_multica_env_key(OsStr::new("测试变量_XYZ")));
    assert!(!is_multica_env_key(OsStr::new("a测试变量123")));
    assert!(!is_multica_env_key(OsStr::new("  测试变量_123  ")));
    assert!(!is_multica_env_key(OsStr::new("MULTIC")));
    assert!(is_multica_env_key(OsStr::new("MULTICA_PAT")));
    assert!(is_multica_env_key(OsStr::new("  multica_测试  ")));

    let mut command = Command::new("/usr/bin/env");
    apply_extra_env(
        &mut command,
        &[
            ("测试变量_XYZ".to_string(), "val_1".to_string()),
            ("a测试变量123".to_string(), "val_2".to_string()),
            ("MULTICA_PAT".to_string(), "secret".to_string()),
        ],
    );
    let envs: Vec<_> = command
        .get_envs()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.map(|x| x.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert!(envs
        .iter()
        .any(|(k, v)| k == "测试变量_XYZ" && v.as_deref() == Some("val_1")));
    assert!(envs
        .iter()
        .any(|(k, v)| k == "a测试变量123" && v.as_deref() == Some("val_2")));
    assert!(!envs
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("MULTICA_PAT")));
}

#[cfg(unix)]
#[test]
fn pty_session_manager_spawn_pending_strips_inherited_and_extra_multica_env() {
    use crate::agent::command_detector::pin_test_interactive_shell_path;
    use crate::agent::pty_session_manager::{PtyCommandMode, PtySessionManager, PtySpawnRequest};
    use crate::agent::test_support::pty_test_lock;

    let _lock = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempfile::tempdir().expect("temp dir");
    let temp_home = temp.path().to_string_lossy().into_owned();
    let _env_guard = TestEnvGuard::set(&[
        ("HOME", &temp_home),
        ("SHELL", "/bin/sh"),
        ("MULTICA_PAT", "mul_parent_pat"),
        ("MULTICA_TOKEN", "mul_parent_token"),
        ("MULTICA_CUSTOM_PARENT", "mul_parent_custom"),
        ("SAFE_KEEP_ENV", "keep_me"),
    ]);

    let log_path = temp.path().join("pty-env.log");
    let manager = PtySessionManager::new();
    let (exit_tx, exit_rx) = std::sync::mpsc::channel();
    let pending = manager
        .spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::ExecReplace,
            command: "sh -c 'sleep 0.15; env; echo PTY_ENV_DONE'".to_string(),
            working_dir: temp_home,
            log_path: log_path.to_string_lossy().into_owned(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 120,
            startup_check_total_ms: 50,
            startup_check_interval_ms: 10,
            extra_env: vec![
                ("MULTICA_PAT".to_string(), "mul_extra_pat".to_string()),
                (
                    "MULTICA_EXTRA_TOKEN".to_string(),
                    "mul_extra_token".to_string(),
                ),
                ("SAFE_EXTRA_ENV".to_string(), "extra_ok".to_string()),
            ],
        })
        .expect("spawn pending");
    manager
        .register_for_project(1, 77_001, pending, move |status| {
            let _ = exit_tx.send(status);
        })
        .expect("register pty");

    let _ = exit_rx.recv_timeout(std::time::Duration::from_secs(5));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut log_output = String::new();
    while std::time::Instant::now() < deadline {
        log_output = std::fs::read_to_string(&log_path).unwrap_or_default();
        if log_output.contains("PTY_ENV_DONE") {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let _ = manager.kill(77_001);
    assert!(
        log_output.contains("PTY_ENV_DONE"),
        "PTY log did not contain PTY_ENV_DONE, got:\n{log_output}"
    );
    assert!(
        log_output.contains("SAFE_KEEP_ENV=keep_me"),
        "expected SAFE_KEEP_ENV in PTY env output, got:\n{log_output}"
    );
    assert!(
        log_output.contains("SAFE_EXTRA_ENV=extra_ok"),
        "expected SAFE_EXTRA_ENV in PTY env output, got:\n{log_output}"
    );
    let leaked: Vec<&str> = log_output
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .filter(|line| {
            line.split_once('=')
                .is_some_and(|(key, _)| is_multica_env_key(OsStr::new(key)))
        })
        .collect();
    assert!(
        leaked.is_empty(),
        "PTY child process leaked MULTICA_* env vars: {leaked:?}"
    );
}

#[cfg(unix)]
#[test]
fn spawn_agent_process_strips_inherited_multica_env() {
    use std::os::unix::fs::PermissionsExt;

    use crate::agent::test_support::pty_test_lock;
    use crate::db::agent_profile_repository::AgentProfileRow;
    use crate::features::agent_session::spawn_agent_process;
    use crate::types::agent_profile::{AgentScope, AgentType};

    let _lock = pty_test_lock();
    let _env_guard = TestEnvGuard::set(&[
        ("MULTICA_PAT", "mul_parent_pat"),
        ("MULTICA_TOKEN", "mul_parent_token"),
        ("MULTICA_CUSTOM_BG", "mul_bg_custom"),
        ("SAFE_BG_ENV", "bg_ok"),
    ]);

    let temp = tempfile::tempdir().expect("temp dir");
    let script_path = temp.path().join("print_env.sh");
    std::fs::write(&script_path, "#!/bin/sh\nenv\n").expect("write script");
    let mut perms = std::fs::metadata(&script_path)
        .expect("script metadata")
        .permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script_path, perms).expect("chmod script");

    let log_path = temp.path().join("bg-agent.log");
    let profile = AgentProfileRow {
        id: 1,
        name: "test-bg".to_string(),
        agent_type: AgentType::Claude,
        command: script_path.to_string_lossy().into_owned(),
        scope: AgentScope::Global,
        project_id: None,
        mode: "default".to_string(),
        dangerous: false,
        default_skill: String::new(),
        prompt_template: String::new(),
        del: 0,
        display_mode: "structured".to_string(),
        enabled: true,
        display_order: None,
    };

    let mut child = spawn_agent_process(
        &profile,
        &temp.path().to_string_lossy(),
        &log_path.to_string_lossy(),
        None,
    )
    .expect("spawn_agent_process");
    let status = child.wait().expect("wait child");
    assert!(status.success(), "child exited with {status}");

    let log_output = std::fs::read_to_string(&log_path).expect("read bg agent log");
    assert!(
        log_output.contains("SAFE_BG_ENV=bg_ok"),
        "expected SAFE_BG_ENV in background agent env output, got:\n{log_output}"
    );
    let leaked: Vec<&str> = log_output
        .lines()
        .filter(|line| {
            line.split_once('=')
                .is_some_and(|(key, _)| is_multica_env_key(OsStr::new(key)))
        })
        .collect();
    assert!(
        leaked.is_empty(),
        "background agent process leaked MULTICA_* env vars: {leaked:?}"
    );
}

#[test]
fn collect_leaked_multica_env_keys_deduplicates_static_and_includes_dynamic_env() {
    use crate::agent::test_support::pty_test_lock;

    let _lock = pty_test_lock();
    let _env_guard = TestEnvGuard::set(&[
        ("MULTICA_PAT", "dup_static_key"),
        ("MULTICA_CUSTOM_DYNAMIC", "dynamic_key"),
        ("SAFE_NON_MULTICA", "keep"),
    ]);

    let keys = collect_leaked_multica_env_keys();
    let pat_count = keys
        .iter()
        .filter(|key| key.as_os_str() == OsStr::new("MULTICA_PAT"))
        .count();
    assert_eq!(pat_count, 1);
    assert!(keys
        .iter()
        .any(|key| key.as_os_str() == OsStr::new("MULTICA_CUSTOM_DYNAMIC")));
    assert!(!keys
        .iter()
        .any(|key| key.as_os_str() == OsStr::new("SAFE_NON_MULTICA")));
}
