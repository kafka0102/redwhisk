use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use rusqlite::params;
use serde_json::Value;

use super::service::AgentSessionService;
use super::skill_materialization_tests::{
    make_svc, seed_managed_and_local_skills, setup_env, CapturingFactory, Env,
};
use super::workflow_launch::InternalSessionLaunchExtras;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::features::workflow::gate_mcp::provider_injection::build_gate_mcp_server_spec;
use crate::types::agent_session::{
    AgentSessionKind, StartAgentSessionInput, StartAgentSessionResult, WorkspaceMode,
};
use crate::types::agent_team::ToolPermission;

struct LaunchHarness<'a> {
    svc: &'a AgentSessionService<'a>,
    env: &'a Env,
    pty: &'a PtySessionManager,
    registry: &'a AgentSessionRegistry,
    broadcaster: &'a AgentEventBroadcaster,
    factory: &'a CapturingFactory,
}

impl LaunchHarness<'_> {
    fn launch(
        &self,
        title: &str,
        profile_id: i64,
        skill_ids: &[i64],
        node_id: &str,
        extras: &InternalSessionLaunchExtras,
    ) -> StartAgentSessionResult {
        let conn = &self.env.conn;
        conn.execute(
            "INSERT INTO issues (project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (1, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = 1), ?1, '', 'backlog', 1, 1, 0)",
            params![title],
        )
        .unwrap();
        let issue_id = conn.last_insert_rowid();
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
            workflow_run_node_id: Some(format!("run:10:node:{node_id}:attempt:1")),
            reuse_existing_worktree: true,
        };
        self.svc
            .start_workflow_node_session_with_runtime_and_factory(
                &self.env.data_dir,
                input,
                extras,
                self.pty,
                self.registry,
                self.broadcaster,
                self.factory,
            )
            .expect("start workflow node session")
    }
}

fn seed_extra_acp_profiles(env: &Env) {
    for (id, agent_type) in [(5, "deepseek"), (6, "antigravity")] {
        env.conn
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
                 VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'full-access', 1, '', '', 'json', 0)",
                params![id, agent_type],
            )
            .unwrap();
    }
}

fn sample_extras(
    node_id: &str,
    base_codex: Option<&Path>,
    opencode_base: Option<&str>,
) -> InternalSessionLaunchExtras {
    InternalSessionLaunchExtras {
        force_structured: true,
        gate_mcp_spec: Some(build_gate_mcp_server_spec(
            "/bin/redwhisk",
            "/tmp/workflow-gate.sock",
            "tok-wf",
            10,
            node_id,
            1,
        )),
        base_codex_home_override: base_codex.map(Path::to_path_buf),
        base_opencode_config_content: opencode_base.map(str::to_string),
        ..Default::default()
    }
    .with_tool_permission(ToolPermission::ReadWrite)
}

