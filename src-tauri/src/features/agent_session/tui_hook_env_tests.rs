use super::tui_hook_env::{
    build_tui_spawn_env, tui_hook_spawn_env, REDWHISK_AGENT_KIND, REDWHISK_SESSION_ID,
};
use crate::types::agent_profile::AgentType;

#[test]
fn codex_and_grok_tui_env_carry_session_id_and_kind() {
    let codex = tui_hook_spawn_env("codex", 41);
    assert_eq!(
        codex.get(REDWHISK_SESSION_ID).map(String::as_str),
        Some("41")
    );
    assert_eq!(
        codex.get(REDWHISK_AGENT_KIND).map(String::as_str),
        Some("codex")
    );

    let grok = tui_hook_spawn_env("grok", 7);
    assert_eq!(grok.get(REDWHISK_SESSION_ID).map(String::as_str), Some("7"));
    assert_eq!(
        grok.get(REDWHISK_AGENT_KIND).map(String::as_str),
        Some("grok")
    );

    let antigravity = tui_hook_spawn_env("antigravity", 99);
    assert_eq!(
        antigravity.get(REDWHISK_SESSION_ID).map(String::as_str),
        Some("99")
    );
    assert_eq!(
        antigravity.get(REDWHISK_AGENT_KIND).map(String::as_str),
        Some("antigravity")
    );
}

#[test]
fn other_agents_and_project_terminal_do_not_get_the_pair() {
    assert!(tui_hook_spawn_env("claude", 1).is_empty());
    assert!(tui_hook_spawn_env("opencode", 1).is_empty());
    assert!(tui_hook_spawn_env("deepseek", 1).is_empty());
    let project_terminal_env = tui_hook_spawn_env("", 0);
    assert!(project_terminal_env.is_empty());
    assert!(!project_terminal_env.contains_key(REDWHISK_SESSION_ID));
    assert!(!project_terminal_env.contains_key(REDWHISK_AGENT_KIND));
}

#[test]
fn build_tui_spawn_env_injects_opencode_config_content_only_when_model_present() {
    let with_model = build_tui_spawn_env(
        &AgentType::OpenCode,
        12,
        "opencode --standalone",
        Some("opencode/glm-5-free"),
    );
    assert_eq!(
        with_model,
        vec![
            (
                "OPENCODE_CONFIG_CONTENT".to_string(),
                r#"{"model":"opencode/glm-5-free"}"#.to_string()
            ),
            ("REDWHISK_MANAGED_SESSION".to_string(), "1".to_string()),
        ]
    );

    let without_model = build_tui_spawn_env(&AgentType::OpenCode, 12, "opencode", None);
    assert_eq!(
        without_model,
        vec![("REDWHISK_MANAGED_SESSION".to_string(), "1".to_string())]
    );

    let blank_model = build_tui_spawn_env(&AgentType::OpenCode, 12, "opencode", Some("   "));
    assert_eq!(
        blank_model,
        vec![("REDWHISK_MANAGED_SESSION".to_string(), "1".to_string())]
    );

    let resume_overrides = crate::agent::descriptor_for(&AgentType::OpenCode)
        .tui_launch_overrides("opencode -s ses_1", Some("opencode/glm-5-free"));
    assert_eq!(resume_overrides.command, "opencode -s ses_1 --standalone");
    assert!(!resume_overrides.command.contains(" -m "));

    let codex = build_tui_spawn_env(&AgentType::Codex, 41, "codex", Some("gpt-5"));
    assert!(!codex.iter().any(|(k, _)| k == "OPENCODE_CONFIG_CONTENT"));
    assert!(codex
        .iter()
        .any(|(k, v)| k == REDWHISK_SESSION_ID && v == "41"));
    assert!(codex
        .iter()
        .any(|(k, v)| k == "REDWHISK_MANAGED_SESSION" && v == "1"));
}

#[test]
fn build_tui_spawn_env_always_injects_managed_session_env_for_all_agent_types() {
    for agent_type in [
        AgentType::Codex,
        AgentType::Claude,
        AgentType::OpenCode,
        AgentType::Grok,
        AgentType::DeepSeek,
        AgentType::Antigravity,
    ] {
        let env = build_tui_spawn_env(&agent_type, 7, "agent", None);
        assert!(
            env.iter()
                .any(|(k, v)| k == "REDWHISK_MANAGED_SESSION" && v == "1"),
            "missing REDWHISK_MANAGED_SESSION=1 for {agent_type:?}: {env:?}"
        );
    }
}
