use std::fs;
use std::path::Path;

use rusqlite::params;

use super::skill_materialization_tests::{
    make_svc, seed_managed_and_local_skills, setup_env, CapturingFactory, Env,
};
use super::workflow_launch::InternalSessionLaunchExtras;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::AgentSessionStartRequest;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::{ProviderSpawnOverrides, StdioMcpServerSpec};
use crate::db::issue_repository::IssueRepository;
use crate::features::workflow::gate_mcp::provider_injection::build_gate_mcp_server_spec;
use crate::types::agent_session::{
    AgentSessionKind, StartAgentSessionInput, StartAgentSessionResult, WorkspaceMode,
};
use crate::types::agent_team::ToolPermission;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::IssueStatus;

fn try_launch_node(
    env: &Env,
    factory: &CapturingFactory,
    title: &str,
    profile_id: i64,
    skill_ids: &[i64],
    extras: &InternalSessionLaunchExtras,
) -> (i64, Result<StartAgentSessionResult, CommandError>) {
    env.conn
        .execute(
            "INSERT INTO issues (project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (1, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = 1), ?1, '', 'backlog', 1, 1, 0)",
            params![title],
        )
        .unwrap();
    let issue_id = env.conn.last_insert_rowid();
    let svc = make_svc(&env.conn);
    let (pty, registry, broadcaster) = (
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
        AgentEventBroadcaster::new(),
    );
    let input = StartAgentSessionInput {
        project_id: 1,
        issue_id,
        agent_profile_id: profile_id,
        prompt_snapshot: "Execute workflow node".into(),
        workspace_mode: Some(WorkspaceMode::Worktree),
        target_branch: Some("main".into()),
        worktree_setup_command: None,
        model: None,
        skill_ids: skill_ids.to_vec(),
        workflow_skill_name: None,
        session_kind: Some(AgentSessionKind::WorkflowNode),
        parent_session_id: None,
        workflow_run_node_id: Some(format!("run:20:node:{title}:attempt:1")),
        reuse_existing_worktree: true,
    };
    let res = svc.start_workflow_node_session_with_runtime_and_factory(
        &env.data_dir,
        input,
        extras,
        &pty,
        &registry,
        &broadcaster,
        factory,
    );
    (issue_id, res)
}

fn read_captured_codex_toml(req: &AgentSessionStartRequest) -> String {
    let dir = req.config_home.as_ref().expect("captured config_home");
    fs::read_to_string(dir.join("config.toml")).unwrap()
}

fn gate_extras(
    node_id: &str,
    base_codex_home_override: Option<&Path>,
) -> InternalSessionLaunchExtras {
    InternalSessionLaunchExtras {
        force_structured: true,
        gate_mcp_spec: Some(build_gate_mcp_server_spec(
            "/bin/redwhisk",
            "/tmp/workflow-gate.sock",
            "tok-edge",
            20,
            node_id,
            1,
        )),
        base_codex_home_override: base_codex_home_override.map(Path::to_path_buf),
        ..Default::default()
    }
    .with_tool_permission(ToolPermission::ReadWrite)
}

#[test]
fn workflow_launch_merges_extra_spawn_overrides_with_skills_and_gate_mcp() {
    let env = setup_env();
    let (managed_id, _) = seed_managed_and_local_skills(&env);
    let factory = CapturingFactory::new(false);

    let custom_mcp = StdioMcpServerSpec {
        name: "custom_mcp".into(),
        command: "/bin/custom-mcp".into(),
        args: vec!["--serve".into()],
        env: vec![("CUSTOM_TOKEN".into(), "secret".into())],
    };
    let mut extras = gate_extras("claude-extra", None);
    extras.extra_spawn_overrides = ProviderSpawnOverrides {
        extra_args: vec!["--custom-flag".into()],
        extra_env: vec![("EXTRA_VAR".into(), "1".into())],
        mcp_servers: vec![custom_mcp.clone()],
    };

    let (_, res) = try_launch_node(&env, &factory, "extra-merge", 1, &[managed_id], &extras);
    res.expect("launch claude with extra overrides");

    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 1);
    let overrides = &captured[0].spawn_overrides;
    assert!(overrides.extra_args.contains(&"--plugin-dir".to_string()));
    assert!(overrides.extra_args.contains(&"--custom-flag".to_string()));
    assert!(overrides.extra_args.contains(&"--mcp-config".to_string()));
    assert!(overrides
        .extra_env
        .contains(&("EXTRA_VAR".to_string(), "1".to_string())));
    assert_eq!(overrides.mcp_servers, vec![custom_mcp]);
}

