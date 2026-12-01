use std::path::Path;
use std::time::Duration;

use crate::types::agent_profile::AgentType;

use super::command_detector::{run_command_lookup_with_path, CommandLookupResult};
use super::command_lookup_process::{output_with_timeout, LookupProcessError};
use super::provider_spawn::{build_provider_command_from_lookup, split_command_line};

const COMMAND_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_VERSION_OUTPUT_CHARS: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedAgentCommand {
    pub command: String,
    pub detected_agent_type: AgentType,
    pub version_output: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentCommandVerifyError {
    Unavailable(String),
    TypeMismatch {
        expected: AgentType,
        detected: AgentType,
        version_output: Option<String>,
    },
    Unrecognized {
        expected: AgentType,
        version_output: Option<String>,
    },
    ProbeFailed {
        expected: AgentType,
        cause: String,
    },
}

struct ProbeOutput {
    success: bool,
    combined: String,
}

/// 校验命令可执行性、执行 `--version`/`--help` 识别 CLI 真实类型，并返回版本信息。
pub fn verify_agent_command(
    agent_type: &AgentType,
    raw_command: &str,
) -> Result<VerifiedAgentCommand, AgentCommandVerifyError> {
    let (program, preset_args) = split_probe_command(raw_command)?;
    let lookup =
        run_command_lookup_with_path(program).map_err(AgentCommandVerifyError::Unavailable)?;

    let (version_output, version_match) =
        probe_version(program, &lookup, &preset_args, agent_type)?;
    if let Some(detected) = version_match {
        return evaluate_detected_agent(agent_type, lookup.command, detected, version_output);
    }

    if let Some(detected) = probe_help(program, &lookup, &preset_args, agent_type)? {
        return evaluate_detected_agent(agent_type, lookup.command, detected, version_output);
    }

    Err(AgentCommandVerifyError::Unrecognized {
        expected: agent_type.clone(),
        version_output,
    })
}

fn evaluate_detected_agent(
    expected: &AgentType,
    resolved_command: String,
    detected: AgentType,
    version_output: Option<String>,
) -> Result<VerifiedAgentCommand, AgentCommandVerifyError> {
    if &detected == expected {
        return Ok(VerifiedAgentCommand {
            command: resolved_command,
            detected_agent_type: detected,
            version_output,
        });
    }

    Err(AgentCommandVerifyError::TypeMismatch {
        expected: expected.clone(),
        detected,
        version_output,
    })
}

fn split_probe_command(raw_command: &str) -> Result<(&str, Vec<&str>), AgentCommandVerifyError> {
    let trimmed = raw_command.trim();
    if trimmed.is_empty() {
        return Err(AgentCommandVerifyError::Unavailable(
            "Agent command cannot be empty.".to_string(),
        ));
    }

    if Path::new(trimmed).is_file() {
        return Ok((trimmed, Vec::new()));
    }

    let (program, args) = split_command_line(trimmed);
    if program.is_empty() {
        return Err(AgentCommandVerifyError::Unavailable(
            "Agent command cannot be empty.".to_string(),
        ));
    }

    Ok((program, args))
}

fn probe_version(
    program: &str,
    lookup: &CommandLookupResult,
    preset_args: &[&str],
    expected: &AgentType,
) -> Result<(Option<String>, Option<AgentType>), AgentCommandVerifyError> {
    let base_args = vec!["--version".to_string()];
    let primary = run_probe(program, lookup, &base_args, expected)?;
    if primary.success {
        let version_output = extract_version_output(&primary.combined);
        let detected = identify_agent_from_version(&primary.combined);
        return Ok((version_output, detected));
    }

    if preset_args.is_empty() {
        return Ok((None, None));
    }

    // 仅在直接 `--version` 非零退出时再附带预设子命令参数（如 `codex-profile asxs`），
    // 防止 `echo opencode` 这类命令把后续 token 原样回显从而绕过校验。
    let with_preset_args = build_probe_args(preset_args, "--version");
    let secondary = run_probe(program, lookup, &with_preset_args, expected)?;
    if !secondary.success {
        return Ok((None, None));
    }

    Ok((
        extract_version_output(&secondary.combined),
        identify_agent_from_version(&secondary.combined),
    ))
}

fn probe_help(
    program: &str,
    lookup: &CommandLookupResult,
    preset_args: &[&str],
    expected: &AgentType,
) -> Result<Option<AgentType>, AgentCommandVerifyError> {
    let base_args = vec!["--help".to_string()];
    let primary = run_probe(program, lookup, &base_args, expected)?;
    if let Some(detected) = identify_agent_from_help(&primary.combined) {
        return Ok(Some(detected));
    }

    if primary.success || preset_args.is_empty() {
        return Ok(None);
    }

    let with_preset_args = build_probe_args(preset_args, "--help");
    let secondary = run_probe(program, lookup, &with_preset_args, expected)?;
    Ok(identify_agent_from_help(&secondary.combined))
}

fn build_probe_args(preset_args: &[&str], probe_flag: &str) -> Vec<String> {
    let mut args: Vec<String> = preset_args.iter().map(|arg| (*arg).to_string()).collect();
    args.push(probe_flag.to_string());
    args
}

fn run_probe(
    program: &str,
    lookup: &CommandLookupResult,
    args: &[String],
    expected: &AgentType,
) -> Result<ProbeOutput, AgentCommandVerifyError> {
    let command = build_provider_command_from_lookup(program, lookup, args);
    let output = output_with_timeout(command, COMMAND_PROBE_TIMEOUT).map_err(|error| {
        AgentCommandVerifyError::ProbeFailed {
            expected: expected.clone(),
            cause: format_probe_error(error),
        }
    })?;

    Ok(ProbeOutput {
        success: output.status.success(),
        combined: combine_output(&output.stdout, &output.stderr),
    })
}

fn format_probe_error(error: LookupProcessError) -> String {
    match error {
        LookupProcessError::Timeout => "Command probe timed out.".to_string(),
        LookupProcessError::Spawn(message) | LookupProcessError::Wait(message) => message,
    }
}

fn combine_output(stdout: &[u8], stderr: &[u8]) -> String {
    let out = strip_ansi_escapes(&String::from_utf8_lossy(stdout));
    let err = strip_ansi_escapes(&String::from_utf8_lossy(stderr));
    let out_trimmed = out.trim();
    let err_trimmed = err.trim();

    match (out_trimmed.is_empty(), err_trimmed.is_empty()) {
        (true, true) => String::new(),
        (false, true) => out_trimmed.to_string(),
        (true, false) => err_trimmed.to_string(),
        (false, false) => format!("{out_trimmed}\n{err_trimmed}"),
    }
}

pub(crate) fn strip_ansi_escapes(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if ch != '\r' {
            result.push(ch);
        }
    }

    result
}

