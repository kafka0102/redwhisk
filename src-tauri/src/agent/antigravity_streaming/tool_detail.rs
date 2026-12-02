//! Antigravity ACP `tool_call` / `tool_call_update` → `ToolCallDetail` 归一（纯函数）。

use serde_json::Value;

use crate::types::agent_session_stream::{SearchMode, ToolCallDetail};

#[derive(Clone, Copy)]
enum ToolCategory {
    Shell,
    Read,
    Write,
    Edit,
    Search,
    InvokeSubagent,
}

/// 将合并后的工具元信息、输入、输出与位置列表映射为统一 `ToolCallDetail` 与展示名。
pub fn map_antigravity_tool_detail(
    title: Option<&str>,
    kind: Option<&str>,
    input: &Value,
    output: Option<&str>,
    locations: &[String],
) -> (ToolCallDetail, String) {
    map_antigravity_tool_detail_with_name(None, title, kind, input, output, locations)
}

/// 在 `map_antigravity_tool_detail` 基础上额外接收工具原始 `name` 字段。
pub fn map_antigravity_tool_detail_with_name(
    name: Option<&str>,
    title: Option<&str>,
    kind: Option<&str>,
    input: &Value,
    output: Option<&str>,
    locations: &[String],
) -> (ToolCallDetail, String) {
    let trimmed_name = name.map(str::trim).filter(|value| !value.is_empty());
    let trimmed_title = title.map(str::trim).filter(|value| !value.is_empty());
    let trimmed_kind = kind.map(str::trim).filter(|value| !value.is_empty());
    let category = classify(trimmed_kind, trimmed_title, trimmed_name);

    let Some(category) = category else {
        let raw_input = raw_input_string(input);
        let fallback_name = trimmed_title
            .or(trimmed_name)
            .or(trimmed_kind)
            .unwrap_or("tool")
            .to_string();
        return (
            ToolCallDetail::Unknown {
                raw_input,
                raw_output: output.map(str::to_string),
            },
            fallback_name,
        );
    };

    match category {
        ToolCategory::Shell => {
            let command = string_field(
                input,
                &[
                    "command",
                    "cmd",
                    "command_line",
                    "CommandLine",
                    "commandLine",
                ],
            )
            .or_else(|| trimmed_title.map(str::to_string))
            .unwrap_or_default();
            (
                ToolCallDetail::Shell {
                    command,
                    output: output.map(str::to_string),
                    exit_code: input
                        .get("exit_code")
                        .or_else(|| input.get("exitCode"))
                        .and_then(Value::as_i64)
                        .map(|value| value as i32),
                },
                "shell".to_string(),
            )
        }
        ToolCategory::Read => (
            ToolCallDetail::Read {
                path: path_field(input, locations),
                content: output.map(str::to_string),
            },
            "read".to_string(),
        ),
        ToolCategory::Write => (
            ToolCallDetail::Write {
                path: path_field(input, locations),
                content: string_field(input, &["content", "text", "CodeContent", "code_content"])
                    .or_else(|| output.map(str::to_string)),
            },
            "write".to_string(),
        ),
        ToolCategory::Edit => (
            ToolCallDetail::Edit {
                path: path_field(input, locations),
                diff: string_field(input, &["diff", "patch"])
                    .or_else(|| output.map(str::to_string)),
            },
            "edit".to_string(),
        ),
        ToolCategory::Search => {
            let query = string_field(input, &["query", "Query", "pattern", "Pattern"])
                .unwrap_or_else(|| path_field(input, locations));
            let matches = output
                .map(|text| {
                    text.lines()
                        .filter(|line| !line.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            (
                ToolCallDetail::Search {
                    query,
                    mode: SearchMode::Content,
                    matches,
                },
                "search".to_string(),
            )
        }
        ToolCategory::InvokeSubagent => {
            let prompt = trimmed_string_field(
                input,
                &["Role", "role", "TypeName", "type_name", "typeName"],
            );
            (
                ToolCallDetail::CollabAgent {
                    prompt,
                    receiver_thread_ids: Vec::new(),
                    sender_thread_id: None,
                },
                "invoke_subagent".to_string(),
            )
        }
    }
}

/// 合并单帧 `update` 中的 `args` 与 `rawInput`：先合并 `args`，再用 `rawInput` 覆盖同名字段。
pub fn merge_raw_input_and_args(existing: &Value, update: &Value) -> Value {
    let after_args = match update.get("args") {
        Some(args) => merge_tool_input(existing, args),
        None => existing.clone(),
    };
    match update.get("rawInput") {
        Some(raw_input) => merge_tool_input(&after_args, raw_input),
        None => after_args,
    }
}

/// 合并同一 `toolCallId` 跨帧到达的 `rawInput`。
///
/// 两者皆为 JSON 对象时浅合并（新字段覆盖旧字段，保留旧帧特有字段）；
/// `incoming` 为 `Null` 时保留 `existing`。
pub fn merge_tool_input(existing: &Value, incoming: &Value) -> Value {
    if incoming.is_null() {
        return existing.clone();
    }
    match (existing, incoming) {
        (Value::Object(previous), Value::Object(next)) => {
            let mut merged = previous.clone();
            for (key, value) in next {
                merged.insert(key.clone(), value.clone());
            }
            Value::Object(merged)
        }
        (_, incoming) => incoming.clone(),
    }
}

/// 合并同一 `toolCallId` 跨帧到达的可展示输出文本。
pub fn merge_tool_output(existing: Option<String>, incoming: Option<String>) -> Option<String> {
    incoming.or(existing)
}

/// 提取 ACP `locations[].path`。
pub fn location_paths(update: &Value) -> Vec<String> {
    update
        .get("locations")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("path").and_then(Value::as_str))
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// 从 `content` 块数组或 `rawOutput` 提取可展示文本。
pub fn tool_output_text(update: &Value) -> Option<String> {
    if let Some(content) = update.get("content") {
        let mut parts = Vec::new();
        collect_content_text(content, &mut parts);
        let joined = parts.join("");
        if !joined.is_empty() {
            return Some(joined);
        }
    }
    let raw = update.get("rawOutput")?;
    raw_output_to_text(raw)
}

fn classify(kind: Option<&str>, title: Option<&str>, name: Option<&str>) -> Option<ToolCategory> {
    if is_invoke_subagent(title, name) {
        return Some(ToolCategory::InvokeSubagent);
    }
    let title_lower = title.map(str::to_ascii_lowercase).unwrap_or_default();
    let name_lower = name.map(str::to_ascii_lowercase).unwrap_or_default();
    if let Some(kind_value) = kind {
        match kind_value.to_ascii_lowercase().as_str() {
            "execute" | "shell" | "terminal" => return Some(ToolCategory::Shell),
            "read" => return Some(ToolCategory::Read),
            "write" => return Some(ToolCategory::Write),
            "edit" => {
                if (title_lower.contains("write") || name_lower.contains("write"))
                    && !title_lower.contains("edit")
                    && !title_lower.contains("replace")
                    && !title_lower.contains("patch")
                    && !name_lower.contains("edit")
                    && !name_lower.contains("replace")
                    && !name_lower.contains("patch")
                {
                    return Some(ToolCategory::Write);
                }
                return Some(ToolCategory::Edit);
            }
            "search" => return Some(ToolCategory::Search),
            _ => {}
        }
    }
    classify_title(&name_lower).or_else(|| classify_title(&title_lower))
}

fn is_invoke_subagent(title: Option<&str>, name: Option<&str>) -> bool {
    name.is_some_and(|value| value.eq_ignore_ascii_case("invoke_subagent"))
        || title.is_some_and(|value| {
            value.eq_ignore_ascii_case("run invoke_subagent")
                || value.eq_ignore_ascii_case("invoke_subagent")
        })
}

fn classify_title(signal: &str) -> Option<ToolCategory> {
    if signal.is_empty() {
        return None;
    }
    if signal.contains("terminal")
        || signal.contains("command")
        || signal.contains("shell")
        || signal.contains("bash")
        || signal.contains("exec")
    {
        return Some(ToolCategory::Shell);
    }
    if signal.contains("write") || signal.contains("create_file") {
        return Some(ToolCategory::Write);
    }
    if signal.contains("edit") || signal.contains("patch") || signal.contains("replace") {
        return Some(ToolCategory::Edit);
    }
    if signal.contains("read") || signal.contains("view_file") {
        return Some(ToolCategory::Read);
    }
    if signal.contains("search")
        || signal.contains("grep")
        || signal.contains("glob")
        || signal.contains("find_by_name")
    {
        return Some(ToolCategory::Search);
    }
    None
}

fn collect_content_text(value: &Value, parts: &mut Vec<String>) {
    match value {
        Value::Array(items) => {
            for item in items {
                collect_content_text(item, parts);
            }
        }
        Value::String(text) if !text.is_empty() => parts.push(text.clone()),
        Value::Object(fields) => match fields.get("type").and_then(Value::as_str) {
            Some("terminal") => {}
            Some("diff") => {
                if let Some(new_text) = fields.get("newText").and_then(Value::as_str) {
                    if !new_text.is_empty() {
                        parts.push(new_text.to_string());
                    }
                }
            }
            Some("text") => {
                if let Some(text) = fields.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        parts.push(text.to_string());
                    }
                }
            }
            _ => {
                if let Some(text) = fields.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        parts.push(text.to_string());
                    }
                } else if let Some(inner) = fields.get("content") {
                    collect_content_text(inner, parts);
                }
            }
        },
        _ => {}
    }
}

