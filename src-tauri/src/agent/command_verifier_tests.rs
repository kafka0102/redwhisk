use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use super::*;
use crate::types::agent_profile::AgentType;

fn write_executable_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("write test script");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("chmod test script");
    path
}

#[test]
fn identifies_all_supported_agents_from_version_outputs() {
    assert_eq!(
        identify_agent_from_version("codex-cli 0.172.0"),
        Some(AgentType::Codex)
    );
    assert_eq!(
        identify_agent_from_version("2.1.227 (Claude Code)"),
        Some(AgentType::Claude)
    );
    assert_eq!(
        identify_agent_from_version("opencode v2.4.1"),
        Some(AgentType::OpenCode)
    );
    assert_eq!(
        identify_agent_from_version("grok 1.0.77 (50ca579fa996) [stable]"),
        Some(AgentType::Grok)
    );
    assert_eq!(
        identify_agent_from_version("antigravity 1.5.20"),
        Some(AgentType::Antigravity)
    );
    assert_eq!(
        identify_agent_from_version("agy 1.5.20"),
        Some(AgentType::Antigravity)
    );
    assert_eq!(
        identify_agent_from_version("deepseek harness 0.2.0"),
        Some(AgentType::DeepSeek)
    );
    assert_eq!(
        identify_agent_from_version("dsh 0.2.0-rc.2"),
        Some(AgentType::DeepSeek)
    );
    assert_eq!(identify_agent_from_version("1.5.20"), None);
    assert_eq!(identify_agent_from_version("0.2.0-rc.2"), None);
    assert_eq!(identify_agent_from_version("v22.14.0"), None);
}

#[test]
fn identifies_all_supported_agents_from_help_outputs_including_bare_version_clis() {
    let codex_help = "Codex CLI\n\nUsage: codex [OPTIONS] [PROMPT]\n  app-server  Run app server";
    let claude_help =
        "Usage: claude [options] [command] [prompt]\n\nClaude Code - starts an interactive session";
    let opencode_help =
        "DESCRIPTION\n  OpenCode command line interface\n\nUSAGE\n  opencode <subcommand> [flags]";
    let grok_help = "Grok Build TUI\n\nUsage: grok [OPTIONS] [PROMPT] [COMMAND]";
    let agy_help = "Usage of agy:\n  -i  Short alias for --prompt-interactive\n\nAvailable subcommands:\n  acp  Start the Agent Client Protocol (ACP) stdio server";
    let dsh_help = "Usage: dsh [--profile] <name> [options] [app-args...]\n\ndsh: boot a DeepSeek Harness profile";

    assert_eq!(identify_agent_from_help(codex_help), Some(AgentType::Codex));
    assert_eq!(
        identify_agent_from_help(claude_help),
        Some(AgentType::Claude)
    );
    assert_eq!(
        identify_agent_from_help(opencode_help),
        Some(AgentType::OpenCode)
    );
    assert_eq!(identify_agent_from_help(grok_help), Some(AgentType::Grok));
    assert_eq!(
        identify_agent_from_help(agy_help),
        Some(AgentType::Antigravity)
    );
    assert_eq!(
        identify_agent_from_help(dsh_help),
        Some(AgentType::DeepSeek)
    );

    assert_eq!(
        identify_agent_from_help("Usage: node [options] [ script.js ]"),
        None
    );
    assert_eq!(
        identify_agent_from_help(
            "Usage: ls [-@ABCFGHILOPRSTUWabcdefghiklmnopqrstuvwxy1%,] [file ...]"
        ),
        None
    );
    assert_eq!(identify_agent_from_help(""), None);
}

#[test]
fn ambiguous_outputs_matching_multiple_agents_return_none() {
    assert_eq!(
        identify_agent_from_version("codex-cli 1.0 opencode 2.0"),
        None
    );
    assert_eq!(identify_agent_from_help("Usage: codex\nClaude Code"), None);
}

#[test]
fn strips_ansi_escapes_and_extracts_first_alphanumeric_version_line() {
    let raw = "\x1b[32m  \n\x1b[1m---\x1b[0m\r\n\x1b[36mopencode v2.4.1\x1b[0m\r\nextra line";
    let clean = strip_ansi_escapes(raw);
    assert_eq!(
        extract_version_output(&clean).as_deref(),
        Some("opencode v2.4.1")
    );
}

#[test]
fn verify_agent_command_rejects_empty_and_missing_commands() {
    let empty_err = verify_agent_command(&AgentType::OpenCode, "   ").expect_err("empty");
    assert!(matches!(empty_err, AgentCommandVerifyError::Unavailable(_)));

    let missing_err = verify_agent_command(
        &AgentType::OpenCode,
        "/nonexistent/redwhisk-missing-agent-bin",
    )
    .expect_err("missing");
    assert!(matches!(
        missing_err,
        AgentCommandVerifyError::Unavailable(_)
    ));
}

