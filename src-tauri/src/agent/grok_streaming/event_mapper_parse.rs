//! Grok ACP 通知字段纯解析辅助（无状态、无 IO）。

use serde_json::Value;

use crate::types::agent_session_stream::ToolCallStatus;

/// 从通知 params 解析服务端 prompt id（`_meta.promptId` 优先，其次队列 `runningPromptId`）。
pub(crate) fn turn_id_from_params(params: &Value) -> Option<String> {
    params
        .get("_meta")
        .and_then(|meta| meta.get("promptId"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            params
                .get("runningPromptId")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
        })
        .map(str::to_string)
}

/// ACP chunk 的文本载荷（`content.text` 为主，兼容字符串 / 数组 / 直接 `text`）。
pub(crate) fn content_text(update: &Value) -> Option<String> {
    let content = update.get("content").unwrap_or(&Value::Null);
    if let Some(text) = content.as_str() {
        return non_empty(text);
    }
    if let Some(text) = content.get("text").and_then(Value::as_str) {
        return non_empty(text);
    }
    if let Some(blocks) = content.as_array() {
        let joined: String = blocks
            .iter()
            .filter_map(|block| {
                block.get("text").and_then(Value::as_str).or_else(|| {
                    block
                        .get("content")
                        .and_then(|c| c.get("text"))
                        .and_then(Value::as_str)
                })
            })
            .collect();
        return non_empty(&joined);
    }
    update
        .get("text")
        .and_then(Value::as_str)
        .and_then(non_empty)
}

pub(super) fn tool_status(status: Option<&str>) -> ToolCallStatus {
    match status {
        Some("completed") => ToolCallStatus::Completed,
        Some("failed") | Some("error") => ToolCallStatus::Failed,
        Some("cancelled") | Some("canceled") => ToolCallStatus::Canceled,
        // tool_call（Pending）与 tool_call_update（in_progress）都视为运行中。
        _ => ToolCallStatus::Running,
    }
}

pub(super) fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

pub(super) fn non_empty(text: &str) -> Option<String> {
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}
