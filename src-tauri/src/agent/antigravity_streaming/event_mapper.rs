//! Antigravity ACP `session/update` 通知 → `AgentStreamEvent` 归一状态机（无 IO）。

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::agent::acp_commands::parse_acp_available_commands_update;
use crate::agent::antigravity_streaming::pending_question::PendingQuestion;
use crate::agent::antigravity_streaming::tool_detail::{
    location_paths, map_antigravity_tool_detail_with_name, merge_raw_input_and_args,
    merge_tool_output, tool_output_text,
};
use crate::agent::antigravity_streaming::usage::AntigravityUsageTracker;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

#[path = "event_mapper_subagent.rs"]
mod subagent;

pub const METHOD_SESSION_UPDATE: &str = "session/update";

#[derive(Default)]
pub(super) struct ToolCallState {
    name: Option<String>,
    title: Option<String>,
    kind: Option<String>,
    raw_input: Value,
    pub(super) raw_output: Option<String>,
    locations: Vec<String>,
    pub(super) status: Option<ToolCallStatus>,
}

/// 一轮 Antigravity ACP prompt 的事件归一状态机。
pub struct AntigravityStreamMapper {
    pub(super) turn_id: Option<String>,
    pub(super) turn_open: bool,
    active_prompt_gen: u64,
    steer_segment: u64,
    messages: HashMap<String, String>,
    thoughts: HashMap<String, String>,
    tools: HashMap<String, ToolCallState>,
    pub(super) usage: AntigravityUsageTracker,
    seq: u64,
    parent_session_id: Option<String>,
    child_sessions: HashSet<String>,
    child_states: HashMap<String, subagent::ChildStreamState>,
    pending_collab_launches: Vec<subagent::PendingCollabLaunch>,
    collab_launches: HashMap<String, subagent::CollabLaunchState>,
    pending_question: PendingQuestion,
    available_slash_commands: Vec<AgentSlashCommand>,
    has_commands_update: bool,
}

impl Default for AntigravityStreamMapper {
    fn default() -> Self {
        Self::new()
    }
}

