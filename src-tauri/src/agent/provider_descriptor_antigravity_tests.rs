use std::fs;

use super::*;
use crate::agent::provider_descriptor::descriptor_for;

#[test]
fn ui_capabilities_and_display_modes_match_spec() {
    let descriptor = descriptor_for(&AgentType::Antigravity);
    assert_eq!(descriptor.agent_type(), AgentType::Antigravity);

    let caps = descriptor.ui_capabilities();
    assert_eq!(caps.model_type_label, "Antigravity");
    assert!(caps.can_show_model);
    assert!(caps.supports_model_switching);
    assert!(caps.supports_reasoning_effort);
    assert!(caps.supports_modes);
    assert!(caps.supports_tui_resume);

    assert_eq!(
        descriptor.accepted_display_mode("json").as_deref(),
        Ok("json")
    );
    assert_eq!(
        descriptor.accepted_display_mode("tui").as_deref(),
        Ok("tui")
    );
    assert_eq!(
        descriptor.accepted_display_mode(" JSON ").as_deref(),
        Ok("json")
    );
    assert!(descriptor.accepted_display_mode("pty").is_err());
    assert_eq!(descriptor.tui_model_flag(), "--model");
    assert_eq!(descriptor.fallback_command_when_snapshot_empty(), "agy");
}

#[test]
fn tui_command_snapshot_maps_modes_dangerous_and_preserves_existing_flags() {
    let descriptor = descriptor_for(&AgentType::Antigravity);

    assert_eq!(
        descriptor.build_tui_command_snapshot("agy", "full-access", false),
        "agy --dangerously-skip-permissions"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy", "auto", true),
        "agy --dangerously-skip-permissions"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot(
            "agy --dangerously-skip-permissions",
            "full-access",
            true
        ),
        "agy --dangerously-skip-permissions"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy", "plan", false),
        "agy --mode plan"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy", "accept-edits", false),
        "agy --mode accept-edits"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy", "auto", false),
        "agy --mode auto"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("  agy  ", "default", false),
        "agy"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("  agy  ", "", false),
        "agy"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy --mode plan", "auto", false),
        "agy --mode plan"
    );
    assert_eq!(
        descriptor.build_tui_command_snapshot("agy --mode=plan", "auto", true),
        "agy --mode=plan"
    );

    let tui = descriptor.build_tui_command_snapshot("agy", "full-access", true);
    assert!(!tui.split_whitespace().any(|part| part == "acp"));
    assert!(!tui.split_whitespace().any(|part| part == "-p"));
    assert!(!tui.contains("--output-format"));
}

#[test]
fn launch_command_snapshot_is_agy_acp_without_tui_or_duplicate_flags() {
    let descriptor = descriptor_for(&AgentType::Antigravity);

    assert_eq!(descriptor.build_launch_command_snapshot("agy"), "agy acp");
    assert_eq!(
        descriptor.build_launch_command_snapshot("  /opt/bin/agy  "),
        "/opt/bin/agy acp"
    );
    assert_eq!(
        descriptor.build_launch_command_snapshot("agy acp"),
        "agy acp"
    );
    assert_eq!(
        descriptor.build_launch_command_snapshot("agy --mode plan"),
        "agy acp"
    );
    assert_eq!(
        descriptor.build_launch_command_snapshot("agy -p --output-format stream-json"),
        "agy acp"
    );
    assert_eq!(descriptor.build_launch_command_snapshot("   "), "agy acp");
}

#[test]
fn resolve_runtime_config_reads_settings_and_prefers_requested_overrides() {
    let temp = tempfile::tempdir().expect("temp");
    let dir = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("dir");
    fs::write(
        dir.join("settings.json"),
        r#"{"model": "gemini-4-carbon", "effort": "high"}"#,
    )
    .expect("write");
    let data_dir = temp.path().join("data");

    let from_file = AntigravityDescriptor.resolve_runtime_config(&data_dir, "agy", None, None);
    assert_eq!(from_file.model.as_deref(), Some("gemini-4-carbon"));
    assert_eq!(from_file.effort.as_deref(), Some("high"));

    let overridden = AntigravityDescriptor.resolve_runtime_config(
        &data_dir,
        "agy",
        Some("claude-sonnet-5-5"),
        Some("low"),
    );
    assert_eq!(overridden.model.as_deref(), Some("claude-sonnet-5-5"));
    assert_eq!(overridden.effort.as_deref(), Some("low"));

    let aliased = AntigravityDescriptor.resolve_runtime_config(
        &data_dir,
        "agy",
        Some("Orchestrator (Neon)"),
        None,
    );
    assert_eq!(
        aliased.model.as_deref(),
        Some("gemini-pro-orchestrator-neon")
    );
    assert_eq!(aliased.effort.as_deref(), Some("high"));
}

#[test]
fn list_models_uses_local_settings_and_falls_back_to_builtin_catalog() {
    let temp = tempfile::tempdir().expect("temp");
    let models = AntigravityDescriptor.list_models(temp.path(), "agy");
    assert!(!models.is_empty());
    assert!(!AntigravityDescriptor.is_model_list_read_only(temp.path()));
    assert_eq!(models[0].model_id, "gemini-4-neon");
    assert_eq!(models[0].is_default, Some(true));

    let dir = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("dir");
    fs::write(
        dir.join("settings.json"),
        r#"{"model": "gemini-3.8-flash"}"#,
    )
    .expect("write");

    let configured = AntigravityDescriptor.list_models(temp.path(), "agy");
    let default = configured
        .iter()
        .find(|m| m.is_default == Some(true))
        .expect("default model");
    assert_eq!(default.model_id, "gemini-3.8-flash");
}

