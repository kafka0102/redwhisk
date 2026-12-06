//! TUI resume 命令构造单测（从 provider_descriptor_tests 拆出以控行数）。

use super::*;

// ===== build_tui_resume_command =====

#[test]
fn codex_tui_resume_uses_resume_subcommand_and_keeps_snapshot_flags() {
    assert_eq!(
        CodexDescriptor.build_tui_resume_command(
            "codex --dangerously-bypass-approvals-and-sandbox",
            "thread-abc"
        ),
        "codex resume thread-abc --dangerously-bypass-approvals-and-sandbox"
    );
    assert_eq!(
        CodexDescriptor.build_tui_resume_command("codex", "thread-xyz"),
        "codex resume thread-xyz"
    );
    assert_eq!(
        CodexDescriptor.build_tui_resume_command("", "thread-empty-snap"),
        "codex resume thread-empty-snap"
    );
}

#[test]
fn claude_tui_resume_injects_resume_flag_and_keeps_permission_mode() {
    assert_eq!(
        ClaudeDescriptor
            .build_tui_resume_command("claude --permission-mode bypassPermissions", "sess-1"),
        "claude --resume sess-1 --permission-mode bypassPermissions"
    );
    assert_eq!(
        ClaudeDescriptor.build_tui_resume_command("claude", "sess-2"),
        "claude --resume sess-2"
    );
}

#[test]
fn opencode_tui_resume_appends_session_flag_and_strips_structured_args() {
    assert_eq!(
        OpenCodeDescriptor.build_tui_resume_command("opencode --auto", "ses_abc"),
        "opencode --auto -s ses_abc"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_resume_command("opencode", "ses_xyz"),
        "opencode -s ses_xyz"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_resume_command("", "ses_fallback"),
        "opencode -s ses_fallback"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_resume_command("opencode run --format json --auto", "ses_1"),
        "opencode --auto -s ses_1"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_resume_command("opencode run --format=json --auto", "ses_2"),
        "opencode --auto -s ses_2"
    );
}

#[test]
fn grok_tui_resume_injects_resume_flag_strips_structured_and_keeps_always_approve() {
    assert_eq!(
        GrokDescriptor.build_tui_resume_command("grok --always-approve", "g-1"),
        "grok --resume g-1 --always-approve"
    );
    assert_eq!(
        GrokDescriptor.build_tui_resume_command("grok", "g-2"),
        "grok --resume g-2"
    );
    assert_eq!(
        GrokDescriptor.build_tui_resume_command("grok agent stdio --always-approve", "g-3"),
        "grok --resume g-3 --always-approve"
    );
    assert_eq!(
        GrokDescriptor.build_tui_resume_command("grok agent stdio", "g-4"),
        "grok --resume g-4"
    );
}

#[test]
fn antigravity_tui_resume_injects_r_flag_and_keeps_snapshot_args() {
    assert_eq!(
        AntigravityDescriptor
            .build_tui_resume_command("agy --dangerously-skip-permissions", "uuid-1"),
        "agy -r uuid-1 --dangerously-skip-permissions"
    );
    assert_eq!(
        AntigravityDescriptor.build_tui_resume_command("agy --mode plan", "uuid-2"),
        "agy -r uuid-2 --mode plan"
    );
    assert_eq!(
        AntigravityDescriptor.build_tui_resume_command("agy acp", "uuid-acp"),
        "agy -r uuid-acp"
    );
    assert_eq!(
        AntigravityDescriptor.build_tui_resume_command("", "uuid-empty"),
        "agy -r uuid-empty"
    );
    assert_eq!(
        AntigravityDescriptor.build_tui_resume_command(
            "agy --dangerously-skip-permissions --model 'Orchestrator (Neon)'",
            "uuid-neon"
        ),
        "agy -r uuid-neon --dangerously-skip-permissions --model 'Orchestrator (Neon)'"
    );
    assert_eq!(
        AntigravityDescriptor
            .build_tui_resume_command("agy acp --model 'Model acp (Beta)'", "uuid-acp-quoted"),
        "agy -r uuid-acp-quoted --model 'Model acp (Beta)'"
    );
}

#[test]
fn original_session_fallback_cwd_support_matches_provider_contract() {
    assert!(CodexDescriptor.supports_original_session_fallback_cwd());
    assert!(ClaudeDescriptor.supports_original_session_fallback_cwd());
    assert!(AntigravityDescriptor.supports_original_session_fallback_cwd());
    assert!(!OpenCodeDescriptor.supports_original_session_fallback_cwd());
    assert!(!GrokDescriptor.supports_original_session_fallback_cwd());
    assert!(!DeepSeekDescriptor.supports_original_session_fallback_cwd());
}

#[test]
fn codex_original_session_resume_appends_cd_flag_when_fallback_dir_present_and_missing() {
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command(
            "codex --dangerously-bypass-approvals-and-sandbox",
            "thread-abc",
            Some("/tmp/repo-main"),
        ),
        "codex resume thread-abc --dangerously-bypass-approvals-and-sandbox -C '/tmp/repo-main'"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command(
            "codex",
            "thread-abc",
            Some("/tmp/it's here"),
        ),
        "codex resume thread-abc -C '/tmp/it'\"'\"'s here'"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command(
            "codex -C /existing/dir",
            "thread-abc",
            Some("/tmp/repo-main"),
        ),
        "codex resume thread-abc -C /existing/dir"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command(
            "codex --cd /existing/dir",
            "thread-abc",
            Some("/tmp/repo-main"),
        ),
        "codex resume thread-abc --cd /existing/dir"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command(
            "codex --cd=/existing/dir",
            "thread-abc",
            Some("/tmp/repo-main"),
        ),
        "codex resume thread-abc --cd=/existing/dir"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command("codex", "thread-abc", None),
        "codex resume thread-abc"
    );
    assert_eq!(
        CodexDescriptor.build_original_session_resume_command("codex", "thread-abc", Some("   ")),
        "codex resume thread-abc"
    );
}

#[test]
fn claude_and_antigravity_original_session_resume_delegate_without_appending_cd() {
    assert_eq!(
        ClaudeDescriptor.build_original_session_resume_command(
            "claude --permission-mode bypassPermissions",
            "s-1",
            Some("/repo/main"),
        ),
        "claude --resume s-1 --permission-mode bypassPermissions"
    );
    assert_eq!(
        AntigravityDescriptor.build_original_session_resume_command(
            "agy acp",
            "ag-1",
            Some("/repo/main"),
        ),
        "agy -r ag-1"
    );
}