impl AntigravityStreamMapper {
    pub fn new() -> Self {
        Self {
            turn_id: None,
            turn_open: false,
            active_prompt_gen: 0,
            steer_segment: 0,
            messages: HashMap::new(),
            thoughts: HashMap::new(),
            tools: HashMap::new(),
            usage: AntigravityUsageTracker::default(),
            seq: 0,
            parent_session_id: None,
            child_sessions: HashSet::new(),
            child_states: HashMap::new(),
            pending_collab_launches: Vec::new(),
            collab_launches: HashMap::new(),
            pending_question: PendingQuestion::default(),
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

    /// 开始新一轮 turn，重置本轮正文、思考、工具缓冲与分段累积并返回 `TurnStarted`。
    pub fn begin_turn(&mut self, local_turn_id: String) -> AgentStreamEvent {
        self.turn_id = Some(local_turn_id.clone());
        self.turn_open = true;
        self.active_prompt_gen = self.active_prompt_gen.saturating_add(1);
        self.steer_segment = 0;
        self.messages.clear();
        self.thoughts.clear();
        self.tools.clear();
        self.usage.reset_turn_carried();
        self.seq = 0;
        AgentStreamEvent::TurnStarted {
            turn_id: Some(local_turn_id),
        }
    }

    pub fn active_prompt_gen(&self) -> u64 {
        self.active_prompt_gen
    }

    /// 运行中插入一条用户消息：推进请求代际与正文/思考分段，清空旧分段缓冲但保留当前 Turn 与工具/子会话。
    pub fn begin_steer(&mut self) -> u64 {
        self.active_prompt_gen = self.active_prompt_gen.saturating_add(1);
        self.steer_segment = self.steer_segment.saturating_add(1);
        self.messages.clear();
        self.thoughts.clear();
        self.active_prompt_gen
    }

    pub fn is_turn_active(&self) -> bool {
        self.turn_open && self.turn_id.is_some()
    }

    pub fn current_turn_id(&self) -> Option<String> {
        self.turn_id.clone().filter(|_| self.turn_open)
    }

    /// 主会话 `ask_question` 是否仍在等用户回答。
    pub fn has_pending_question(&self) -> bool {
        self.pending_question.is_pending()
    }

    /// 归一单条 ACP 通知。未知方法与未知 `sessionUpdate` 宽容忽略，不发错误事件。
    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<AgentStreamEvent> {
        if method != METHOD_SESSION_UPDATE {
            return Vec::new();
        }
        let update = params.get("update").unwrap_or(&Value::Null);
        if let Some(child_id) = self.child_session_id(params) {
            return self.on_child_notification(&child_id, update);
        }
        match string_field(update, "sessionUpdate").as_deref() {
            Some("agent_message_chunk") => self.push_message_chunk(update),
            Some("agent_thought_chunk") => self.push_thought_chunk(update),
            Some("tool_call") => self.push_tool(update, true),
            Some("tool_call_update") => self.push_tool(update, false),
            Some("usage_update") => self
                .usage
                .on_usage_update(update)
                .map(|usage| vec![AgentStreamEvent::UsageUpdated { usage }])
                .unwrap_or_default(),
            Some("session_info_update") => string_field(update, "title")
                .map(|title| title.trim().to_string())
                .filter(|title| !title.is_empty())
                .map(|title| vec![AgentStreamEvent::SessionTitleUpdated { title }])
                .unwrap_or_default(),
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

    /// `session/prompt` 正常返回：仅收尾对应 `turn_id` 的活跃轮次。
    pub fn on_prompt_result(&mut self, turn_id: &str, result: &Value) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_for_gen(turn_id, self.active_prompt_gen, result)
    }

    /// 被交接的 `session/prompt` 或重试前的尝试仅累加步级用量，不收尾当前 Turn。
    pub(super) fn record_retry_attempt_usage(&mut self, result: &Value) {
        self.usage.record_superseded_prompt_result(result);
    }

    /// `session/prompt` 按请求代际收尾：被交接旧请求只记录用量且保持 `turn_open`；仅最新代际收口。
    pub fn on_prompt_result_for_gen(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        result: &Value,
    ) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_for_gen_with_tree_usage(turn_id, prompt_gen, result, None)
    }

    /// `session/prompt` 按请求代际收尾，并结合可选整棵会话树快照决定本次 `TurnCompleted` 用量。
    pub fn on_prompt_result_for_gen_with_tree_usage(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        result: &Value,
        tree_snapshot: Option<SessionTokenUsage>,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) {
            return Vec::new();
        }
        if prompt_gen != self.active_prompt_gen {
            self.usage.record_superseded_prompt_result(result);
            return Vec::new();
        }
        self.turn_open = false;
        let stop_reason = string_field(result, "stopReason");
        if matches!(stop_reason.as_deref(), Some("cancelled" | "canceled")) {
            self.usage.reset_turn_carried();
            return vec![AgentStreamEvent::TurnCanceled {
                turn_id: self.turn_id.clone(),
                reason: "cancelled".to_string(),
            }];
        }
        let usage = self
            .usage
            .on_prompt_result_with_tree_snapshot(result, tree_snapshot);
        vec![AgentStreamEvent::TurnCompleted {
            turn_id: self.turn_id.clone(),
            usage,
            stop_reason,
            subtype: None,
        }]
    }

    /// `session/prompt` 返回错误：仅失败收尾对应 `turn_id` 的活跃轮次。
    pub fn on_prompt_error(&mut self, turn_id: &str, error: String) -> Vec<AgentStreamEvent> {
        self.on_prompt_error_for_gen(turn_id, self.active_prompt_gen, error)
    }

    /// `session/prompt` 按请求代际处理错误：被交接旧请求忽略；最新代际失败收尾并清理累积。
    pub fn on_prompt_error_for_gen(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        error: String,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) || prompt_gen != self.active_prompt_gen {
            return Vec::new();
        }
        self.turn_open = false;
        self.usage.reset_turn_carried();
        vec![AgentStreamEvent::TurnFailed {
            turn_id: self.turn_id.clone(),
            error,
            code: None,
        }]
    }

