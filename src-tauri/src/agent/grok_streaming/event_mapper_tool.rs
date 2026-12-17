//! Grok ACP 工具调用状态累积与事件归一辅助（控制 `event_mapper.rs` 行数 ≤ 500）。

use std::time::Instant;

use serde_json::Value;

use crate::agent::grok_streaming::tool_detail::{
    location_paths, map_grok_tool_detail, merge_tool_input, tool_name_from_update, tool_output_text,
};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, ToolCallStatus};

use super::parse::{non_empty, string_field, tool_status};
use super::GrokStreamMapper;

/// 同一 toolCallId 跨更新的累积状态。
#[derive(Default)]
pub(super) struct ToolCallState {
    name: Option<String>,
    raw_input: Value,
    locations: Vec<String>,
}

impl GrokStreamMapper {
    pub(super) fn map_tool_call(
        &mut self,
        update: &Value,
        subagent_id: Option<String>,
        now: Instant,
        events: &mut Vec<AgentStreamEvent>,
    ) {
        let Some(call_id) = string_field(update, "toolCallId") else {
            return;
        };
        if subagent_id.is_none() && !self.note_output_while_closed() {
            return;
        }
        events.extend(self.flush_pending_at(now));
        let output = tool_output_text(update);
        let status = tool_status(update.get("status").and_then(Value::as_str));
        let failed = status == ToolCallStatus::Failed;
        let (detail, display_name) = {
            let state = self.tool_calls.entry(call_id.clone()).or_default();
            if state.name.is_none() {
                state.name = non_empty(&tool_name_from_update(update))
                    .or_else(|| string_field(update, "kind"));
            }
            if let Some(input) = update.get("rawInput").filter(|value| !value.is_null()) {
                state.raw_input = merge_tool_input(&state.raw_input, input);
            }
            let incoming_locations = location_paths(update);
            if !incoming_locations.is_empty() {
                state.locations = incoming_locations;
            }
            let tool_name = state.name.clone().unwrap_or_default();
            map_grok_tool_detail(
                &tool_name,
                &state.raw_input,
                (!failed).then_some(output.as_deref()).flatten(),
                &state.locations,
            )
        };
        let error = failed.then_some(output).flatten();
        self.message_index = self.message_index.saturating_add(1);
        events.push(self.timeline(AgentTimelineItem::ToolCall {
            call_id,
            name: display_name,
            detail,
            status,
            error,
            subagent_id,
        }));
    }
}
