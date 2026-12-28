//! Antigravity ACP `session/update` 通知 → `AgentStreamEvent` 归一状态机（无 IO）。

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_commands::parse_acp_available_commands_update;
use crate::agent::acp_text_accumulator::AcpTextAccumulator;
use crate::agent::antigravity_streaming::pending_question::PendingQuestion;
use crate::agent::antigravity_streaming::usage::AntigravityUsageTracker;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

#[path = "event_mapper_subagent.rs"]
mod subagent;
#[path = "event_mapper_text.rs"]
mod text;
#[path = "event_mapper_tool.rs"]
mod tool;

use text::AntigravityTextKey;
pub(super) use tool::{apply_tool_update_to_state, non_empty, string_field, ToolCallState};

pub const METHOD_SESSION_UPDATE: &str = "session/update";

/// 一轮 Antigravity ACP prompt 的事件归一状态机。
pub struct AntigravityStreamMapper {
    pub(super) turn_id: Option<String>,
    pub(super) turn_open: bool,
    active_prompt_gen: u64,
    steer_segment: u64,
    text_accumulator: AcpTextAccumulator<AntigravityTextKey>,
    main_text_keys: Vec<AntigravityTextKey>,
    tools: HashMap<String, ToolCallState>,
    pub(super) usage: AntigravityUsageTracker,
    seq: u64,
    parent_session_id: Option<String>,
    child_sessions: HashSet<String>,
    child_states: HashMap<String, subagent::ChildStreamState>,
    pending_collab_launches: Vec<subagent::PendingCollabLaunch>,
    collab_launches: HashMap<String, subagent::CollabLaunchState>,
    pending_question: PendingQuestion,
    finished_running_tool: bool,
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
            text_accumulator: AcpTextAccumulator::new(),
            main_text_keys: Vec::new(),
            tools: HashMap::new(),
            usage: AntigravityUsageTracker::default(),
            seq: 0,
            parent_session_id: None,
            child_sessions: HashSet::new(),
            child_states: HashMap::new(),
            pending_collab_launches: Vec::new(),
            collab_launches: HashMap::new(),
            pending_question: PendingQuestion::default(),
            finished_running_tool: false,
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
        self.clear_all_text_buffers();
        self.tools.clear();
        self.usage.reset_turn_carried();
        self.finished_running_tool = false;
        self.seq = 0;
        AgentStreamEvent::TurnStarted {
            turn_id: Some(local_turn_id),
        }
    }

    pub fn active_prompt_gen(&self) -> u64 {
        self.active_prompt_gen
    }

    /// 运行中插入一条用户消息：先刷出前段尾帧，再推进请求代际与分段并清空旧主流缓冲。
    pub fn begin_steer_at(&mut self, now: Instant) -> (u64, Vec<AgentStreamEvent>) {
        let flushed = self.flush_pending_at(now);
        self.clear_main_text_buffers();
        self.active_prompt_gen = self.active_prompt_gen.saturating_add(1);
        self.steer_segment = self.steer_segment.saturating_add(1);
        (self.active_prompt_gen, flushed)
    }

    #[cfg(test)]
    pub fn begin_steer(&mut self) -> u64 {
        self.begin_steer_at(Instant::now()).0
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

    pub(super) fn has_running_tool(&self) -> bool {
        self.tools
            .values()
            .any(|tool| tool.status == Some(ToolCallStatus::Running))
    }

    pub(super) fn take_finished_running_tool(&mut self) -> bool {
        std::mem::take(&mut self.finished_running_tool)
    }

    pub(super) fn has_running_non_shell_async_tool(&self) -> bool {
        self.tools
            .values()
            .any(ToolCallState::is_running_non_shell_async_wait_tool)
    }

    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<AgentStreamEvent> {
        self.on_notification_at(method, params, Instant::now())
    }

    /// 归一单条 ACP 通知（支持单调时钟注入）。未知方法与未知 `sessionUpdate` 宽容忽略。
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
        if let Some(child_id) = self.child_session_id(params) {
            return self.on_child_notification(&child_id, update, now);
        }
        match string_field(update, "sessionUpdate").as_deref() {
            Some("agent_message_chunk") => self.push_message_chunk_at(update, now),
            Some("agent_thought_chunk") => self.push_thought_chunk_at(update, now),
            Some("tool_call") => self.push_tool(update, true, now),
            Some("tool_call_update") => self.push_tool(update, false, now),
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

    #[cfg(test)]
    pub fn on_prompt_result(&mut self, turn_id: &str, result: &Value) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_for_gen(turn_id, self.active_prompt_gen, result)
    }

    pub(super) fn record_retry_attempt_usage(&mut self, result: &Value) {
        self.usage.record_superseded_prompt_result(result);
    }

    #[cfg(test)]
    pub fn on_prompt_result_for_gen(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        result: &Value,
    ) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_for_gen_with_tree_usage_at(
            turn_id,
            prompt_gen,
            result,
            None,
            Instant::now(),
        )
    }

    pub(super) fn on_prompt_result_for_gen_with_tree_usage_inner(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        result: &Value,
        tree_snapshot: Option<SessionTokenUsage>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) {
            return Vec::new();
        }
        if prompt_gen != self.active_prompt_gen {
            self.usage.record_superseded_prompt_result(result);
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        self.turn_open = false;
        let stop_reason = string_field(result, "stopReason");
        if matches!(stop_reason.as_deref(), Some("cancelled" | "canceled")) {
            self.clear_all_text_buffers();
            self.usage.reset_turn_carried();
            events.push(AgentStreamEvent::TurnCanceled {
                turn_id: self.turn_id.clone(),
                reason: "cancelled".to_string(),
            });
            return events;
        }
        let usage = self
            .usage
            .on_prompt_result_with_tree_snapshot(result, tree_snapshot);
        events.push(AgentStreamEvent::TurnCompleted {
            turn_id: self.turn_id.clone(),
            usage,
            stop_reason,
            subtype: None,
        });
        events
    }

    #[cfg(test)]
    pub fn on_prompt_error(&mut self, turn_id: &str, error: String) -> Vec<AgentStreamEvent> {
        self.on_prompt_error_for_gen_at(turn_id, self.active_prompt_gen, error, Instant::now())
    }

    #[cfg(test)]
    pub fn on_prompt_error_for_gen(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        error: String,
    ) -> Vec<AgentStreamEvent> {
        self.on_prompt_error_for_gen_at(turn_id, prompt_gen, error, Instant::now())
    }

    /// `session/prompt` 按请求代际处理错误：先刷尾帧再失败收尾。
    pub fn on_prompt_error_for_gen_at(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        error: String,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        if !self.owns_turn(turn_id) || prompt_gen != self.active_prompt_gen {
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        self.turn_open = false;
        self.usage.reset_turn_carried();
        events.push(AgentStreamEvent::TurnFailed {
            turn_id: self.turn_id.clone(),
            error,
            code: None,
        });
        events
    }

    #[cfg(test)]
    pub fn on_cancel(&mut self) -> Option<AgentStreamEvent> {
        self.on_cancel_at(Instant::now())
            .into_iter()
            .rfind(|event| matches!(event, AgentStreamEvent::TurnCanceled { .. }))
    }

    /// 客户端主动取消当前活跃 turn：先刷出缓冲尾帧并清空，再发 `TurnCanceled`。
    pub fn on_cancel_at(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        if !self.turn_open {
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        self.clear_all_text_buffers();
        self.turn_open = false;
        self.usage.reset_turn_carried();
        events.push(AgentStreamEvent::TurnCanceled {
            turn_id: self.turn_id.clone(),
            reason: "user_canceled".to_string(),
        });
        events
    }

    #[cfg(test)]
    pub fn on_process_exit(&mut self, error: String) -> Option<AgentStreamEvent> {
        self.on_process_exit_at(error, Instant::now())
            .into_iter()
            .rfind(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
    }

    /// 子进程异常退出：先刷出尚未发送的尾帧；若仍有活跃 turn 则失败收尾。
    pub fn on_process_exit_at(&mut self, error: String, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        if self.turn_open {
            self.turn_open = false;
            self.usage.reset_turn_carried();
            events.push(AgentStreamEvent::TurnFailed {
                turn_id: self.turn_id.clone(),
                error,
                code: None,
            });
        }
        events
    }

    fn push_tool(&mut self, update: &Value, opening: bool, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        let incoming_call_id = string_field(update, "toolCallId")
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| "tool".to_string());
        let prev_running = self
            .tools
            .get(&incoming_call_id)
            .is_some_and(|tool| tool.status == Some(ToolCallStatus::Running));
        let (call_id, name, detail, status, error) =
            apply_tool_update_to_state(&mut self.tools, update, opening);
        let tool_name = self
            .tools
            .get(&call_id)
            .and_then(|tool| tool.name.as_deref());
        let is_ask_question = tool_name == Some("ask_question");
        self.pending_question
            .observe_tool_update(&call_id, tool_name, update);
        let (name, detail) = self.apply_parent_collab_tracking(&call_id, name, detail);
        if prev_running
            && status != ToolCallStatus::Running
            && !is_ask_question
            && !matches!(detail, ToolCallDetail::CollabAgent { .. })
        {
            self.finished_running_tool = true;
        }

        events.push(self.timeline(AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            status,
            error,
            subagent_id: None,
        }));
        events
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

pub(super) fn explicit_message_id(update: &Value) -> Option<String> {
    string_field(update, "messageId")
        .or_else(|| string_field(update, "message_id"))
        .filter(|id| !id.trim().is_empty())
}

pub(super) fn chunk_id(
    update: &Value,
    prefix: &str,
    fallback_turn_id: &str,
    steer_segment: u64,
) -> String {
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

#[cfg(test)]
#[path = "event_mapper_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "event_mapper_subagent_tests.rs"]
mod subagent_tests;

#[cfg(test)]
#[path = "event_mapper_commands_tests.rs"]
mod commands_tests;

#[cfg(test)]
#[path = "event_mapper_throttle_tests.rs"]
mod throttle_tests;

#[cfg(test)]
#[path = "event_mapper_boundary_throttle_tests.rs"]
mod boundary_throttle_tests;
