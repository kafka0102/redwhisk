use super::seed_preview_tests::{
    migrated_in_memory_connection, test_settings_service, SeedTestDetector,
};
use super::*;
use crate::types::agent_profile::{
    AgentScope, AgentType, DeleteAgentProfileInput, PreviewAgentCommandArgsInput,
    SaveAgentProfileInput,
};

#[test]
fn seed_builtin_agents_probes_agy_not_antigravity_and_inserts_default_profile() {
    let connection = migrated_in_memory_connection();
    let detector = SeedTestDetector::with_detect_result("agy", Ok("/usr/local/bin/agy"));
    let detect_calls = detector.calls_handle();
    let service = test_settings_service(&connection, detector);

    service.seed_builtin_agents().expect("seed");

    let calls = detect_calls.lock().expect("detect calls").clone();
    assert!(
        calls.contains(&"agy".to_string()),
        "must probe agy: {calls:?}"
    );
    assert!(
        !calls.contains(&"antigravity".to_string()),
        "must not probe db literal antigravity: {calls:?}"
    );

    let profiles = service
        .list_agent_profiles(ListAgentProfilesInput {
            scope: AgentScope::Global,
            project_id: None,
        })
        .expect("list")
        .profiles;
    assert_eq!(profiles.len(), 1);
    let profile = &profiles[0];
    assert_eq!(profile.agent_type, AgentType::Antigravity);
    assert_eq!(profile.name, "Antigravity");
    assert_eq!(profile.command, "/usr/local/bin/agy");
    assert_eq!(profile.scope, AgentScope::Global);
    assert_eq!(profile.mode, "full-access");
    assert!(profile.dangerous);
    assert_eq!(profile.display_mode, "json");
    assert!(profile.enabled);
}

#[test]
fn seed_builtin_agents_skips_antigravity_when_active_or_soft_deleted_record_exists() {
    let connection = migrated_in_memory_connection();
    let detector = SeedTestDetector::with_detect_result("agy", Ok("agy"));
    let detect_calls = detector.calls_handle();
    let service = test_settings_service(&connection, detector);

    let saved = service
        .save_agent_profile(SaveAgentProfileInput {
            id: None,
            name: "Custom Antigravity".to_string(),
            agent_type: AgentType::Antigravity,
            command: "agy".to_string(),
            scope: AgentScope::Global,
            project_id: None,
            mode: "auto".to_string(),
            dangerous: false,
            default_skill: String::new(),
            prompt_template: String::new(),
            display_mode: "tui".to_string(),
            enabled: true,
        })
        .expect("save existing");

    service.seed_builtin_agents().expect("seed with active");
    assert!(
        !detect_calls
            .lock()
            .expect("calls")
            .contains(&"agy".to_string()),
        "active antigravity must skip agy probe"
    );
    let active_profiles = service
        .list_agent_profiles(ListAgentProfilesInput {
            scope: AgentScope::Global,
            project_id: None,
        })
        .expect("list")
        .profiles;
    assert_eq!(active_profiles.len(), 1);
    assert_eq!(active_profiles[0].id, saved.id);

    service
        .delete_agent_profile(DeleteAgentProfileInput { id: saved.id })
        .expect("soft delete");
    detect_calls.lock().expect("calls").clear();

    service
        .seed_builtin_agents()
        .expect("seed with soft deleted");
    assert!(
        !detect_calls
            .lock()
            .expect("calls")
            .contains(&"agy".to_string()),
        "soft-deleted antigravity must skip agy probe"
    );
    let after_delete = service
        .list_agent_profiles(ListAgentProfilesInput {
            scope: AgentScope::Global,
            project_id: None,
        })
        .expect("list")
        .profiles;
    assert!(after_delete.is_empty());
}

#[test]
fn seed_builtin_agents_seeds_antigravity_at_end_of_builtin_order() {
    let connection = migrated_in_memory_connection();
    let service = test_settings_service(
        &connection,
        SeedTestDetector::with_detect_results(&[
            ("codex", Ok("codex")),
            ("claude", Ok("claude")),
            ("opencode", Ok("opencode")),
            ("grok", Ok("grok")),
            ("agy", Ok("agy")),
        ]),
    );

    service.seed_builtin_agents().expect("seed");

    let profiles = service
        .list_agent_profiles(ListAgentProfilesInput {
            scope: AgentScope::Global,
            project_id: None,
        })
        .expect("list")
        .profiles;
    assert_eq!(
        profiles
            .iter()
            .map(|p| p.agent_type.clone())
            .collect::<Vec<_>>(),
        vec![
            AgentType::Codex,
            AgentType::Claude,
            AgentType::OpenCode,
            AgentType::Grok,
            AgentType::Antigravity,
        ]
    );
    let antigravity = profiles
        .iter()
        .find(|p| p.agent_type == AgentType::Antigravity)
        .expect("antigravity profile");
    assert_eq!(antigravity.name, "Antigravity");
    assert_eq!(antigravity.display_mode, "json");
}

#[test]
fn preview_agent_command_args_returns_dangerously_skip_permissions_for_antigravity() {
    let connection = migrated_in_memory_connection();
    let service = test_settings_service(&connection, SeedTestDetector::new());

    let dangerous_args = service
        .preview_agent_command_args(PreviewAgentCommandArgsInput {
            agent_type: AgentType::Antigravity,
            command: "agy".to_string(),
            mode: "full-access".to_string(),
            dangerous: true,
        })
        .expect("preview dangerous");
    assert_eq!(
        dangerous_args,
        vec!["--dangerously-skip-permissions".to_string()]
    );

    let safe_args = service
        .preview_agent_command_args(PreviewAgentCommandArgsInput {
            agent_type: AgentType::Antigravity,
            command: "agy".to_string(),
            mode: "full-access".to_string(),
            dangerous: false,
        })
        .expect("preview safe");
    assert!(safe_args.is_empty());
}
