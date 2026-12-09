use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

/// 内存态 ACP / 会话实时 slash command 快照缓存（按 `(AgentType, project_id)` 隔离）。
#[derive(Debug, Clone, Default)]
pub struct AgentSlashCommandCache {
    entries: Arc<Mutex<HashMap<(AgentType, i64), Vec<AgentSlashCommand>>>>,
}

impl AgentSlashCommandCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&self, agent_type: AgentType, project_id: i64, commands: Vec<AgentSlashCommand>) {
        let normalized = commands
            .into_iter()
            .map(|mut cmd| {
                cmd.source = AgentSlashCommandSource::CachedSession;
                cmd
            })
            .collect();
        if let Ok(mut guard) = self.entries.lock() {
            guard.insert((agent_type, project_id), normalized);
        }
    }

    pub fn get(&self, agent_type: AgentType, project_id: i64) -> Option<Vec<AgentSlashCommand>> {
        self.entries
            .lock()
            .ok()
            .and_then(|guard| guard.get(&(agent_type, project_id)).cloned())
    }
}

/// 握手期间捕获早到的 `available_commands_update` 通知，避免在设置正式 handler 前丢失。
#[derive(Clone, Default)]
pub(crate) struct EarlyAcpCommandsCollector {
    captured: Arc<Mutex<Vec<(Option<String>, Vec<AgentSlashCommand>)>>>,
}

impl EarlyAcpCommandsCollector {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn record_notification(&self, method: &str, params: &Value) {
        if method != "session/update" {
            return;
        }
        let Some(commands) = parse_acp_available_commands_update(params) else {
            return;
        };
        let session_id = params
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_string);
        if let Ok(mut guard) = self.captured.lock() {
            guard.push((session_id, commands));
        }
    }

    pub(crate) fn take_latest_for_session(
        &self,
        parent_session_id: &str,
    ) -> Option<Vec<AgentSlashCommand>> {
        let Ok(mut guard) = self.captured.lock() else {
            return None;
        };
        let latest = guard
            .drain(..)
            .filter(|(sid, _)| sid.is_none() || sid.as_deref() == Some(parent_session_id))
            .map(|(_, commands)| commands)
            .next_back();
        latest
    }
}

/// 在永久 notification handler 注册完成并持有状态锁后回填握手期早到命令。
///
/// 若永久 handler 已先收到 `available_commands_update`（含空列表覆盖），丢弃旧快照避免覆盖新值。
pub(crate) fn resolve_early_commands_event(
    early_commands: &EarlyAcpCommandsCollector,
    session_id: &str,
    has_received_commands_update: bool,
    apply_commands: impl FnOnce(Vec<AgentSlashCommand>),
) -> Option<AgentStreamEvent> {
    if has_received_commands_update {
        return None;
    }
    let commands = early_commands.take_latest_for_session(session_id)?;
    apply_commands(commands.clone());
    Some(AgentStreamEvent::AvailableCommandsUpdated { commands })
}

