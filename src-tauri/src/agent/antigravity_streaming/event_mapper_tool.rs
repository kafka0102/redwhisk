//! Antigravity ACP 工具调用状态累积与字段解析辅助（控制 `event_mapper.rs` 行数 ≤ 500）。

use std::collections::HashMap;

use serde_json::Value;

use crate::agent::antigravity_streaming::tool_detail::{
    location_paths, map_antigravity_tool_detail_with_name, merge_raw_input_and_args,
    merge_tool_output, tool_output_text,
};
use crate::types::agent_session_stream::{ToolCallDetail, ToolCallStatus};

#[derive(Default)]
pub(in crate::agent::antigravity_streaming) struct ToolCallState {
    pub(in crate::agent::antigravity_streaming) name: Option<String>,
    title: Option<String>,
    kind: Option<String>,
    raw_input: Value,
    pub(in crate::agent::antigravity_streaming) raw_output: Option<String>,
    locations: Vec<String>,
    pub(in crate::agent::antigravity_streaming) status: Option<ToolCallStatus>,
}

impl ToolCallState {
    pub(in crate::agent::antigravity_streaming) fn is_running_non_shell_async_wait_tool(
        &self,
    ) -> bool {
        if self.status != Some(ToolCallStatus::Running) {
            return false;
        }
        [self.name.as_deref(), self.title.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .any(|raw| {
                raw.eq_ignore_ascii_case("schedule")
                    || raw.eq_ignore_ascii_case("run schedule")
                    || raw.eq_ignore_ascii_case("run_workflow")
                    || raw.eq_ignore_ascii_case("run run_workflow")
            })
    }
}

pub(in crate::agent::antigravity_streaming) fn apply_tool_update_to_state(
    tools: &mut HashMap<String, ToolCallState>,
    update: &Value,
    opening: bool,
) -> (
    String,
    String,
    ToolCallDetail,
    ToolCallStatus,
    Option<String>,
) {
    let call_id = string_field(update, "toolCallId")
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| "tool".to_string());
    let incoming_name = string_field(update, "name")
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());
    let incoming_title = string_field(update, "title").filter(|title| !title.is_empty());
    let incoming_kind = string_field(update, "kind").filter(|kind| !kind.is_empty());
    let incoming_output = tool_output_text(update);
    let incoming_locations = location_paths(update);

    let (detail, name, status, error) = {
        let state = tools.entry(call_id.clone()).or_default();
        if let Some(name) = incoming_name {
            state.name = Some(name);
        }
        if let Some(title) = incoming_title {
            state.title = Some(title);
        }
        if let Some(kind) = incoming_kind {
            state.kind = Some(kind);
        }
        if update.get("args").is_some() || update.get("rawInput").is_some() {
            state.raw_input = merge_raw_input_and_args(&state.raw_input, update);
        }
        state.raw_output = merge_tool_output(state.raw_output.take(), incoming_output);
        if !incoming_locations.is_empty() {
            state.locations = incoming_locations;
        }
        let status = parse_tool_status(
            update.get("status").and_then(Value::as_str),
            opening,
            state.status.unwrap_or(ToolCallStatus::Running),
        );
        state.status = Some(status);
        let failed = status == ToolCallStatus::Failed;
        let (detail, name) = map_antigravity_tool_detail_with_name(
            state.name.as_deref(),
            state.title.as_deref(),
            state.kind.as_deref(),
            &state.raw_input,
            (!failed).then_some(state.raw_output.as_deref()).flatten(),
            &state.locations,
        );
        let error = failed.then(|| state.raw_output.clone()).flatten();
        (detail, name, status, error)
    };
    (call_id, name, detail, status, error)
}

fn parse_tool_status(raw: Option<&str>, opening: bool, previous: ToolCallStatus) -> ToolCallStatus {
    match raw {
        Some("completed") => ToolCallStatus::Completed,
        Some("failed" | "error") => ToolCallStatus::Failed,
        Some("cancelled" | "canceled") => ToolCallStatus::Canceled,
        Some("in_progress" | "pending") => ToolCallStatus::Running,
        _ if opening => ToolCallStatus::Running,
        _ => previous,
    }
}

pub(in crate::agent::antigravity_streaming) fn string_field(
    value: &Value,
    key: &str,
) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

pub(in crate::agent::antigravity_streaming) fn non_empty(text: &str) -> Option<String> {
    (!text.is_empty()).then(|| text.to_string())
}
