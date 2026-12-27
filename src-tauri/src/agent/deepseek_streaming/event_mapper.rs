//! DeepSeek ACP `session/update` → `AgentStreamEvent`。
//!
//! `agent_message_chunk` / `agent_thought_chunk` 是已提交块。同一 messageId
//! 的正文本拼成一条助手消息；思考单独成推理块。接入 `AcpTextAccumulator` 做前置 80ms
//! 累积并在边界/停机前刷出尾帧。

use std::collections::HashMap;
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_commands::parse_acp_available_commands_update;
use crate::agent::acp_text_accumulator::{AcpTextAccumulator, AcpTextDelta};
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

const METHOD_SESSION_UPDATE: &str = "session/update";

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum DeepSeekTextKey {
    Message(String),
    Thought(String),
}

/// 一轮 prompt 的已提交块归一状态。
pub struct DeepSeekStreamMapper {
    turn_id: Option<String>,
    turn_open: bool,
    text_accumulator: AcpTextAccumulator<DeepSeekTextKey>,
    tools: HashMap<String, DeepSeekToolCard>,
    seq: u64,
    started_at: Option<Instant>,
    available_slash_commands: Vec<AgentSlashCommand>,
    has_commands_update: bool,
}

/// 同一 toolCallId 的通用工具卡。参数与结果只保留可读文本。
struct DeepSeekToolCard {
    name: String,
    raw_input: Option<String>,
    raw_output: Option<String>,
    status: ToolCallStatus,
}

impl Default for DeepSeekStreamMapper {
    fn default() -> Self {
        Self::new()
    }
}

impl DeepSeekStreamMapper {
    pub fn new() -> Self {
        Self {
            turn_id: None,
            turn_open: false,
            text_accumulator: AcpTextAccumulator::new(),
            tools: HashMap::new(),
            seq: 0,
            started_at: None,
            available_slash_commands: Vec::new(),
            has_commands_update: false,
        }
    }