#[test]
fn verify_agent_command_accepts_matching_script_and_rejects_mismatched_agent() {
    let temp = tempfile::tempdir().expect("temp dir");
    let opencode_bin = write_executable_script(
        temp.path(),
        "custom-opencode",
        "if [ \"$1\" = \"--version\" ]; then echo 'opencode v2.4.1'; exit 0; fi\nexit 1",
    );
    let codex_bin = write_executable_script(
        temp.path(),
        "custom-codex",
        "if [ \"$1\" = \"--version\" ]; then echo 'codex-cli 0.172.0'; exit 0; fi\nexit 1",
    );

    let verified = verify_agent_command(&AgentType::OpenCode, opencode_bin.to_str().unwrap())
        .expect("matching opencode");
    assert_eq!(verified.detected_agent_type, AgentType::OpenCode);
    assert_eq!(verified.version_output.as_deref(), Some("opencode v2.4.1"));

    let mismatch = verify_agent_command(&AgentType::OpenCode, codex_bin.to_str().unwrap())
        .expect_err("codex under opencode must fail");
    assert_eq!(
        mismatch,
        AgentCommandVerifyError::TypeMismatch {
            expected: AgentType::OpenCode,
            detected: AgentType::Codex,
            version_output: Some("codex-cli 0.172.0".to_string()),
        }
    );
}

#[test]
fn verify_agent_command_falls_back_to_stderr_help_for_bare_version_clis() {
    let temp = tempfile::tempdir().expect("temp dir");
    let agy_bin = write_executable_script(
        temp.path(),
        "custom-agy",
        "if [ \"$1\" = \"--version\" ]; then echo '1.5.20'; exit 0; fi\nif [ \"$1\" = \"--help\" ]; then echo 'Usage of agy:' >&2; echo '  -i  --prompt-interactive' >&2; echo '  acp  Agent Client Protocol' >&2; exit 0; fi",
    );
    let dsh_bin = write_executable_script(
        temp.path(),
        "custom-dsh",
        "if [ \"$1\" = \"--version\" ]; then echo '0.2.0-rc.2'; exit 0; fi\nif [ \"$1\" = \"--help\" ]; then echo 'Usage: dsh [--profile] <name>'; echo 'dsh: boot a DeepSeek Harness profile'; exit 0; fi",
    );

    let verified = verify_agent_command(&AgentType::Antigravity, agy_bin.to_str().unwrap())
        .expect("agy identified via stderr help");
    assert_eq!(verified.detected_agent_type, AgentType::Antigravity);
    assert_eq!(verified.version_output.as_deref(), Some("1.5.20"));

    let mismatch = verify_agent_command(&AgentType::Antigravity, dsh_bin.to_str().unwrap())
        .expect_err("dsh under antigravity must fail");
    assert_eq!(
        mismatch,
        AgentCommandVerifyError::TypeMismatch {
            expected: AgentType::Antigravity,
            detected: AgentType::DeepSeek,
            version_output: Some("0.2.0-rc.2".to_string()),
        }
    );
}

#[test]
fn verify_agent_command_rejects_non_agent_binaries_and_spoofed_args() {
    let temp = tempfile::tempdir().expect("temp dir");
    let node_bin = write_executable_script(
        temp.path(),
        "fake-node",
        "if [ \"$1\" = \"--version\" ]; then echo 'v22.14.0'; exit 0; fi\nif [ \"$1\" = \"--help\" ]; then echo 'Usage: node [options]'; exit 0; fi",
    );
    let spoof_bin = write_executable_script(temp.path(), "fake-echo", "echo \"$@\"; exit 0");

    let node_err = verify_agent_command(&AgentType::OpenCode, node_bin.to_str().unwrap())
        .expect_err("generic node binary must be rejected");
    assert_eq!(
        node_err,
        AgentCommandVerifyError::Unrecognized {
            expected: AgentType::OpenCode,
            version_output: Some("v22.14.0".to_string()),
        }
    );

    let spoof_cmd = format!("{} opencode", spoof_bin.display());
    let spoof_err = verify_agent_command(&AgentType::OpenCode, &spoof_cmd)
        .expect_err("spoofed echo command must be rejected");
    assert_eq!(
        spoof_err,
        AgentCommandVerifyError::Unrecognized {
            expected: AgentType::OpenCode,
            version_output: Some("--version".to_string()),
        }
    );
}

#[test]
fn verify_agent_command_supports_wrapper_preset_args_and_extra_flags() {
    let temp = tempfile::tempdir().expect("temp dir");
    let wrapper_bin = write_executable_script(
        temp.path(),
        "codex-profile",
        "if [ \"$1\" = \"work\" ] && [ \"$2\" = \"--version\" ]; then echo 'codex-cli 0.172.0'; exit 0; fi\nexit 2",
    );
    let codex_bin = write_executable_script(
        temp.path(),
        "codex-with-flags",
        "if [ \"$1\" = \"--version\" ]; then echo 'codex-cli 0.172.0'; exit 0; fi\nexit 1",
    );

    let wrapper_cmd = format!("{} work", wrapper_bin.display());
    let verified_wrapper =
        verify_agent_command(&AgentType::Codex, &wrapper_cmd).expect("wrapper with preset arg");
    assert_eq!(verified_wrapper.detected_agent_type, AgentType::Codex);
    assert_eq!(
        verified_wrapper.version_output.as_deref(),
        Some("codex-cli 0.172.0")
    );

    let flagged_cmd = format!("{} --model o3", codex_bin.display());
    let verified_flagged =
        verify_agent_command(&AgentType::Codex, &flagged_cmd).expect("command with extra flags");
    assert_eq!(verified_flagged.detected_agent_type, AgentType::Codex);
    assert_eq!(
        verified_flagged.version_output.as_deref(),
        Some("codex-cli 0.172.0")
    );
}
