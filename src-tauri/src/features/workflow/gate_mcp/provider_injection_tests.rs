use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use super::provider_injection::{
    build_gate_mcp_server_spec, inject_gate_mcp_into_overrides, inject_gate_mcp_with_context,
    map_tool_permission, merge_opencode_config_content, upsert_codex_mcp_toml,
    GATE_MCP_OPENCODE_NAME, GATE_MCP_SERVER_TOML_NAME,
};
use crate::agent::provider_factory::{resolve_codex_mode, PlannedCodexMode};
use crate::agent::ProviderSpawnOverrides;
use crate::types::agent_profile::AgentType;
use crate::types::agent_team::ToolPermission;

fn sample_spec() -> crate::agent::StdioMcpServerSpec {
    build_gate_mcp_server_spec(
        "/Applications/RedWhisk.app/Contents/MacOS/redwhisk",
        "/tmp/workflow-gate.sock",
        "tok-abc",
        42,
        "review-node",
        2,
    )
}

#[test]
fn tool_permission_maps_to_expected_mode_and_dangerous_flags() {
    let (rw_mode, rw_dangerous) = map_tool_permission(ToolPermission::ReadWrite);
    assert_eq!(rw_mode, "full-access");
    assert!(rw_dangerous);
    assert_eq!(
        resolve_codex_mode(Some(rw_mode), rw_dangerous).expect("rw codex mode"),
        PlannedCodexMode::FullAccess
    );

    let (ro_mode, ro_dangerous) = map_tool_permission(ToolPermission::ReadOnly);
    assert_eq!(ro_mode, "read-only");
    assert!(!ro_dangerous);
    assert_eq!(
        resolve_codex_mode(Some(ro_mode), ro_dangerous).expect("ro codex mode"),
        PlannedCodexMode::ReadOnly
    );
}

#[test]
fn claude_injection_writes_mcp_config_and_coexists_with_plugin_dir() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let data_dir = tmp.path().join(".redwhisk");
    let spec = sample_spec();
    let existing = ProviderSpawnOverrides {
        extra_args: vec!["--plugin-dir".into(), "/tmp/claude-plugin".into()],
        extra_env: vec![],
        mcp_servers: vec![],
    };

    let injected =
        inject_gate_mcp_into_overrides(&AgentType::Claude, &data_dir, 99, existing, &spec, None)
            .expect("inject claude");

    let config_path = data_dir.join("session-control/99/mcp-config.json");
    assert!(config_path.is_file());
    assert_eq!(
        injected.extra_args,
        vec![
            "--plugin-dir".to_string(),
            "/tmp/claude-plugin".to_string(),
            "--mcp-config".to_string(),
            config_path.to_string_lossy().into_owned(),
        ]
    );
    let parsed: Value =
        serde_json::from_str(&fs::read_to_string(&config_path).expect("read config"))
            .expect("json");
    assert_eq!(
        parsed["mcpServers"][GATE_MCP_SERVER_TOML_NAME]["command"],
        spec.command
    );
    assert_eq!(
        parsed["mcpServers"][GATE_MCP_SERVER_TOML_NAME]["args"],
        json!(["gate-mcp"])
    );
    assert_eq!(
        parsed["mcpServers"][GATE_MCP_SERVER_TOML_NAME]["env"]["REDWHISK_GATE_TOKEN"],
        "tok-abc"
    );

    let rerun = inject_gate_mcp_into_overrides(
        &AgentType::Claude,
        &data_dir,
        99,
        injected.clone(),
        &spec,
        None,
    )
    .expect("idempotent rerun");
    assert_eq!(rerun.extra_args, injected.extra_args);
}