fn write_codex_file(dir: &Path, name: &str, content: &str) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join(name), content).unwrap();
}

#[test]
fn codex_base_codex_home_override_beats_runtime_config_home_and_falls_back_on_none() {
    let env = setup_env();
    let host_codex = env._root.path().join(".codex");
    let host_toml = "model = \"host-model\"\n";
    write_codex_file(&host_codex, "config.toml", host_toml);

    let override_codex = env._root.path().join("override-codex");
    write_codex_file(
        &override_codex,
        "config.toml",
        "model = \"override-model\"\n",
    );

    let factory = CapturingFactory::new(false);
    let override_extras = gate_extras("codex-override", Some(&override_codex));
    try_launch_node(&env, &factory, "codex-override", 2, &[], &override_extras)
        .1
        .expect("codex override launch");
    let fallback_extras = gate_extras("codex-fallback", None);
    try_launch_node(&env, &factory, "codex-fallback", 2, &[], &fallback_extras)
        .1
        .expect("codex fallback launch");

    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 2);
    let override_toml = read_captured_codex_toml(&captured[0]);
    assert!(
        override_toml.contains("model = \"override-model\""),
        "{override_toml}"
    );
    assert!(!override_toml.contains("host-model"), "{override_toml}");

    let fallback_toml = read_captured_codex_toml(&captured[1]);
    assert!(
        fallback_toml.contains("model = \"host-model\""),
        "{fallback_toml}"
    );
    assert!(
        fallback_toml.contains("[mcp_servers.redwhisk_gate]"),
        "{fallback_toml}"
    );
    assert_eq!(
        fs::read_to_string(host_codex.join("config.toml")).unwrap(),
        host_toml
    );
}

#[test]
fn codex_blank_codex_home_env_falls_back_to_isolated_or_runtime_home() {
    let env = setup_env();
    let host_codex = env._root.path().join(".codex");
    write_codex_file(&host_codex, "config.toml", "model = \"host-model\"\n");

    let factory = CapturingFactory::new(false);
    let mut with_gate = gate_extras("blank-gate", None);
    with_gate.extra_spawn_overrides.extra_env = vec![("CODEX_HOME".into(), "   ".into())];
    let (_, gate_res) = try_launch_node(&env, &factory, "blank-gate", 2, &[], &with_gate);
    let gate_started = gate_res.expect("blank CODEX_HOME with gate mcp");

    let mut without_gate = InternalSessionLaunchExtras {
        force_structured: true,
        ..Default::default()
    };
    without_gate.extra_spawn_overrides.extra_env = vec![("CODEX_HOME".into(), "   ".into())];
    let (_, no_gate_res) = try_launch_node(&env, &factory, "blank-no-gate", 2, &[], &without_gate);
    no_gate_res.expect("blank CODEX_HOME without gate mcp");

    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 2);
    let expected_isolated = env.data_dir.join(format!(
        "session-control/{}/codex-home",
        gate_started.session_id
    ));
    assert_eq!(
        captured[0].config_home.as_deref(),
        Some(expected_isolated.as_path())
    );
    assert!(captured[0].spawn_overrides.extra_env.contains(&(
        "CODEX_HOME".to_string(),
        expected_isolated.to_string_lossy().into_owned(),
    )));
    assert!(expected_isolated.join("config.toml").is_file());
    assert_eq!(
        captured[1].config_home.as_deref(),
        Some(host_codex.as_path())
    );
}