pub(crate) fn extract_version_output(combined: &str) -> Option<String> {
    let first_line = combined
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && line.chars().any(char::is_alphanumeric))?;

    Some(truncate_chars(first_line, MAX_VERSION_OUTPUT_CHARS))
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let prefix: String = text.chars().take(max_chars.saturating_sub(3)).collect();
    format!("{prefix}...")
}

pub(crate) fn identify_agent_from_version(text: &str) -> Option<AgentType> {
    let lower = text.to_ascii_lowercase();
    let lines: Vec<&str> = lower
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();

    let matches = [
        (
            AgentType::Codex,
            lower.contains("codex-cli")
                || lines
                    .iter()
                    .any(|line| starts_with_cli_token(line, "codex")),
        ),
        (
            AgentType::Claude,
            lower.contains("claude code")
                || lower.contains("claude-code")
                || lines
                    .iter()
                    .any(|line| starts_with_cli_token(line, "claude")),
        ),
        (AgentType::OpenCode, lower.contains("opencode")),
        (
            AgentType::Grok,
            lower.contains("grok-cli")
                || lower.contains("grok build")
                || lines.iter().any(|line| starts_with_cli_token(line, "grok")),
        ),
        (
            AgentType::Antigravity,
            lower.contains("antigravity")
                || lines.iter().any(|line| starts_with_cli_token(line, "agy")),
        ),
        (
            AgentType::DeepSeek,
            lower.contains("deepseek")
                || lines.iter().any(|line| starts_with_cli_token(line, "dsh")),
        ),
    ];

    unique_match(&matches)
}

pub(crate) fn identify_agent_from_help(text: &str) -> Option<AgentType> {
    let lower = text.to_ascii_lowercase();
    let lines: Vec<&str> = lower
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();

    let matches = [
        (
            AgentType::Codex,
            lower.contains("codex cli")
                || has_usage_program(&lines, "codex")
                || (lower.contains("codex") && lower.contains("app-server")),
        ),
        (
            AgentType::Claude,
            lower.contains("claude code") || has_usage_program(&lines, "claude"),
        ),
        (
            AgentType::OpenCode,
            lower.contains("opencode command line interface")
                || has_usage_program(&lines, "opencode")
                || (lower.contains("opencode")
                    && (lower.contains("subcommands") || lower.contains("commands:"))),
        ),
        (
            AgentType::Grok,
            lower.contains("grok build") || has_usage_program(&lines, "grok"),
        ),
        (
            AgentType::Antigravity,
            lower.contains("antigravity")
                || has_usage_program(&lines, "agy")
                || (lower.contains("--prompt-interactive")
                    && lower.contains("agent client protocol")),
        ),
        (
            AgentType::DeepSeek,
            lower.contains("deepseek harness") || has_usage_program(&lines, "dsh"),
        ),
    ];

    unique_match(&matches)
}

fn unique_match(candidates: &[(AgentType, bool)]) -> Option<AgentType> {
    let mut matched: Option<AgentType> = None;
    for (agent_type, is_match) in candidates {
        if !*is_match {
            continue;
        }
        if matched.is_some() {
            return None;
        }
        matched = Some(agent_type.clone());
    }
    matched
}

fn starts_with_cli_token(line: &str, name: &str) -> bool {
    line == name
        || line.strip_prefix(name).is_some_and(|rest| {
            rest.starts_with(' ') || rest.starts_with('/') || rest.starts_with('\t')
        })
}

fn has_usage_program(lines: &[&str], program: &str) -> bool {
    for (index, line) in lines.iter().enumerate() {
        if let Some(rest) = line.strip_prefix("usage:") {
            let trimmed = rest.trim_start();
            if has_program_token(trimmed, program) {
                return true;
            }
        }
        if let Some(rest) = line.strip_prefix("usage of ") {
            let trimmed = rest.trim_start();
            if let Some(after) = trimmed.strip_prefix(program) {
                if after.is_empty()
                    || after.starts_with(':')
                    || after.starts_with(' ')
                    || after.starts_with('\t')
                {
                    return true;
                }
            }
        }
        if *line == "usage" {
            if let Some(next_line) = lines.get(index + 1) {
                if has_program_token(next_line, program) {
                    return true;
                }
            }
        }
    }
    false
}

fn has_program_token(text: &str, program: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed == program
        || trimmed.strip_prefix(program).is_some_and(|rest| {
            rest.starts_with(' ')
                || rest.starts_with('\t')
                || rest.starts_with('[')
                || rest.starts_with('<')
                || rest.starts_with('(')
        })
}

#[cfg(test)]
#[path = "command_verifier_tests.rs"]
mod tests;