/// 解析 ACP `available_commands_update` 载荷。
///
/// 校验 `params.update.sessionUpdate == "available_commands_update"`（兼容直接传 `update` 对象），
/// 提取 `availableCommands`（及兼容 `commands` 键）中非空 `name`、可选 `description`、`input.hint`，
/// `source = LiveSession`；缺 `name` 条目跳过；空数组返回 `Some(vec![])` 用于幂等覆盖旧命令。
pub fn parse_acp_available_commands_update(params: &Value) -> Option<Vec<AgentSlashCommand>> {
    let update = params.get("update").unwrap_or(params);
    if update.get("sessionUpdate").and_then(Value::as_str) != Some("available_commands_update") {
        return None;
    }

    let raw_items = update
        .get("availableCommands")
        .or_else(|| update.get("commands"))
        .and_then(Value::as_array)?;

    let mut seen = HashSet::new();
    let mut parsed = Vec::with_capacity(raw_items.len());
    for item in raw_items {
        let Some(raw_name) = item.get("name").and_then(Value::as_str) else {
            continue;
        };
        let name = raw_name.trim().trim_start_matches('/').trim();
        if name.is_empty() {
            continue;
        }
        if !seen.insert(name.to_ascii_lowercase()) {
            continue;
        }
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let input_hint = item
            .get("input")
            .and_then(|input| input.get("hint"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);

        parsed.push(AgentSlashCommand {
            name: name.to_string(),
            description,
            input_hint,
            source: AgentSlashCommandSource::LiveSession,
        });
    }

    Some(parsed)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_available_commands_update_with_hint_and_skips_missing_name() {
        let params = json!({
            "sessionId": "acp-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    {
                        "name": "review",
                        "description": "Review code changes",
                        "input": { "hint": "target" }
                    },
                    {
                        "name": "  ",
                        "description": "blank name should be skipped"
                    },
                    {
                        "description": "missing name should be skipped"
                    },
                    {
                        "name": "/compact",
                        "description": "Compact context"
                    }
                ]
            }
        });

        let parsed = parse_acp_available_commands_update(&params)
            .expect("available_commands_update should parse");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "review");
        assert_eq!(
            parsed[0].description.as_deref(),
            Some("Review code changes")
        );
        assert_eq!(parsed[0].input_hint.as_deref(), Some("target"));
        assert_eq!(parsed[0].source, AgentSlashCommandSource::LiveSession);
        assert_eq!(parsed[1].name, "compact");
        assert_eq!(parsed[1].input_hint, None);
    }

    #[test]
    fn parses_empty_available_commands_as_some_empty_for_idempotent_overwrite() {
        let params = json!({
            "sessionUpdate": "available_commands_update",
            "availableCommands": []
        });

        let parsed = parse_acp_available_commands_update(&params)
            .expect("empty availableCommands must return Some(vec![])");
        assert!(parsed.is_empty());
    }

    #[test]
    fn parses_fallback_commands_key_and_deduplicates_case_insensitively() {
        let params = json!({
            "update": {
                "sessionUpdate": "available_commands_update",
                "commands": [
                    { "name": "Search", "description": "First" },
                    { "name": "search", "description": "Duplicate" }
                ]
            }
        });

        let parsed = parse_acp_available_commands_update(&params).expect("commands fallback");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "Search");
        assert_eq!(parsed[0].description.as_deref(), Some("First"));
    }

    #[test]
    fn ignores_non_command_session_updates_and_missing_array() {
        assert_eq!(
            parse_acp_available_commands_update(&json!({
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": "hello" }
                }
            })),
            None
        );
        assert_eq!(
            parse_acp_available_commands_update(&json!({
                "update": { "sessionUpdate": "available_commands_update" }
            })),
            None
        );
    }

    #[test]
    fn command_cache_isolates_by_agent_and_project_and_marks_cached_source() {
        let cache = AgentSlashCommandCache::new();
        cache.update(
            AgentType::Antigravity,
            10,
            vec![AgentSlashCommand {
                name: "review".to_string(),
                description: Some("Review diff".to_string()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        );
        cache.update(
            AgentType::Grok,
            10,
            vec![AgentSlashCommand {
                name: "search".to_string(),
                description: None,
                input_hint: Some("query".to_string()),
                source: AgentSlashCommandSource::LiveSession,
            }],
        );

        let ag = cache
            .get(AgentType::Antigravity, 10)
            .expect("antigravity project 10 cached");
        assert_eq!(ag.len(), 1);
        assert_eq!(ag[0].name, "review");
        assert_eq!(ag[0].source, AgentSlashCommandSource::CachedSession);
        assert_eq!(cache.get(AgentType::Antigravity, 99), None);

        let grok = cache
            .get(AgentType::Grok, 10)
            .expect("grok project 10 cached");
        assert_eq!(grok[0].name, "search");
        assert_eq!(grok[0].source, AgentSlashCommandSource::CachedSession);

        cache.update(AgentType::Antigravity, 10, Vec::new());
        let cleared = cache
            .get(AgentType::Antigravity, 10)
            .expect("empty overwrite remains cached");
        assert!(cleared.is_empty());
    }

    #[test]
    fn early_collector_filters_child_sessions_and_keeps_latest_parent_update() {
        let collector = EarlyAcpCommandsCollector::new();
        collector.record_notification(
            "session/update",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "old" }]
                }
            }),
        );
        collector.record_notification(
            "session/update",
            &json!({
                "sessionId": "child-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "child_only" }]
                }
            }),
        );
        collector.record_notification(
            "session/update",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "latest" }]
                }
            }),
        );

        let taken = collector
            .take_latest_for_session("parent-1")
            .expect("parent commands");
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].name, "latest");

        collector.record_notification(
            "session/update",
            &json!({
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{
                        "name": "unscoped",
                        "description": "   ",
                        "input": { "hint": "  " }
                    }]
                }
            }),
        );
        let unscoped = collector
            .take_latest_for_session("parent-1")
            .expect("missing sessionId falls back to parent");
        assert_eq!(unscoped.len(), 1);
        assert_eq!(unscoped[0].name, "unscoped");
        assert_eq!(unscoped[0].description, None);
        assert_eq!(unscoped[0].input_hint, None);
    }

    #[test]
    fn early_collector_ignores_non_session_update_methods() {
        let collector = EarlyAcpCommandsCollector::new();
        collector.record_notification(
            "session/prompt",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "prompt_cmd" }]
                }
            }),
        );
        collector.record_notification(
            "custom/update",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "custom_cmd" }]
                }
            }),
        );

        assert_eq!(collector.take_latest_for_session("parent-1"), None);

        collector.record_notification(
            "session/update",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "valid_cmd" }]
                }
            }),
        );
        collector.record_notification(
            "custom/update",
            &json!({
                "sessionId": "parent-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "must_not_overwrite" }]
                }
            }),
        );
        let taken = collector
            .take_latest_for_session("parent-1")
            .expect("only session/update should be retained");
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].name, "valid_cmd");
    }

    #[test]
    fn resolve_early_commands_event_skips_when_live_already_received_and_backfills_otherwise() {
        let collector = EarlyAcpCommandsCollector::new();
        collector.record_notification(
            "session/update",
            &json!({
                "sessionId": "sess-1",
                "update": {
                    "sessionUpdate": "available_commands_update",
                    "availableCommands": [{ "name": "cmd-early" }]
                }
            }),
        );

        let mut applied = false;
        let skipped = resolve_early_commands_event(&collector, "sess-1", true, |_| {
            applied = true;
        });
        assert_eq!(skipped, None);
        assert!(!applied);

        let mut stored = Vec::new();
        let event = resolve_early_commands_event(&collector, "sess-1", false, |cmds| {
            stored = cmds;
        });
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].name, "cmd-early");
        assert_eq!(
            event,
            Some(AgentStreamEvent::AvailableCommandsUpdated { commands: stored })
        );
    }
}