fn raw_output_to_text(raw: &Value) -> Option<String> {
    match raw {
        Value::Null => None,
        Value::String(text) => (!text.is_empty()).then(|| text.clone()),
        Value::Object(map) => {
            for key in [
                "output", "stdout", "text", "content", "result", "error", "message",
            ] {
                if let Some(text) = map.get(key).and_then(Value::as_str) {
                    if !text.is_empty() {
                        return Some(text.to_string());
                    }
                }
            }
            serde_json::to_string(raw)
                .ok()
                .filter(|serialized| !serialized.is_empty())
        }
        other => serde_json::to_string(other)
            .ok()
            .filter(|serialized| !serialized.is_empty()),
    }
}

fn raw_input_string(input: &Value) -> Option<String> {
    match input {
        Value::Null => None,
        Value::String(text) => (!text.is_empty()).then(|| text.clone()),
        other => serde_json::to_string(other)
            .ok()
            .filter(|serialized| !serialized.is_empty()),
    }
}

fn path_field(input: &Value, locations: &[String]) -> String {
    string_field(
        input,
        &[
            "path",
            "Path",
            "target_file",
            "TargetFile",
            "file",
            "file_path",
            "absolute_path",
            "AbsolutePath",
        ],
    )
    .or_else(|| locations.first().cloned())
    .unwrap_or_default()
}

fn string_field(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| input.get(*key).and_then(Value::as_str))
        .map(str::to_string)
}

fn trimmed_string_field(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        input
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    })
}

#[cfg(test)]
#[path = "tool_detail_tests.rs"]
mod tests;
