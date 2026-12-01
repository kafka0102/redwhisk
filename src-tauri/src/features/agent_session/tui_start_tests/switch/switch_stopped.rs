use super::harness::*;

#[test]
fn switch_from_stopped_json_relaunches_tui_with_same_provider_session_without_changing_profile() {
    let temp_dir = tempdir().expect("temp");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp_dir.path().join("fake-tui.sh");
    fs::write(
        &script,
        "#!/bin/sh\nprintf '%s\\n' \"$*\" > \"$PWD/argv.txt\"\nsleep 30\n",
    )
    .expect("script");
    let mut perms = fs::metadata(&script).expect("meta").permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
    fs::set_permissions(&script, perms).expect("chmod");

    let database = open_db(temp_dir.path());
    let provider_session_id = "thread-switch-2";
    let session_id = seed_switch_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
        Some(provider_session_id),
        "stopped",
        "review",
        "codex",
        "json",
        "json",
    );
    let agent = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::default();

    let result = agent
        .switch_agent_session_display_mode(
            temp_dir.path(),
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: None,
            },
        )
        .expect("switch to tui");

    assert_eq!(result.display_mode, "tui");
    assert_eq!(result.provider_session_id, provider_session_id);
    assert!(pty.contains(session_id));
    assert!(factory.resume_thread_ids.lock().expect("lock").is_empty());
    assert_eq!(factory.sends.load(Ordering::SeqCst), 0);
    // 启动探测只保证进程还活着，脚本写 argv 可能晚于断言。
    let argv_path = repo_dir.join("argv.txt");
    let argv = (0..40)
        .find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(25));
            fs::read_to_string(&argv_path).ok()
        })
        .expect("argv");
    assert!(argv.contains("resume"), "{argv}");
    assert!(argv.contains(provider_session_id), "{argv}");
    assert_eq!(profile_display_mode(&database.connection), "json");
    let _ = pty.kill(session_id);
}

#[test]
fn switch_from_stopped_opencode_json_relaunches_tui_with_standalone_and_config_env() {
    let temp_dir = tempdir().expect("temp");
    let data_dir = temp_dir.path().join("redwhisk-data");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp_dir.path().join("fake-opencode-tui.sh");
    let probe_out = temp_dir.path().join("switch-probe.txt");
    let tmp_out = probe_out.with_extension("tmp");
    let probe_script = format!(
        "#!/bin/sh\nif [ \"$1\" = \"models\" ]; then\n  printf 'opencode/glm-5-free\\n'\n  exit 0\nfi\nprintf 'ENV=%s\\n' \"${{OPENCODE_CONFIG_CONTENT:-}}\" > \"{tmp}\"\nfor a in \"$@\"; do\n  printf 'ARG=%s\\n' \"$a\" >> \"{tmp}\"\ndone\nmv \"{tmp}\" \"{out}\"\nsleep 30\n",
        tmp = tmp_out.display(),
        out = probe_out.display(),
    );
    fs::write(&script, probe_script).expect("script");
    let mut perms = fs::metadata(&script).expect("meta").permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
    fs::set_permissions(&script, perms).expect("chmod");

    let database = open_db(&data_dir);
    let provider_session_id = "ses_switch_opencode_1";
    let session_id = seed_switch_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
        Some(provider_session_id),
        "stopped",
        "review",
        "opencode",
        "json",
        "json",
    );
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET startup_model = 'opencode/glm-5-free' WHERE id = ?1",
            [session_id],
        )
        .expect("set startup model");

    let agent = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::default();

    let result = agent
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: None,
            },
        )
        .expect("switch opencode to tui");

    assert_eq!(result.display_mode, "tui");
    assert_eq!(result.provider_session_id, provider_session_id);
    assert!(pty.contains(session_id));

    let content = (0..80)
        .find_map(|_| {
            if let Ok(raw) = fs::read_to_string(&probe_out) {
                return Some(raw);
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
            None
        })
        .expect("opencode switch probe output");
    let mut env_value = String::new();
    let mut args = Vec::new();
    for line in content.lines() {
        if let Some(val) = line.strip_prefix("ENV=") {
            env_value = val.to_string();
        } else if let Some(arg) = line.strip_prefix("ARG=") {
            args.push(arg.to_string());
        }
    }
    assert_eq!(env_value, r#"{"model":"opencode/glm-5-free"}"#);
    assert!(
        args.windows(2).any(|w| w == ["-s", provider_session_id]),
        "expected -s {provider_session_id} in argv: {args:?}"
    );
    assert!(
        args.iter().any(|arg| arg == "--standalone"),
        "expected --standalone in argv: {args:?}"
    );
    assert!(
        !args.iter().any(|arg| arg == "-m" || arg.starts_with("-m=")),
        "must not pass -m flag to opencode relaunch_tui: {args:?}"
    );
    let _ = pty.kill(session_id);
}
