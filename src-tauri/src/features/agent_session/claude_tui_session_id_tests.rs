use crate::features::agent_session::claude_tui_session_id::{
    build_fallback_uuid_bytes, format_uuid_v4, generate_uuid_v4, inject_claude_tui_session_id,
    plan_claude_tui_session_launch, should_inject_claude_tui_session_id,
};
use crate::types::agent_profile::AgentType;

pub(super) fn assert_rfc4122_v4_uuid(uuid: &str) {
    assert_eq!(uuid.len(), 36, "expected 36-char UUID, got: {uuid}");
    let segments: Vec<&str> = uuid.split('-').collect();
    assert_eq!(
        segments.iter().map(|s| s.len()).collect::<Vec<_>>(),
        vec![8, 4, 4, 4, 12],
        "expected 8-4-4-4-12 UUID layout, got: {uuid}"
    );
    for ch in uuid.chars().filter(|c| *c != '-') {
        assert!(
            ch.is_ascii_digit() || ('a'..='f').contains(&ch),
            "expected lowercase hex char in UUID, got {ch:?} in {uuid}"
        );
    }
    assert_eq!(
        uuid.as_bytes()[14],
        b'4',
        "expected version '4' at index 14, got: {uuid}"
    );
    assert!(
        matches!(uuid.as_bytes()[19], b'8' | b'9' | b'a' | b'b'),
        "expected RFC 4122 variant at index 19, got: {uuid}"
    );
}

#[test]
fn generate_uuid_v4_formats_valid_distinct_lowercase_rfc4122_v4() {
    let first = generate_uuid_v4();
    let second = generate_uuid_v4();
    assert_rfc4122_v4_uuid(&first);
    assert_rfc4122_v4_uuid(&second);
    assert_ne!(first, second, "consecutive UUIDs must differ");
}

#[test]
fn build_fallback_uuid_bytes_enforces_rfc4122_v4_bits_and_formats_valid_uuid() {
    let bytes_a = build_fallback_uuid_bytes(1_776_420_000_123_456_789, 4242, 1);
    let bytes_b = build_fallback_uuid_bytes(1_776_420_000_123_456_789, 4242, 2);
    assert_eq!(bytes_a[6] & 0xf0, 0x40, "version nibble must be 0x40");
    assert_eq!(bytes_a[8] & 0xc0, 0x80, "variant bits must be 0x80");
    let uuid_a = format_uuid_v4(&bytes_a);
    let uuid_b = format_uuid_v4(&bytes_b);
    assert_rfc4122_v4_uuid(&uuid_a);
    assert_rfc4122_v4_uuid(&uuid_b);
    assert_ne!(
        uuid_a, uuid_b,
        "incremented sequence must change fallback UUID"
    );
}

#[test]
fn should_inject_claude_tui_session_id_accepts_default_and_quoted_non_flag_args() {
    assert!(should_inject_claude_tui_session_id("claude"));
    assert!(should_inject_claude_tui_session_id(
        "claude --permission-mode bypassPermissions"
    ));
    assert!(should_inject_claude_tui_session_id(
        "claude --model \"foo --resume\""
    ));
    assert!(should_inject_claude_tui_session_id(
        "claude --model 'bar -r'"
    ));
    assert!(should_inject_claude_tui_session_id(
        "claude --model 'baz --session-id'"
    ));
    assert!(!should_inject_claude_tui_session_id(""));
    assert!(!should_inject_claude_tui_session_id("   "));
}

#[test]
fn should_inject_excludes_session_id_flag() {
    assert!(!should_inject_claude_tui_session_id(
        "claude --session-id abc"
    ));
}

#[test]
fn should_inject_excludes_session_id_equals_flag() {
    assert!(!should_inject_claude_tui_session_id(
        "claude --session-id=abc"
    ));
}

#[test]
fn should_inject_excludes_resume_flag() {
    assert!(!should_inject_claude_tui_session_id("claude --resume abc"));
}

#[test]
fn should_inject_excludes_resume_equals_flag() {
    assert!(!should_inject_claude_tui_session_id("claude --resume=abc"));
}

#[test]
fn should_inject_excludes_short_r_flag() {
    assert!(!should_inject_claude_tui_session_id("claude -r abc"));
}

#[test]
fn should_inject_excludes_continue_flag() {
    assert!(!should_inject_claude_tui_session_id("claude --continue"));
}

#[test]
fn should_inject_excludes_short_c_flag() {
    assert!(!should_inject_claude_tui_session_id("claude -c"));
}

#[test]
fn inject_claude_tui_session_id_appends_flag_and_uuid_at_tail() {
    let uuid = "11111111-2222-4333-8444-555555555555";
    assert_eq!(
        inject_claude_tui_session_id("  claude --permission-mode bypassPermissions  ", uuid),
        format!("claude --permission-mode bypassPermissions --session-id {uuid}")
    );
    assert_eq!(
        inject_claude_tui_session_id("   ", uuid),
        format!("--session-id {uuid}")
    );
}

#[test]
fn plan_claude_tui_session_launch_only_injects_for_eligible_claude_commands() {
    let (spawn_cmd, uuid) = plan_claude_tui_session_launch(
        &AgentType::Claude,
        "claude --permission-mode bypassPermissions",
    );
    let uuid = uuid.expect("Claude default command must generate session UUID");
    assert_rfc4122_v4_uuid(&uuid);
    assert_eq!(
        spawn_cmd,
        format!("claude --permission-mode bypassPermissions --session-id {uuid}")
    );

    let (empty_cmd, empty_uuid) = plan_claude_tui_session_launch(&AgentType::Claude, "   ");
    assert_eq!(empty_cmd, "   ");
    assert!(empty_uuid.is_none());

    let (codex_cmd, codex_uuid) = plan_claude_tui_session_launch(&AgentType::Codex, "codex");
    assert_eq!(codex_cmd, "codex");
    assert!(codex_uuid.is_none());

    let (grok_cmd, grok_uuid) = plan_claude_tui_session_launch(&AgentType::Grok, "grok");
    assert_eq!(grok_cmd, "grok");
    assert!(grok_uuid.is_none());
}