#[test]
fn list_models_catalog_with_refresh_default_and_antigravity_override() {
    let temp = tempfile::tempdir().expect("temp");
    let claude = descriptor_for(&AgentType::Claude);
    let claude_fetch = claude.list_models_catalog_with_refresh(temp.path(), "claude", false);
    assert!(!claude_fetch.is_fallback);
    assert_eq!(
        claude_fetch.models,
        claude.list_models_with_refresh(temp.path(), "claude", false)
    );

    let agy_fallback =
        AntigravityDescriptor.list_models_catalog_with_refresh(temp.path(), "agy", false);
    assert!(agy_fallback.is_fallback);
    assert!(agy_fallback
        .models
        .iter()
        .any(|model| model.model_id == "gemini-helium"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let script = temp.path().join("fake-agy.sh");
        fs::write(
            &script,
            "#!/usr/bin/env bash\nprintf 'gemini-live-high\\tGemini Live (High)\\n'\n",
        )
        .expect("write fake agy");
        let mut perms = fs::metadata(&script).expect("meta").permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).expect("chmod");
        let cmd = script.to_string_lossy().into_owned();

        let live = AntigravityDescriptor.list_models_catalog_with_refresh(temp.path(), &cmd, true);
        assert!(!live.is_fallback);
        assert_eq!(live.models.len(), 1);
        assert_eq!(live.models[0].model_id, "gemini-live");
    }
}

#[test]
fn prepare_tui_spawn_command_injects_trusted_workspaces_for_antigravity_only() {
    let agy = descriptor_for(&AgentType::Antigravity);

    // Non-existent path with trailing slash -> stripped, raw path kept.
    let basic = agy.prepare_tui_spawn_command(
        "agy --dangerously-skip-permissions",
        "/nonexistent/demo-worktree/",
    );
    assert_eq!(
        basic,
        "agy --dangerously-skip-permissions --settings '{\"trustedWorkspaces\":[\"/nonexistent/demo-worktree\"]}'"
    );

    // Root directory preserved as "/".
    let root = agy.prepare_tui_spawn_command("agy", "///");
    assert_eq!(root, "agy --settings '{\"trustedWorkspaces\":[\"/\"]}'");

    // Existing --settings or --settings=... preserved without duplicating.
    assert_eq!(
        agy.prepare_tui_spawn_command(
            "agy --settings '{\"model\":\"x\"}'",
            "/nonexistent/demo-worktree",
        ),
        "agy --settings '{\"model\":\"x\"}'"
    );
    assert_eq!(
        agy.prepare_tui_spawn_command(
            "agy --settings={\"model\":\"x\"}",
            "/nonexistent/demo-worktree",
        ),
        "agy --settings={\"model\":\"x\"}"
    );

    // Empty command or empty working_dir stays untouched.
    assert_eq!(
        agy.prepare_tui_spawn_command("   ", "/nonexistent/demo"),
        ""
    );
    assert_eq!(agy.prepare_tui_spawn_command("  agy  ", "   "), "agy");

    // Non-Antigravity descriptors do not inject --settings.
    for other_type in [
        AgentType::Codex,
        AgentType::Claude,
        AgentType::OpenCode,
        AgentType::Grok,
        AgentType::DeepSeek,
    ] {
        let desc = descriptor_for(&other_type);
        assert_eq!(
            desc.prepare_tui_spawn_command("  tool --flag  ", "/tmp/worktree"),
            "tool --flag"
        );
    }
}

#[cfg(unix)]
#[test]
fn prepare_tui_spawn_command_handles_symlinks_spaces_and_single_quotes() {
    use std::os::unix::fs::symlink;
    use std::process::Command;

    let temp = tempfile::tempdir().expect("temp");
    let real_dir = temp.path().join("wt issue 437's dir");
    fs::create_dir_all(&real_dir).expect("create real dir");
    let link_dir = temp.path().join("link to 437's dir");
    symlink(&real_dir, &link_dir).expect("symlink");

    let agy = descriptor_for(&AgentType::Antigravity);

    // Canonical path is deduplicated when raw == canonical.
    let canonical_real = fs::canonicalize(&real_dir).expect("canonical");
    let cmd_canonical = agy.prepare_tui_spawn_command("agy", &canonical_real.to_string_lossy());
    let expected_single = serde_json::json!({
        "trustedWorkspaces": [canonical_real.to_string_lossy()]
    })
    .to_string();
    assert_eq!(
        cmd_canonical,
        format!("agy --settings {}", shell_single_quote(&expected_single))
    );

    // Symlink path includes both raw symlink and canonical path and parses cleanly via sh -c.
    let cmd_link = agy.prepare_tui_spawn_command(
        "printf '%s\\n' --dangerously-skip-permissions",
        &link_dir.to_string_lossy(),
    );
    let output = Command::new("/bin/sh")
        .args(["-c", &cmd_link])
        .output()
        .expect("run sh -c");
    assert!(output.status.success(), "{output:?}");
    let lines: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert_eq!(lines[0], "--dangerously-skip-permissions");
    assert_eq!(lines[1], "--settings");
    let parsed: serde_json::Value = serde_json::from_str(&lines[2]).expect("valid json");
    let workspaces: Vec<&str> = parsed["trustedWorkspaces"]
        .as_array()
        .expect("array")
        .iter()
        .map(|v| v.as_str().expect("string"))
        .collect();
    let link_str = link_dir.to_string_lossy();
    let canonical_str = canonical_real.to_string_lossy();
    assert_eq!(workspaces, vec![link_str.as_ref(), canonical_str.as_ref()]);
}