#[test]
fn codex_injection_creates_isolated_home_without_mutating_base_and_is_idempotent() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let data_dir = tmp.path().join(".redwhisk");
    let base_home = tmp.path().join("host-codex");
    fs::create_dir_all(&base_home).expect("base home");
    let original_base_toml = "model = \"gpt-5\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
    fs::write(base_home.join("config.toml"), original_base_toml).expect("base config");
    fs::write(base_home.join("auth.json"), "{\"token\":\"host\"}").expect("base auth");

    let spec = sample_spec();
    let injected = inject_gate_mcp_into_overrides(
        &AgentType::Codex,
        &data_dir,
        15,
        ProviderSpawnOverrides::default(),
        &spec,
        Some(&base_home),
    )
    .expect("inject codex without skills");

    let expected_home = data_dir.join("session-control/15/codex-home");
    assert_eq!(
        injected.extra_env,
        vec![(
            "CODEX_HOME".to_string(),
            expected_home.to_string_lossy().into_owned(),
        )]
    );
    assert_eq!(
        fs::read_to_string(expected_home.join("auth.json")).expect("copied auth"),
        "{\"token\":\"host\"}"
    );
    let isolated_toml =
        fs::read_to_string(expected_home.join("config.toml")).expect("isolated config");
    assert!(
        isolated_toml.contains("model = \"gpt-5\""),
        "{isolated_toml}"
    );
    assert!(
        isolated_toml.contains("[mcp_servers.other]"),
        "{isolated_toml}"
    );
    assert!(
        isolated_toml.contains("[mcp_servers.redwhisk_gate]"),
        "{isolated_toml}"
    );
    assert!(
        isolated_toml.contains("REDWHISK_GATE_TOKEN = \"tok-abc\""),
        "{isolated_toml}"
    );
    assert_eq!(
        fs::read_to_string(base_home.join("config.toml")).expect("host config untouched"),
        original_base_toml
    );

    let updated_spec = build_gate_mcp_server_spec(
        "/usr/local/bin/redwhisk",
        "/tmp/new.sock",
        "tok-new",
        42,
        "review-node",
        3,
    );
    let rerun = inject_gate_mcp_into_overrides(
        &AgentType::Codex,
        &data_dir,
        15,
        injected,
        &updated_spec,
        Some(&base_home),
    )
    .expect("rerun codex");
    assert_eq!(rerun.extra_env.len(), 1);
    let rerun_toml = fs::read_to_string(expected_home.join("config.toml")).expect("rerun config");
    assert_eq!(rerun_toml.matches("[mcp_servers.redwhisk_gate]").count(), 1);
    assert_eq!(
        rerun_toml
            .matches("[mcp_servers.redwhisk_gate.env]")
            .count(),
        1
    );
    assert!(rerun_toml.contains("tok-new"));
    assert!(!rerun_toml.contains("tok-abc"));
}

#[test]
fn codex_injection_reuses_existing_skill_codex_home_and_preserves_existing_config() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let data_dir = tmp.path().join(".redwhisk");
    let skill_codex_home = data_dir.join("runtime/sessions/session-88/codex-home");
    fs::create_dir_all(&skill_codex_home).expect("skill codex home");
    fs::write(
        skill_codex_home.join("config.toml"),
        "model = \"o3\"\n[mcp_servers.redwhisk_gate]\ncommand = \"stale\"\n\n[mcp_servers.redwhisk_gate.env]\nOLD = \"1\"\n",
    )
    .expect("write skill config");

    let spec = sample_spec();
    let existing = ProviderSpawnOverrides {
        extra_args: vec![],
        extra_env: vec![(
            "CODEX_HOME".to_string(),
            skill_codex_home.to_string_lossy().into_owned(),
        )],
        mcp_servers: vec![],
    };
    let injected = inject_gate_mcp_into_overrides(
        &AgentType::Codex,
        &data_dir,
        88,
        existing,
        &spec,
        Some(Path::new("/nonexistent-base")),
    )
    .expect("reuse skill codex home");

    assert_eq!(
        injected.extra_env,
        vec![(
            "CODEX_HOME".to_string(),
            skill_codex_home.to_string_lossy().into_owned(),
        )]
    );
    assert!(!data_dir.join("session-control/88/codex-home").exists());
    let updated =
        fs::read_to_string(skill_codex_home.join("config.toml")).expect("read updated toml");
    assert!(updated.contains("model = \"o3\""));
    assert!(!updated.contains("stale"));
    assert!(!updated.contains("OLD = \"1\""));
    assert_eq!(updated.matches("[mcp_servers.redwhisk_gate]").count(), 1);
}