    pub fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        self.available_slash_commands.clone()
    }

    pub(super) fn has_commands_update(&self) -> bool {
        self.has_commands_update
    }

    pub(super) fn set_available_slash_commands(&mut self, commands: Vec<AgentSlashCommand>) {
        self.available_slash_commands = commands;
        self.has_commands_update = true;
    }

    /// 接受 prompt：先刷出前序残余尾帧，再清空缓冲并给出轮次开始事件。
    pub fn begin_turn_at(&mut self, local_turn_id: String, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        self.turn_id = Some(local_turn_id.clone());
        self.turn_open = true;
        self.text_accumulator.clear();
        self.tools.clear();
        self.seq = 0;
        self.started_at = Some(Instant::now());
        events.push(AgentStreamEvent::TurnStarted {
            turn_id: Some(local_turn_id),
        });
        events
    }

    #[cfg(test)]
    pub fn begin_turn(&mut self, local_turn_id: String) -> AgentStreamEvent {
        self.begin_turn_at(local_turn_id, Instant::now())
            .into_iter()
            .rfind(|event| matches!(event, AgentStreamEvent::TurnStarted { .. }))
            .expect("begin_turn_at always emits TurnStarted")
    }

    pub fn is_turn_active(&self) -> bool {
        self.turn_open && self.turn_id.is_some()
    }

    pub fn current_turn_id(&self) -> Option<String> {
        self.turn_id.clone().filter(|_| self.turn_open)
    }

    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<AgentStreamEvent> {
        self.on_notification_at(method, params, Instant::now())
    }

    pub fn on_notification_at(
        &mut self,
        method: &str,
        params: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        if method != METHOD_SESSION_UPDATE {
            return Vec::new();
        }
        let update = params.get("update").unwrap_or(&Value::Null);
        match string_field(update, "sessionUpdate").as_deref() {
            Some("agent_message_chunk") => self.push_message(update, now),
            Some("agent_thought_chunk") => self.push_thought(update, now),
            Some("tool_call") => self.push_tool(update, true, now),
            Some("tool_call_update") => self.push_tool(update, false, now),
            Some("available_commands_update") => {
                if let Some(commands) = parse_acp_available_commands_update(params) {
                    self.set_available_slash_commands(commands.clone());
                    vec![AgentStreamEvent::AvailableCommandsUpdated { commands }]
                } else {
                    Vec::new()
                }
            }
            _ => Vec::new(),
        }
    }

    pub fn flush_pending_at(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        let items = self.text_accumulator.flush_all(now);
        self.into_timeline_events(items)
    }

    pub fn flush_due_at(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let (items, next_due) = self.text_accumulator.flush_due(now);
        (self.into_timeline_events(items), next_due)
    }

    pub fn next_flush_deadline(&self) -> Option<Instant> {
        self.text_accumulator.next_deadline()
    }

    #[cfg(test)]
    pub fn on_prompt_result(&mut self, turn_id: &str, result: &Value) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_at(turn_id, result, Instant::now())
    }

    /// prompt 正常返回：先刷尾帧，再结束发起该 prompt 的那一轮。
    pub fn on_prompt_result_at(
        &mut self,
        turn_id: &str,
        result: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) {
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        self.turn_open = false;
        let stop_reason = result
            .get("stopReason")
            .and_then(Value::as_str)
            .map(str::to_string);
        if stop_reason.as_deref() == Some("cancelled") {
            self.text_accumulator.clear();
            events.push(AgentStreamEvent::TurnCanceled {
                turn_id: self.turn_id.clone(),
                reason: "cancelled".into(),
            });
            return events;
        }
        events.push(AgentStreamEvent::TurnCompleted {
            turn_id: self.turn_id.clone(),
            usage: None,
            stop_reason,
            subtype: None,
        });
        events
    }

    #[cfg(test)]
    pub fn on_prompt_error(&mut self, turn_id: &str, error: String) -> Vec<AgentStreamEvent> {
        self.on_prompt_error_at(turn_id, error, Instant::now())
    }

    pub fn on_prompt_error_at(
        &mut self,
        turn_id: &str,
        error: String,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) {
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        self.turn_open = false;
        events.push(AgentStreamEvent::TurnFailed {
            turn_id: self.turn_id.clone(),
            error,
            code: None,
        });
        events
    }

    fn push_message(&mut self, update: &Value, now: Instant) -> Vec<AgentStreamEvent> {
        let Some(text) = content_text(update) else {
            return Vec::new();
        };
        let id = chunk_id(update, "deepseek-msg");
        let outcome = self
            .text_accumulator
            .push(DeepSeekTextKey::Message(id), &text, now);
        self.into_timeline_events(outcome.emit)
    }

    fn push_thought(&mut self, update: &Value, now: Instant) -> Vec<AgentStreamEvent> {
        let Some(text) = content_text(update) else {
            return Vec::new();
        };
        let id = chunk_id(update, "deepseek-thought");
        let outcome = self
            .text_accumulator
            .push(DeepSeekTextKey::Thought(id), &text, now);
        self.into_timeline_events(outcome.emit)
    }

    fn push_tool(&mut self, update: &Value, opening: bool, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        let call_id = string_field(update, "toolCallId")
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| "tool".to_string());
        let mut card = self.tools.remove(&call_id).unwrap_or(DeepSeekToolCard {
            name: "tool".into(),
            raw_input: None,
            raw_output: None,
            status: ToolCallStatus::Running,
        });
        if let Some(title) = string_field(update, "title").filter(|title| !title.is_empty()) {
            card.name = title;
        }
        if let Some(raw_input) = raw_input_text(update) {
            card.raw_input = Some(raw_input);
        }
        if let Some(raw_output) = content_result_text(update) {
            card.raw_output = Some(raw_output);
        }
        card.status = tool_status(update, opening, card.status);
        events.push(self.timeline(AgentTimelineItem::ToolCall {
            call_id: call_id.clone(),
            name: card.name.clone(),
            detail: ToolCallDetail::Unknown {
                raw_input: card.raw_input.clone(),
                raw_output: card.raw_output.clone(),
            },
            status: card.status,
            error: None,
            subagent_id: None,
        }));
        self.tools.insert(call_id, card);
        events
    }

    fn into_timeline_events(
        &mut self,
        items: Vec<(DeepSeekTextKey, AcpTextDelta)>,
    ) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(items.len());
        for (key, chunk) in items {
            let (kind, message_id, duration_ms) = match key {
                DeepSeekTextKey::Message(id) => {
                    (AgentTimelineDeltaKind::AssistantMessage, Some(id), None)
                }
                DeepSeekTextKey::Thought(_) => (
                    AgentTimelineDeltaKind::Reasoning,
                    None,
                    self.committed_thought_duration_ms(),
                ),
            };
            if chunk.base_utf16_len == 0 {
                let item = match kind {
                    AgentTimelineDeltaKind::AssistantMessage => {
                        AgentTimelineItem::AssistantMessage {
                            text: chunk.delta.into(),
                            message_id,
                            subagent_id: None,
                        }
                    }
                    AgentTimelineDeltaKind::Reasoning => AgentTimelineItem::Reasoning {
                        text: chunk.delta.into(),
                        // 已提交块不是进行中的推理。duration 表示这块已经结束，避免前端停在「正在思考」。
                        duration_ms,
                        subagent_id: None,
                    },
                };
                events.push(self.timeline(item));
            } else {
                events.push(AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind,
                    message_id,
                    subagent_id: None,
                    delta: chunk.delta,
                    base_utf16_len: chunk.base_utf16_len,
                    duration_ms,
                }));
            }
        }
        events
    }

    fn owns_turn(&self, turn_id: &str) -> bool {
        self.turn_open && self.turn_id.as_deref() == Some(turn_id)
    }

    fn committed_thought_duration_ms(&self) -> Option<u64> {
        let started_at = self.started_at?;
        Some(
            u64::try_from(started_at.elapsed().as_millis())
                .unwrap_or(u64::MAX)
                .max(1),
        )
    }

    fn timeline(&mut self, item: AgentTimelineItem) -> AgentStreamEvent {
        let event = AgentStreamEvent::Timeline {
            item,
            turn_id: self.turn_id.clone(),
            seq: self.seq,
            timestamp: 0,
        };
        self.seq += 1;
        event
    }
}

