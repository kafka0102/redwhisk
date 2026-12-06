//! Antigravity (`agy`) `~/.gemini/config/hooks.json` 的安装、卸载与状态检测。
//!
//! 顶层按 hook 名分桶（`redwhisk-tui-status`），保留同一文件内其它产品的条目。
//! `SessionStart` / `PreInvocation` / `PostInvocation` / `Stop` 为扁平 handler 数组；
//! `PostToolUse` 为 `{ "matcher": "*", "hooks": [...] }` 分组。

use std::io;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::{
    command_hook, hook_command, is_our_command, load_json, matcher_group, save_json,
    TuiHookFileState,
};

const ANTIGRAVITY_SOURCE: &str = "antigravity";
const ANTIGRAVITY_HOOK_KEY: &str = "redwhisk-tui-status";
const ANTIGRAVITY_TIMEOUT_SECS: u64 = 5;
const FLAT_EVENTS: &[&str] = &["SessionStart", "PreInvocation", "PostInvocation", "Stop"];
const GROUPED_EVENT: &str = "PostToolUse";
const GROUPED_MATCHER: &str = "*";

pub fn install_antigravity_hooks(hooks_path: &Path, command_path: &str) -> io::Result<()> {
    let mut doc = if hooks_path.exists() {
        load_json(hooks_path)?
    } else {
        json!({})
    };
    if !doc.is_object() {
        doc = json!({});
    }
    remove_our_antigravity_commands(&mut doc, command_path);

    let command = hook_command(command_path, ANTIGRAVITY_SOURCE);
    let mut spec = Map::new();
    for event in FLAT_EVENTS {
        spec.insert(
            (*event).to_string(),
            Value::Array(vec![command_hook(&command, Some(ANTIGRAVITY_TIMEOUT_SECS))]),
        );
    }
    spec.insert(
        GROUPED_EVENT.to_string(),
        Value::Array(vec![matcher_group(
            Some(GROUPED_MATCHER),
            command_hook(&command, Some(ANTIGRAVITY_TIMEOUT_SECS)),
        )]),
    );

    if let Some(root) = doc.as_object_mut() {
        root.insert(ANTIGRAVITY_HOOK_KEY.to_string(), Value::Object(spec));
    }
    save_json(hooks_path, &doc)
}

pub fn uninstall_antigravity_hooks(hooks_path: &Path, command_path: &str) -> io::Result<()> {
    if !hooks_path.exists() {
        return Ok(());
    }
    let mut doc = load_json(hooks_path)?;
    remove_our_antigravity_commands(&mut doc, command_path);
    save_json(hooks_path, &doc)
}

pub fn antigravity_hook_file_state(
    hooks_path: &Path,
    command_path: &str,
) -> io::Result<TuiHookFileState> {
    if command_path.is_empty() || !hooks_path.exists() {
        return Ok(TuiHookFileState::Missing);
    }
    let doc = load_json(hooks_path)?;
    if !doc_has_our_antigravity_command(&doc, command_path) {
        return Ok(TuiHookFileState::Missing);
    }
    let Some(entry) = doc.get(ANTIGRAVITY_HOOK_KEY).and_then(Value::as_object) else {
        return Ok(TuiHookFileState::Outdated);
    };
    if entry.get("enabled").and_then(Value::as_bool) == Some(false) {
        return Ok(TuiHookFileState::Outdated);
    }
    let all_flat_ok = FLAT_EVENTS
        .iter()
        .all(|event| flat_event_matches(entry, event, command_path));
    let grouped_ok = grouped_event_matches(entry, GROUPED_EVENT, GROUPED_MATCHER, command_path);
    if all_flat_ok && grouped_ok {
        Ok(TuiHookFileState::Current)
    } else {
        Ok(TuiHookFileState::Outdated)
    }
}

fn handler_matches_our_command(handler: &Value, command_path: &str) -> bool {
    handler
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|command| is_our_command(command, command_path, ANTIGRAVITY_SOURCE))
}

fn handler_matches_current_spec(handler: &Value, command_path: &str) -> bool {
    handler_matches_our_command(handler, command_path)
        && handler.get("timeout").and_then(Value::as_u64) == Some(ANTIGRAVITY_TIMEOUT_SECS)
}

fn flat_event_matches(entry: &Map<String, Value>, event: &str, command_path: &str) -> bool {
    entry
        .get(event)
        .and_then(Value::as_array)
        .is_some_and(|handlers| {
            handlers
                .iter()
                .any(|handler| handler_matches_current_spec(handler, command_path))
        })
}

fn grouped_event_matches(
    entry: &Map<String, Value>,
    event: &str,
    expected_matcher: &str,
    command_path: &str,
) -> bool {
    entry
        .get(event)
        .and_then(Value::as_array)
        .is_some_and(|groups| {
            groups.iter().any(|group| {
                group.get("matcher").and_then(Value::as_str) == Some(expected_matcher)
                    && group
                        .get("hooks")
                        .and_then(Value::as_array)
                        .is_some_and(|hooks| {
                            hooks
                                .iter()
                                .any(|handler| handler_matches_current_spec(handler, command_path))
                        })
            })
        })
}

fn doc_has_our_antigravity_command(doc: &Value, command_path: &str) -> bool {
    let Some(root) = doc.as_object() else {
        return false;
    };
    root.values().any(|entry| {
        entry.as_object().is_some_and(|events| {
            events.values().any(|list| {
                list.as_array().is_some_and(|items| {
                    items.iter().any(|item| {
                        handler_matches_our_command(item, command_path)
                            || item
                                .get("hooks")
                                .and_then(Value::as_array)
                                .is_some_and(|nested| {
                                    nested.iter().any(|handler| {
                                        handler_matches_our_command(handler, command_path)
                                    })
                                })
                    })
                })
            })
        })
    })
}

fn remove_our_antigravity_commands(doc: &mut Value, command_path: &str) {
    let Some(root) = doc.as_object_mut() else {
        return;
    };
    for entry in root.values_mut() {
        let Some(events) = entry.as_object_mut() else {
            continue;
        };
        let mut empty_events = Vec::new();
        for (event_name, list_value) in events.iter_mut() {
            let Some(items) = list_value.as_array_mut() else {
                continue;
            };
            let before_len = items.len();
            let mut changed = false;
            items.retain_mut(|item| {
                if handler_matches_our_command(item, command_path) {
                    changed = true;
                    return false;
                }
                if let Some(nested) = item.get_mut("hooks").and_then(Value::as_array_mut) {
                    let nested_before = nested.len();
                    nested.retain(|handler| !handler_matches_our_command(handler, command_path));
                    if nested.len() != nested_before {
                        changed = true;
                    }
                    return !nested.is_empty();
                }
                true
            });
            if (changed || items.len() != before_len) && items.is_empty() {
                empty_events.push(event_name.clone());
            }
        }
        for event_name in empty_events {
            events.remove(&event_name);
        }
    }
    if root
        .get(ANTIGRAVITY_HOOK_KEY)
        .and_then(Value::as_object)
        .is_some_and(|events| events.keys().all(|key| key == "enabled"))
    {
        root.remove(ANTIGRAVITY_HOOK_KEY);
    }
}