#[test]
fn codex_toml_upsert_preserves_sections_after_replaced_gate_section() {
    let existing = "\
model = \"gpt-5\"

[mcp_servers.redwhisk_gate]
command = \"old\"

[mcp_servers.redwhisk_gate.env]
OLD = \"x\"

[features]
codex_hooks = true
";
    let updated = upsert_codex_mcp_toml(existing, &sample_spec());
    assert!(
        updated.contains("[features]\ncodex_hooks = true"),
        "{updated}"
    );
    assert!(!updated.contains("command = \"old\""), "{updated}");
    assert_eq!(updated.matches("[mcp_servers.redwhisk_gate]").count(), 1);

    let quoted_existing = "[mcp_servers.\"redwhisk_gate\"]\ncommand = \"old\"\n";
    let mut no_env_spec = sample_spec();
    no_env_spec.env.clear();
    let no_env_out = upsert_codex_mcp_toml(quoted_existing, &no_env_spec);
    assert!(!no_env_out.contains("command = \"old\""));
    assert!(!no_env_out.contains("[mcp_servers.redwhisk_gate.env]"));
}

#[test]
fn opencode_json_merge_preserves_existing_keys_handles_host_and_recovers_bad_json() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let spec = sample_spec();

    let with_existing = inject_gate_mcp_with_context(
        &AgentType::OpenCode,
        tmp.path(),
        5,
        ProviderSpawnOverrides {
            extra_args: vec![],
            extra_env: vec![(
                "OPENCODE_CONFIG_CONTENT".to_string(),
                r#"{"model":"foo","mcp":{"other":{"enabled":true}}}"#.to_string(),
            )],
            mcp_servers: vec![],
        },
        &spec,
        None,
        Some(r#"{"model":"host-should-lose"}"#),
    )
    .expect("opencode existing extra_env");
    let raw = &with_existing.extra_env[0].1;
    let parsed: Value = serde_json::from_str(raw).expect("valid merged json");
    assert_eq!(parsed["model"], "foo");
    assert_eq!(parsed["mcp"]["other"]["enabled"], true);
    assert_eq!(parsed["mcp"][GATE_MCP_OPENCODE_NAME]["type"], "local");
    assert_eq!(parsed["mcp"][GATE_MCP_OPENCODE_NAME]["enabled"], true);
    assert_eq!(
        parsed["mcp"][GATE_MCP_OPENCODE_NAME]["command"],
        json!([spec.command, "gate-mcp"])
    );
    assert_eq!(
        parsed["mcp"][GATE_MCP_OPENCODE_NAME]["environment"]["REDWHISK_WORKFLOW_RUN_ID"],
        "42"
    );

    let with_host = inject_gate_mcp_with_context(
        &AgentType::OpenCode,
        tmp.path(),
        6,
        ProviderSpawnOverrides::default(),
        &spec,
        None,
        Some(r#"{"model":"host-model"}"#),
    )
    .expect("opencode host fallback");
    let host_parsed: Value = serde_json::from_str(&with_host.extra_env[0].1).expect("host json");
    assert_eq!(host_parsed["model"], "host-model");
    assert_eq!(host_parsed["mcp"][GATE_MCP_OPENCODE_NAME]["enabled"], true);

    let recovered_bad = merge_opencode_config_content(Some("{broken-json"), &spec);
    let recovered_val: Value = serde_json::from_str(&recovered_bad).expect("recovered json");
    assert_eq!(
        recovered_val["mcp"][GATE_MCP_OPENCODE_NAME]["enabled"],
        true
    );

    let recovered_array = merge_opencode_config_content(Some("[]"), &spec);
    let array_val: Value = serde_json::from_str(&recovered_array).expect("recovered array");
    assert_eq!(array_val["mcp"][GATE_MCP_OPENCODE_NAME]["enabled"], true);

    let non_obj_mcp = merge_opencode_config_content(Some(r#"{"model":"m","mcp":"bad"}"#), &spec);
    let non_obj_val: Value = serde_json::from_str(&non_obj_mcp).expect("non-obj mcp");
    assert_eq!(non_obj_val["model"], "m");
    assert_eq!(non_obj_val["mcp"][GATE_MCP_OPENCODE_NAME]["enabled"], true);
}

#[test]
fn acp_providers_receive_mcp_servers_spec_without_duplicates() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let spec = sample_spec();
    for agent in [AgentType::Antigravity, AgentType::DeepSeek, AgentType::Grok] {
        let injected = inject_gate_mcp_into_overrides(
            &agent,
            tmp.path(),
            12,
            ProviderSpawnOverrides::default(),
            &spec,
            None,
        )
        .expect("inject acp");
        assert_eq!(injected.mcp_servers, vec![spec.clone()]);
        let rerun = inject_gate_mcp_into_overrides(&agent, tmp.path(), 12, injected, &spec, None)
            .expect("idempotent acp");
        assert_eq!(rerun.mcp_servers.len(), 1);
    }
}
