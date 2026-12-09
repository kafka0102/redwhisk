use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::message::ClaudeStreamMessage;
use super::session::{ClaudeSessionConfig, SessionState};
use crate::agent::slash_commands::{claude_static_commands, scan_claude_custom_commands};
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

pub(super) fn resolve_config_home(config_home: Option<&Path>) -> Option<PathBuf> {
    config_home
        .map(|path| path.to_path_buf())
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
}

/// 解析 Claude `system/init` 事件中的 `slash_commands` 字符串数组。
pub fn parse_claude_slash_commands(value: &Value) -> Vec<String> {
    let Some(items) = value.get("slash_commands").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let Some(raw) = item.as_str() else {
            continue;
        };
        let normalized = raw.trim().trim_start_matches('/').trim();
        if normalized.is_empty() {
            continue;
        }
        if seen.insert(normalized.to_ascii_lowercase()) {
            out.push(normalized.to_string());
        }
    }
    out
}

/// 将 `system/init` 提取的命令名列表与自定义命令、安全内置描述合并映射。
pub fn map_system_init_commands(
    names: &[String],
    custom: &[AgentSlashCommand],
) -> Vec<AgentSlashCommand> {
    if names.is_empty() {
        return Vec::new();
    }
    let custom_by_key: HashMap<String, &AgentSlashCommand> = custom
        .iter()
        .map(|cmd| (cmd.name.to_ascii_lowercase(), cmd))
        .collect();
    let built_in_by_key: HashMap<String, AgentSlashCommand> = claude_static_commands()
        .into_iter()
        .map(|cmd| (cmd.name.to_ascii_lowercase(), cmd))
        .collect();

    let mut seen = HashSet::new();
    let mut mapped = Vec::with_capacity(names.len());
    for raw_name in names {
        let name = raw_name.trim().trim_start_matches('/').trim();
        if name.is_empty() {
            continue;
        }
        let key = name.to_ascii_lowercase();
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(custom_cmd) = custom_by_key.get(&key) {
            mapped.push((*custom_cmd).clone());
        } else if let Some(built_in_cmd) = built_in_by_key.get(&key) {
            mapped.push(built_in_cmd.clone());
        } else {
            mapped.push(AgentSlashCommand {
                name: name.to_string(),
                description: None,
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            });
        }
    }
    mapped
}

pub(super) fn parse_system_init(value: &Value) -> ClaudeStreamMessage {
    ClaudeStreamMessage::SystemInit {
        session_id: value
            .get("session_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        model: value.get("model").and_then(Value::as_str).map(String::from),
        cwd: value.get("cwd").and_then(Value::as_str).map(String::from),
        tools: value
            .get("tools")
            .and_then(Value::as_array)
            .map(|tools| {
                tools
                    .iter()
                    .filter_map(|tool| tool.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default(),
        slash_commands: parse_claude_slash_commands(value),
    }
}

pub(super) fn apply_system_init(
    state: &Arc<Mutex<SessionState>>,
    config: &ClaudeSessionConfig,
    session_id: String,
    model: Option<String>,
    cwd: Option<String>,
    slash_commands: Vec<String>,
) -> Vec<AgentStreamEvent> {
    let resolved_commands =
        resolve_system_init_commands(&slash_commands, config.config_home.as_deref(), &config.cwd);
    if let Ok(mut guard) = state.lock() {
        if guard.session_id.is_none() {
            guard.session_id = Some(session_id.clone());
        }
        if model.is_some() {
            guard.current_model = model.clone();
        }
        if cwd.is_some() {
            guard.last_known_cwd = cwd.clone();
        }
        if !resolved_commands.is_empty() {
            guard.available_slash_commands = resolved_commands.clone();
        }
    }
    let mut events = Vec::new();
    if !session_id.is_empty() {
        events.push(AgentStreamEvent::ThreadStarted {
            thread_id: session_id,
        });
    }
    if let Some(model_id) = model.filter(|m| !m.is_empty()) {
        events.push(AgentStreamEvent::ModelChanged { model_id });
    }
    if !resolved_commands.is_empty() {
        events.push(AgentStreamEvent::AvailableCommandsUpdated {
            commands: resolved_commands,
        });
    }
    events
}

fn resolve_system_init_commands(
    names: &[String],
    config_home: Option<&Path>,
    cwd: &str,
) -> Vec<AgentSlashCommand> {
    if names.is_empty() {
        return Vec::new();
    }
    let home = resolve_config_home(config_home);
    let workspace = (!cwd.trim().is_empty()).then_some(Path::new(cwd));
    let custom = scan_claude_custom_commands(home.as_deref(), workspace);
    map_system_init_commands(names, &custom)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_claude_slash_commands_with_trim_dedup_and_missing_default_empty() {
        assert!(parse_claude_slash_commands(&json!({ "type": "system" })).is_empty());

        let parsed = parse_claude_slash_commands(&json!({
            "slash_commands": [" /compact ", "review", "Compact", "  ", "/git:commit"]
        }));
        assert_eq!(parsed, vec!["compact", "review", "git:commit"]);
    }

    #[test]
    fn maps_system_init_commands_preserving_custom_and_builtin_metadata() {
        let custom = vec![AgentSlashCommand {
            name: "deploy".into(),
            description: Some("Deploy service".into()),
            input_hint: Some("[env]".into()),
            source: AgentSlashCommandSource::ProjectCustom,
        }];
        let mapped = map_system_init_commands(
            &[
                "compact".into(),
                "deploy".into(),
                "mcp:issue".into(),
                "DEPLOY".into(),
            ],
            &custom,
        );

        assert_eq!(mapped.len(), 3);
        assert_eq!(mapped[0].name, "compact");
        assert_eq!(mapped[0].source, AgentSlashCommandSource::BuiltIn);
        assert!(mapped[0].description.is_some());

        assert_eq!(mapped[1].name, "deploy");
        assert_eq!(mapped[1].source, AgentSlashCommandSource::ProjectCustom);
        assert_eq!(mapped[1].input_hint.as_deref(), Some("[env]"));

        assert_eq!(mapped[2].name, "mcp:issue");
        assert_eq!(mapped[2].source, AgentSlashCommandSource::LiveSession);
        assert_eq!(mapped[2].description, None);
    }

    #[test]
    fn empty_names_maps_to_empty_vec() {
        let custom = vec![AgentSlashCommand {
            name: "deploy".into(),
            description: None,
            input_hint: None,
            source: AgentSlashCommandSource::ProjectCustom,
        }];
        assert!(map_system_init_commands(&[], &custom).is_empty());
    }
}
