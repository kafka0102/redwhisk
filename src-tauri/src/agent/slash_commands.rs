use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent_skill::scanner::frontmatter::parse_skill_frontmatter;
use crate::types::agent_profile::AgentType;
use crate::types::agent_slash_command::{
    AgentSlashCommand, AgentSlashCommandAvailability, AgentSlashCommandSource,
    ListAgentSlashCommandsResponse,
};

const MAX_FALLBACK_DESCRIPTION_CHARS: usize = 120;

/// Codex 结构化会话（`codex app-server`）支持的原生斜杠命令。
///
/// Draft（未建 thread）仅暴露 `/review`；已有会话额外暴露 `/compact`。
pub fn codex_static_commands(has_active_session: bool) -> Vec<AgentSlashCommand> {
    let mut commands = Vec::new();
    if has_active_session {
        commands.push(AgentSlashCommand {
            name: "compact".to_string(),
            description: Some("Compact conversation context".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::BuiltIn,
        });
    }
    commands.push(AgentSlashCommand {
        name: "review".to_string(),
        description: Some("Review uncommitted changes or custom target".to_string()),
        input_hint: Some("[instructions]".to_string()),
        source: AgentSlashCommandSource::BuiltIn,
    });
    commands
}

/// Claude Code 非 TUI 独占的安全内置斜杠命令基准。
pub fn claude_static_commands() -> Vec<AgentSlashCommand> {
    vec![
        AgentSlashCommand {
            name: "clear".to_string(),
            description: Some("Clear conversation history".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::BuiltIn,
        },
        AgentSlashCommand {
            name: "compact".to_string(),
            description: Some("Compact conversation context".to_string()),
            input_hint: Some("[instructions]".to_string()),
            source: AgentSlashCommandSource::BuiltIn,
        },
        AgentSlashCommand {
            name: "cost".to_string(),
            description: Some("Show token usage and session cost".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::BuiltIn,
        },
        AgentSlashCommand {
            name: "doctor".to_string(),
            description: Some("Check Claude Code environment health".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::BuiltIn,
        },
        AgentSlashCommand {
            name: "init".to_string(),
            description: Some("Initialize project CLAUDE.md guide".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::BuiltIn,
        },
        AgentSlashCommand {
            name: "review".to_string(),
            description: Some("Review code changes".to_string()),
            input_hint: Some("[instructions]".to_string()),
            source: AgentSlashCommandSource::BuiltIn,
        },
    ]
}

/// 扫描 `~/.claude/commands` 与 `<workspace>/.claude/commands` 中的自定义命令（`.md`）。
///
/// 同名（忽略 ASCII 大小写）命令以项目级覆盖用户级；递归目录转换为 `dir:name`；
/// 软链逃逸根目录的条目会被忽略。
pub fn scan_claude_custom_commands(
    home_dir: Option<&Path>,
    workspace_path: Option<&Path>,
) -> Vec<AgentSlashCommand> {
    let mut by_key: HashMap<String, AgentSlashCommand> = HashMap::new();

    if let Some(home) = home_dir {
        let user_root = home.join(".claude").join("commands");
        for cmd in scan_claude_commands_root(&user_root, AgentSlashCommandSource::UserCustom) {
            by_key.insert(cmd.name.to_ascii_lowercase(), cmd);
        }
    }

    if let Some(workspace) = workspace_path {
        let project_root = workspace.join(".claude").join("commands");
        for cmd in scan_claude_commands_root(&project_root, AgentSlashCommandSource::ProjectCustom)
        {
            by_key.insert(cmd.name.to_ascii_lowercase(), cmd);
        }
    }

    let mut commands: Vec<AgentSlashCommand> = by_key.into_values().collect();
    commands.sort_by(|left, right| {
        left.name
            .to_ascii_lowercase()
            .cmp(&right.name.to_ascii_lowercase())
            .then_with(|| left.name.cmp(&right.name))
    });
    commands
}

/// 按 Provider 与会话上下文汇总可用斜杠命令。
pub fn discover_slash_commands(
    agent_type: &AgentType,
    project_id: i64,
    has_active_session: bool,
    workspace_path: Option<&Path>,
    home_dir: Option<&Path>,
    live_commands: Option<Vec<AgentSlashCommand>>,
    cache: &AgentSlashCommandCache,
) -> ListAgentSlashCommandsResponse {
    match agent_type {
        AgentType::Codex => ListAgentSlashCommandsResponse {
            commands: codex_static_commands(has_active_session),
            availability: AgentSlashCommandAvailability::Ready,
        },
        AgentType::Claude => {
            let custom = scan_claude_custom_commands(home_dir, workspace_path);
            let cached = cache.get(AgentType::Claude, project_id);
            let commands = merge_claude_commands(
                custom,
                live_commands.filter(|cmds| !cmds.is_empty()).or(cached),
                claude_static_commands(),
            );
            ListAgentSlashCommandsResponse {
                commands,
                availability: AgentSlashCommandAvailability::Ready,
            }
        }
        AgentType::OpenCode => ListAgentSlashCommandsResponse {
            commands: Vec::new(),
            availability: AgentSlashCommandAvailability::Unsupported,
        },
        AgentType::Antigravity | AgentType::Grok | AgentType::DeepSeek => {
            if let Some(live) = live_commands.filter(|cmds| !cmds.is_empty()) {
                return ListAgentSlashCommandsResponse {
                    commands: live,
                    availability: AgentSlashCommandAvailability::Ready,
                };
            }
            if let Some(cached) = cache
                .get(agent_type.clone(), project_id)
                .filter(|cmds| !cmds.is_empty())
            {
                return ListAgentSlashCommandsResponse {
                    commands: cached,
                    availability: AgentSlashCommandAvailability::Ready,
                };
            }
            ListAgentSlashCommandsResponse {
                commands: Vec::new(),
                availability: AgentSlashCommandAvailability::PendingConnection,
            }
        }
    }
}

fn merge_claude_commands(
    custom: Vec<AgentSlashCommand>,
    runtime: Option<Vec<AgentSlashCommand>>,
    built_ins: Vec<AgentSlashCommand>,
) -> Vec<AgentSlashCommand> {
    let mut seen = HashSet::new();
    let mut merged = Vec::new();

    for cmd in custom {
        if seen.insert(cmd.name.to_ascii_lowercase()) {
            merged.push(cmd);
        }
    }
    if let Some(runtime_cmds) = runtime {
        for cmd in runtime_cmds {
            if seen.insert(cmd.name.to_ascii_lowercase()) {
                merged.push(cmd);
            }
        }
    }
    for cmd in built_ins {
        if seen.insert(cmd.name.to_ascii_lowercase()) {
            merged.push(cmd);
        }
    }
    merged
}

fn scan_claude_commands_root(
    root: &Path,
    source: AgentSlashCommandSource,
) -> Vec<AgentSlashCommand> {
    if !root.is_dir() {
        return Vec::new();
    }
    let Ok(canonical_root) = root.canonicalize() else {
        return Vec::new();
    };
    let mut visited_dirs = HashSet::new();
    let mut commands = Vec::new();
    collect_claude_commands_in_dir(
        &canonical_root,
        &canonical_root,
        &[],
        &source,
        &mut visited_dirs,
        &mut commands,
    );
    commands
}

fn collect_claude_commands_in_dir(
    current_dir: &Path,
    canonical_root: &Path,
    prefix: &[String],
    source: &AgentSlashCommandSource,
    visited_dirs: &mut HashSet<PathBuf>,
    out: &mut Vec<AgentSlashCommand>,
) {
    let Ok(canonical_dir) = current_dir.canonicalize() else {
        return;
    };
    if !canonical_dir.starts_with(canonical_root) || !visited_dirs.insert(canonical_dir.clone()) {
        return;
    }

    let Ok(entries) = fs::read_dir(&canonical_dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    paths.sort();

    for entry_path in paths {
        let Ok(resolved) = entry_path.canonicalize() else {
            continue;
        };
        if !resolved.starts_with(canonical_root) {
            continue;
        }
        if resolved.is_dir() {
            let Some(segment) = entry_path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::trim)
                .filter(|name| !name.is_empty() && !name.starts_with('.'))
            else {
                continue;
            };
            let mut next_prefix = prefix.to_vec();
            next_prefix.push(segment.to_string());
            collect_claude_commands_in_dir(
                &resolved,
                canonical_root,
                &next_prefix,
                source,
                visited_dirs,
                out,
            );
            continue;
        }
        if !resolved.is_file() {
            continue;
        }
        let is_markdown = entry_path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
        if !is_markdown {
            continue;
        }
        let Some(stem) = entry_path
            .file_stem()
            .and_then(|name| name.to_str())
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        let command_name = if prefix.is_empty() {
            stem.to_string()
        } else {
            format!("{}:{stem}", prefix.join(":"))
        };
        let Ok(contents) = fs::read_to_string(&resolved) else {
            continue;
        };
        let (description, input_hint) = parse_claude_command_markdown(&contents);
        out.push(AgentSlashCommand {
            name: command_name,
            description,
            input_hint,
            source: source.clone(),
        });
    }
}

fn parse_claude_command_markdown(contents: &str) -> (Option<String>, Option<String>) {
    let frontmatter = parse_skill_frontmatter(contents, "");
    let input_hint = extract_frontmatter_argument_hint(contents);
    let description = frontmatter
        .description
        .or_else(|| first_non_empty_body_summary(contents));
    (description, input_hint)
}

fn extract_frontmatter_argument_hint(contents: &str) -> Option<String> {
    let mut lines = contents.lines();
    let first = lines.next()?.trim_start_matches('\u{feff}').trim();
    if first != "---" {
        return None;
    }
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let Some((raw_key, raw_rest)) = line.split_once(':') else {
            continue;
        };
        let key = raw_key.trim();
        if key == "argument-hint" || key == "input-hint" {
            let value = raw_rest.trim();
            let unquoted = if (value.starts_with('"') && value.ends_with('"') && value.len() >= 2)
                || (value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2)
            {
                value[1..value.len() - 1].trim()
            } else {
                value
            };
            if !unquoted.is_empty() {
                return Some(unquoted.to_string());
            }
        }
    }
    None
}

fn first_non_empty_body_summary(contents: &str) -> Option<String> {
    let mut lines = contents.lines().peekable();
    if let Some(first) = lines.peek() {
        if first.trim_start_matches('\u{feff}').trim() == "---" {
            let _ = lines.next();
            for line in lines.by_ref() {
                if line.trim() == "---" {
                    break;
                }
            }
        }
    }
    for line in lines {
        let trimmed = line.trim().trim_start_matches('#').trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
        if normalized.is_empty() {
            continue;
        }
        let truncated: String = normalized
            .chars()
            .take(MAX_FALLBACK_DESCRIPTION_CHARS)
            .collect();
        return Some(truncated);
    }
    None
}

#[cfg(test)]
#[path = "slash_commands_tests.rs"]
mod tests;