fn chunk_id(update: &Value, fallback_prefix: &str) -> String {
    string_field(update, "messageId")
        .or_else(|| string_field(update, "message_id"))
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| fallback_prefix.to_string())
}

fn content_text(update: &Value) -> Option<String> {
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
                block
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| block.get("content")?.get("text")?.as_str())
            })
            .collect();
        return non_empty(&joined);
    }
    update
        .get("text")
        .and_then(Value::as_str)
        .and_then(non_empty)
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn non_empty(text: &str) -> Option<String> {
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn raw_input_text(update: &Value) -> Option<String> {
    let raw = update.get("rawInput")?;
    match raw {
        Value::Null => None,
        Value::String(text) => non_empty(text),
        other => serde_json::to_string(other)
            .ok()
            .as_deref()
            .and_then(non_empty),
    }
}

fn tool_status(update: &Value, opening: bool, previous: ToolCallStatus) -> ToolCallStatus {
    match update.get("status").and_then(Value::as_str) {
        Some("completed") => ToolCallStatus::Completed,
        Some("failed") => ToolCallStatus::Failed,
        Some("in_progress") | Some("pending") => ToolCallStatus::Running,
        _ if opening => ToolCallStatus::Running,
        _ => previous,
    }
}

fn content_result_text(update: &Value) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(content) = update.get("content") {
        collect_result_text(content, &mut parts);
    }
    non_empty(&parts.join(""))
}

fn collect_result_text(value: &Value, parts: &mut Vec<String>) {
    match value {
        Value::Array(items) => {
            for item in items {
                collect_result_text(item, parts);
            }
        }
        Value::String(text) => parts.push(text.clone()),
        Value::Object(fields) => match fields.get("type").and_then(Value::as_str) {
            Some("diff") | Some("terminal") => {}
            Some("text") => {
                if let Some(text) = fields.get("text").and_then(Value::as_str) {
                    parts.push(text.to_string());
                }
            }
            _ => {
                if let Some(text) = fields.get("text").and_then(Value::as_str) {
                    parts.push(text.to_string());
                } else if let Some(inner) = fields.get("content") {
                    collect_result_text(inner, parts);
                }
            }
        },
        _ => {}
    }
}

#[cfg(test)]
#[path = "event_mapper_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "event_mapper_throttle_tests.rs"]
mod throttle_tests;
