use super::{
    build_provider_command, ensure_managed_session_env, ProviderSpawnOverrides,
    REDWHISK_MANAGED_SESSION_ENV, REDWHISK_MANAGED_SESSION_VALUE,
};

#[test]
fn ensure_managed_session_env_sets_and_overwrites_value() {
    let mut overrides = ProviderSpawnOverrides::default();
    overrides.upsert_env(REDWHISK_MANAGED_SESSION_ENV, "0");
    ensure_managed_session_env(&mut overrides);
    assert_eq!(
        overrides.extra_env,
        vec![(
            REDWHISK_MANAGED_SESSION_ENV.to_string(),
            REDWHISK_MANAGED_SESSION_VALUE.to_string(),
        )]
    );
}

#[test]
fn build_provider_command_does_not_inject_managed_session_env() {
    let command = build_provider_command("/bin/echo", &["ok".to_string()]);
    let has_managed_env = command
        .get_envs()
        .any(|(key, value)| key == REDWHISK_MANAGED_SESSION_ENV && value.is_some());
    assert!(
        !has_managed_env,
        "build_provider_command must not hardcode REDWHISK_MANAGED_SESSION"
    );
}

#[cfg(unix)]
#[test]
fn spawn_agent_process_injects_managed_session_env() {
    use std::os::unix::fs::PermissionsExt;

    use crate::agent::test_support::pty_test_lock;
    use crate::db::agent_profile_repository::AgentProfileRow;
    use crate::features::agent_session::spawn_agent_process;
    use crate::types::agent_profile::{AgentScope, AgentType};

    let _lock = pty_test_lock();
    let temp = tempfile::tempdir().expect("temp dir");
    let script_path = temp.path().join("print_managed_env.sh");
    std::fs::write(&script_path, "#!/bin/sh\nenv\n").expect("write script");
    let mut perms = std::fs::metadata(&script_path)
        .expect("script metadata")
        .permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script_path, perms).expect("chmod script");

    let log_path = temp.path().join("managed-env.log");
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

    let log_output = std::fs::read_to_string(&log_path).expect("read log");
    assert!(
        log_output
            .lines()
            .any(|line| line == "REDWHISK_MANAGED_SESSION=1"),
        "expected REDWHISK_MANAGED_SESSION=1 in legacy fallback env, got:\n{log_output}"
    );
}