    /// 客户端主动取消当前活跃 turn。
    pub fn on_cancel(&mut self) -> Option<AgentStreamEvent> {
        if !self.turn_open {
            return None;
        }
        self.turn_open = false;
        self.usage.reset_turn_carried();
        Some(AgentStreamEvent::TurnCanceled {
            turn_id: self.turn_id.clone(),
            reason: "user_canceled".to_string(),
        })
    }

    /// 子进程异常退出：若仍有活跃 turn 则失败收尾，否则幂等返回 `None`。
    pub fn on_process_exit(&mut self, error: String) -> Option<AgentStreamEvent> {
        if !self.turn_open {
            return None;
        }
        self.turn_open = false;
        self.usage.reset_turn_carried();
        Some(AgentStreamEvent::TurnFailed {
            turn_id: self.turn_id.clone(),
            error,
            code: None,
        })
    }

    fn push_message_chunk(&mut self, update: &Value) -> Vec<AgentStreamEvent> {
        let Some(delta) = content_text(update) else {
            return Vec::new();
        };
        let message_id = chunk_id(
            update,
            "antigravity-msg",
            self.turn_id.as_deref().unwrap_or("turn"),
            self.steer_segment,
        );
        let merged = {
            let entry = self.messages.entry(message_id.clone()).or_default();
            entry.push_str(&delta);
            entry.clone()
        };
        vec![self.timeline(AgentTimelineItem::AssistantMessage {
            text: merged.into(),
            message_id: Some(message_id),
            subagent_id: None,
        })]
    }

    fn push_thought_chunk(&mut self, update: &Value) -> Vec<AgentStreamEvent> {
        let Some(delta) = content_text(update) else {
            return Vec::new();
        };
        let thought_id = chunk_id(
            update,
            "antigravity-thought",
            self.turn_id.as_deref().unwrap_or("turn"),
            self.steer_segment,
        );
        let merged = {
            let entry = self.thoughts.entry(thought_id).or_default();
            entry.push_str(&delta);
            entry.clone()
        };
        vec![self.timeline(AgentTimelineItem::Reasoning {
            text: merged.into(),
            duration_ms: None,
            subagent_id: None,
        })]
    }

    fn push_tool(&mut self, update: &Value, opening: bool) -> Vec<AgentStreamEvent> {
        let (call_id, name, detail, status, error) =
            apply_tool_update_to_state(&mut self.tools, update, opening);
        let tool_name = self
            .tools
            .get(&call_id)
            .and_then(|tool| tool.name.as_deref());
        self.pending_question
            .observe_tool_update(&call_id, tool_name, update);
        let (name, detail) = self.apply_parent_collab_tracking(&call_id, name, detail);

        vec![self.timeline(AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            status,
            error,
            subagent_id: None,
        })]
    }

    fn owns_turn(&self, turn_id: &str) -> bool {
        self.turn_open && self.turn_id.as_deref() == Some(turn_id)
    }

    pub(super) fn timeline(&mut self, item: AgentTimelineItem) -> AgentStreamEvent {
        let event = AgentStreamEvent::Timeline {
            item,
            turn_id: self.turn_id.clone(),
            seq: self.seq,
            timestamp: 0,
        };
        self.seq = self.seq.saturating_add(1);
        event
    }
}

pub(super) fn apply_tool_update_to_state(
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

pub(super) fn explicit_message_id(update: &Value) -> Option<String> {
    string_field(update, "messageId")
        .or_else(|| string_field(update, "message_id"))
        .filter(|id| !id.trim().is_empty())
}

fn chunk_id(update: &Value, prefix: &str, fallback_turn_id: &str, steer_segment: u64) -> String {
    let base =
        explicit_message_id(update).unwrap_or_else(|| format!("{prefix}-{fallback_turn_id}"));
    if steer_segment > 0 {
        format!("{base}-s{steer_segment}")
    } else {
        base
    }
}

pub(super) fn content_text(update: &Value) -> Option<String> {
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

pub(super) fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn non_empty(text: &str) -> Option<String> {
    (!text.is_empty()).then(|| text.to_string())
}

#[cfg(test)]
#[path = "event_mapper_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "event_mapper_subagent_tests.rs"]
mod subagent_tests;

#[cfg(test)]
#[path = "event_mapper_commands_tests.rs"]
mod commands_tests;