#[test]
fn tool_permission_read_write_escalates_read_only_profile() {
    let env = setup_env();
    env.conn
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (11, 'codex-ro', 'codex', 'codex', 'global', NULL, 'read-only', 0, '', '', 'json', 0)",
            [],
        )
        .unwrap();

    let factory = CapturingFactory::new(false);
    let extras = gate_extras("rw-escalation", None);
    let (_, res) = try_launch_node(&env, &factory, "rw-escalation", 11, &[], &extras);
    res.expect("escalate read-only profile");

    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].mode_id.as_deref(), Some("full-access"));
    assert!(captured[0].dangerous);
}

fn assert_injection_abort(
    env: &Env,
    title: &str,
    profile_id: i64,
    skills: &[i64],
    base_codex: Option<&Path>,
) {
    let ok_factory = CapturingFactory::new(false);
    let extras = gate_extras(title, base_codex);
    let (issue_id, res) = try_launch_node(env, &ok_factory, title, profile_id, skills, &extras);
    assert_eq!(
        res.expect_err("injection failure must abort").code,
        CommandErrorCode::AgentSessionStartFailed
    );
    assert!(ok_factory.captured.lock().unwrap().is_empty());
    assert_rollback_clean(env, issue_id);
}

#[test]
fn workflow_launch_rolls_back_session_issue_and_skill_receipts_on_start_or_injection_failure() {
    let env = setup_env();
    let (managed_id, _) = seed_managed_and_local_skills(&env);
    let failing = CapturingFactory::new(true);

    let (e_claude, e_codex) = (gate_extras("fc", None), gate_extras("fx", None));
    let (ic, rc) = try_launch_node(&env, &failing, "fc", 1, &[managed_id], &e_claude);
    assert!(rc.is_err());
    assert_rollback_clean(&env, ic);

    let (ix, rx) = try_launch_node(&env, &failing, "fx", 2, &[], &e_codex);
    assert!(rx.is_err());
    assert_eq!(failing.captured.lock().unwrap().len(), 2);
    assert_rollback_clean(&env, ix);

    let env2 = setup_env();
    let (managed_id2, _) = seed_managed_and_local_skills(&env2);
    fs::write(env2.data_dir.join("session-control"), "occupied-file").unwrap();
    assert_injection_abort(&env2, "fail-inject", 1, &[managed_id2], None);

    let env3 = setup_env();
    let base_codex = env3._root.path().join("base-codex");
    write_codex_file(&base_codex, "auth.json", "host-auth");
    fs::create_dir_all(
        env3.data_dir
            .join("session-control/1/codex-home/config.toml"),
    )
    .unwrap();
    assert_injection_abort(&env3, "fail-codex-write", 2, &[], Some(&base_codex));
}

fn assert_rollback_clean(env: &Env, issue_id: i64) {
    let repo = IssueRepository::new(&env.conn);
    let issue = repo.find_by_id(issue_id).unwrap().expect("issue row");
    assert_eq!(issue.status, IssueStatus::Backlog);
    assert_eq!(issue.linked_session_id, None);
    assert_eq!(repo.find_linked_session_id(1, issue_id).unwrap(), None);

    let active_sql =
        "SELECT COUNT(*) FROM agent_sessions WHERE (issue_id = ?1 OR status = 'running') AND del = 0";
    let active: i64 = env
        .conn
        .query_row(active_sql, params![issue_id], |r| r.get(0))
        .unwrap();
    assert_eq!(active, 0);

    let sid: i64 = env
        .conn
        .query_row(
            "SELECT id FROM agent_sessions WHERE issue_id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .unwrap();
    let sc_dir = env.data_dir.join("session-control").join(sid.to_string());
    assert!(!sc_dir.exists(), "session-control/{sid} must be cleaned up");

    let receipts: i64 = env
        .conn
        .query_row("SELECT COUNT(*) FROM skill_delivery_receipts", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(receipts, 0);

    let sessions_dir = env.data_dir.join("runtime/sessions");
    if sessions_dir.exists() {
        assert_eq!(fs::read_dir(&sessions_dir).unwrap().count(), 0);
    }
}