#[test]
fn workflow_launch_injects_gate_mcp_across_all_six_providers_and_preserves_codex_host() {
    let env = setup_env();
    seed_extra_acp_profiles(&env);
    let (managed_id, _) = seed_managed_and_local_skills(&env);

    let host_codex = env._root.path().join(".codex");
    fs::create_dir_all(&host_codex).unwrap();
    let host_toml = "model = \"gpt-5-codex\"\n";
    fs::write(host_codex.join("config.toml"), host_toml).unwrap();

    let svc = make_svc(&env.conn);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = CapturingFactory::new(false);
    let h = LaunchHarness {
        svc: &svc,
        env: &env,
        pty: &pty,
        registry: &registry,
        broadcaster: &broadcaster,
        factory: &factory,
    };

    let oc_base = Some(r#"{"model":"qwen","mcp":{"custom":{}}}"#);
    h.launch(
        "wf-claude",
        1,
        &[managed_id],
        "claude",
        &sample_extras("claude", None, None),
    );
    h.launch(
        "wf-codex-plain",
        2,
        &[],
        "codex1",
        &sample_extras("codex1", Some(&host_codex), None),
    );
    h.launch(
        "wf-codex-skill",
        2,
        &[managed_id],
        "codex2",
        &sample_extras("codex2", Some(&host_codex), None),
    );
    h.launch(
        "wf-opencode",
        3,
        &[],
        "opencode",
        &sample_extras("opencode", None, oc_base),
    );
    for (profile_id, node_id) in [(4, "grok"), (5, "deepseek"), (6, "antigravity")] {
        let ex = sample_extras(node_id, None, None);
        h.launch(&format!("wf-{node_id}"), profile_id, &[], node_id, &ex);
    }

    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 7);
    assert!(captured[0]
        .spawn_overrides
        .extra_args
        .contains(&"--plugin-dir".to_string()));
    assert!(captured[0]
        .spawn_overrides
        .extra_args
        .contains(&"--mcp-config".to_string()));

    let codex_plain_home = captured[1]
        .spawn_overrides
        .extra_env
        .iter()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| v.clone())
        .expect("CODEX_HOME for plain codex");
    assert!(
        codex_plain_home.contains("session-control"),
        "{codex_plain_home}"
    );
    assert_eq!(
        captured[1].config_home.as_deref(),
        Some(Path::new(&codex_plain_home))
    );
    let plain_toml = fs::read_to_string(Path::new(&codex_plain_home).join("config.toml")).unwrap();
    assert!(plain_toml.contains("[mcp_servers.redwhisk_gate]"));
    assert!(plain_toml.contains("gpt-5-codex"));
    assert_eq!(
        fs::read_to_string(host_codex.join("config.toml")).unwrap(),
        host_toml
    );

    let codex_skill_home = captured[2]
        .spawn_overrides
        .extra_env
        .iter()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| v.clone())
        .expect("CODEX_HOME for skill codex");
    assert!(
        codex_skill_home.contains("runtime/sessions/session-"),
        "{codex_skill_home}"
    );
    let skill_toml = fs::read_to_string(Path::new(&codex_skill_home).join("config.toml")).unwrap();
    assert!(skill_toml.contains("[mcp_servers.redwhisk_gate]"));
    assert!(Path::new(&codex_skill_home)
        .join("skills/managed-a/SKILL.md")
        .is_file());

    let oc_env = captured[3]
        .spawn_overrides
        .extra_env
        .iter()
        .find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT")
        .map(|(_, v)| v.clone())
        .expect("OPENCODE_CONFIG_CONTENT");
    let oc_val: Value = serde_json::from_str(&oc_env).unwrap();
    assert_eq!(oc_val["model"], "qwen");
    assert!(oc_val["mcp"]["custom"].is_object());
    assert_eq!(oc_val["mcp"]["redwhisk-gate"]["enabled"], true);

    for idx in [4, 5, 6] {
        assert_eq!(captured[idx].spawn_overrides.mcp_servers.len(), 1);
        assert_eq!(
            captured[idx].spawn_overrides.mcp_servers[0].name,
            "redwhisk_gate"
        );
    }
}

#[test]
fn force_structured_overrides_tui_profile_and_tool_permission_controls_mode() {
    let env = setup_env();
    let sleep_script = env._root.path().join("fake-tui.sh");
    fs::write(&sleep_script, "#!/bin/sh\nsleep 30\n").unwrap();
    let mut perms = fs::metadata(&sleep_script).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&sleep_script, perms).unwrap();
    env.conn
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (10, 'codex-tui', 'codex', ?1, 'global', NULL, 'full-access', 1, '', '', 'tui', 0)",
            params![sleep_script.to_string_lossy().to_string()],
        )
        .unwrap();

    let svc = make_svc(&env.conn);
    let (_pty_guard, pty) = (pty_test_lock(), PtySessionManager::new());
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = CapturingFactory::new(false);
    let h = LaunchHarness {
        svc: &svc,
        env: &env,
        pty: &pty,
        registry: &registry,
        broadcaster: &broadcaster,
        factory: &factory,
    };

    let ro_extras =
        sample_extras("nd-agent", None, None).with_tool_permission(ToolPermission::ReadOnly);
    let agent_res = h.launch("agent-tui", 10, &[], "nd-agent", &ro_extras);
    let agent_row = AgentSessionRepository::new(&env.conn)
        .find_by_id(agent_res.session_id)
        .unwrap()
        .unwrap();
    assert_eq!(agent_row.display_mode, "json");
    assert!(!pty.contains(agent_res.session_id));
    {
        let captured = factory.captured.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0].mode_id.as_deref(), Some("read-only"));
        assert!(!captured[0].dangerous);
    }

    let interactive_extras = InternalSessionLaunchExtras {
        force_structured: false,
        ..Default::default()
    };
    let int_res = h.launch("int-tui", 10, &[], "nd-int", &interactive_extras);
    let int_row = AgentSessionRepository::new(&env.conn)
        .find_by_id(int_res.session_id)
        .unwrap()
        .unwrap();
    assert_eq!(int_row.display_mode, "tui");
    assert!(pty.contains(int_res.session_id));
    assert_eq!(factory.captured.lock().unwrap().len(), 1);
    let _ = pty.kill(int_res.session_id);

    h.launch("int-json", 4, &[], "nd-int-json", &interactive_extras);
    let captured = factory.captured.lock().unwrap();
    assert_eq!(captured.len(), 2);
    assert!(captured[1].spawn_overrides.mcp_servers.is_empty());
}
