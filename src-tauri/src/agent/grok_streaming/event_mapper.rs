//! Grok ACP 通知 → `AgentStreamEvent` 归一（无 IO，可单测）。
//!
//! `GrokStreamMapper` 持有一轮 turn 的增量累积缓冲（ACP chunk 是差分），
//! 通过 `AcpTextAccumulator` 做前置 80ms 合并与原地 `String::push_str` 追加，
//! 仅在首帧、80ms 窗口到期或边界前刷出 `SnapshotText(Arc::from(...))`：
//! - `agent_message_chunk` → 累积后按稳定 `message_id` upsert 的 `AssistantMessage`；
//! - `agent_thought_chunk` → 累积后的 `Reasoning`（无 id，前端合并到上一条推理）；
//! - `tool_call` / `tool_call_update` → `ToolCall`（Pending → running → completed/failed）；
//! - 无对应位的事件（`available_commands_update` 重复推送、MCP / setup 进度、
//!   `tool_call_delta_chunk`、`pending_interaction` 等）既不新增事件类型，也不误发为 turn 事件。

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_commands::parse_acp_available_commands_update;
use crate::agent::acp_text_accumulator::AcpTextAccumulator;
use crate::agent::grok_streaming::usage::GrokUsageLedger;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

#[path = "event_mapper_parse.rs"]
mod parse;
#[path = "event_mapper_subagent.rs"]
mod subagent;
#[path = "event_mapper_text.rs"]
mod text;
#[path = "event_mapper_tool.rs"]
mod tool;

use parse::string_field;
pub(crate) use parse::{content_text, turn_id_from_params};
use text::GrokTextKey;
use tool::ToolCallState;

pub const METHOD_SESSION_UPDATE: &str = "session/update";
pub const METHOD_SESSION_NOTIFICATION: &str = "_x.ai/session_notification";
const METHOD_SESSION_INTERJECTION: &str = "_x.ai/session/interjection";

/// 一轮 turn 的事件归一状态机。
pub(crate) struct GrokStreamMapper {
    pub(super) turn_id: Option<String>,
    turn_started: bool,
    turn_finalized: bool,
    /// `session/prompt` 已经收尾后，Grok 仍可能换 `promptId` 继续吐正文。
    /// 冻结 id，避免同一段正文被拆成第二条消息。
    turn_id_frozen: bool,
    /// 收尾之后又收到产出。随后的 `turn_completed` / `response_completed`
    /// 必须再补一次 `TurnCompleted`，否则运行态不再收回，前端停在「正在思考」。
    /// 用户取消后保持 false：迟到产出不得把已取消的 turn 重新打开。
    follow_up_open: bool,
    /// 用户已点终止。与 prompt 正常返回不同，之后的工具 / 正文 / 推理都丢弃。
    user_canceled: bool,
    text_accumulator: AcpTextAccumulator<GrokTextKey>,
    pub(super) steer_segment: u64,
    message_index: usize,
    /// 每个 toolCallId 跨更新累积的状态（工具名 + 最近一次完整入参 / locations）。
    tool_calls: HashMap<String, ToolCallState>,
    pub(super) child_session_ids: HashSet<String>,
    usage_ledger: GrokUsageLedger,
    available_slash_commands: Vec<AgentSlashCommand>,
    has_commands_update: bool,
}

impl Default for GrokStreamMapper {
    fn default() -> Self {
        Self::new()
    }
}

impl GrokStreamMapper {
    /// 创建一个空闲（无进行中 turn）的归一器。
    pub fn new() -> Self {
        Self {
            turn_id: None,
            turn_started: false,
            turn_finalized: true,
            turn_id_frozen: false,
            follow_up_open: false,
            user_canceled: false,
            text_accumulator: AcpTextAccumulator::new(),
            steer_segment: 0,
            message_index: 0,
            tool_calls: HashMap::new(),
            child_session_ids: subagent::new_child_ids(),
            usage_ledger: GrokUsageLedger::default(),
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

    /// 开始新一轮（`session/prompt` 已发出）；`local_turn_id` 在服务端 `promptId`
    /// 到达前作为兜底 turn id。
    pub fn begin_turn(&mut self, local_turn_id: String) {
        self.turn_id = Some(local_turn_id);
        self.turn_started = false;
        self.turn_finalized = false;
        self.turn_id_frozen = false;
        self.follow_up_open = false;
        self.user_canceled = false;
        self.text_accumulator.clear();
        self.steer_segment = 0;
        self.message_index = 0;
        self.tool_calls.clear();
    }

    /// 运行中插入成功：先刷出前段残留尾帧，再推进分段序号并清空前段流式缓冲。
    pub fn on_steer_at(&mut self, now: Instant) -> (Option<String>, Vec<AgentStreamEvent>) {
        let flushed = self.flush_pending_at(now);
        self.clear_main_text_buffers();
        self.steer_segment = self.steer_segment.saturating_add(1);
        (self.turn_id.clone(), flushed)
    }

    #[cfg(test)]
    pub fn on_steer(&mut self) -> Option<String> {
        self.on_steer_at(Instant::now()).0
    }

    /// 是否有一轮正在运行（用于判断取消是否可中断）。
    pub fn is_turn_active(&self) -> bool {
        !self.turn_finalized && self.turn_id.is_some()
    }

    /// 用户是否已主动取消当前或刚结束的 Turn。
    pub fn is_user_canceled(&self) -> bool {
        self.user_canceled
    }

    #[cfg(test)]
    pub(crate) fn steer_segment(&self) -> u64 {
        self.steer_segment
    }

    #[cfg(test)]
    pub fn on_notification(&mut self, method: &str, params: &Value) -> Vec<AgentStreamEvent> {
        self.on_notification_at(method, params, Instant::now())
    }

    /// 归一一条服务端通知（注入单调时钟用于 80ms 节流与边界刷出）。
    pub fn on_notification_at(
        &mut self,
        method: &str,
        params: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        // 客户端已在 `_x.ai/interject` 成功后立即发出原始 `UserMessage`，
        // 忽略服务端回传的 `_x.ai/session/interjection` 避免重复或带附件后缀覆盖展示文本。
        if method == METHOD_SESSION_INTERJECTION {
            return Vec::new();
        }
        self.note_subagent_spawned(params);
        let child_session_id = self.child_session_id(params);
        if child_session_id.is_some() {
            return self.map_child_notification(method, params, child_session_id, now);
        }
        if method == METHOD_SESSION_UPDATE {
            let update = params.get("update").unwrap_or(&Value::Null);
            if string_field(update, "sessionUpdate").as_deref() == Some("available_commands_update")
            {
                if let Some(commands) = parse_acp_available_commands_update(params) {
                    self.set_available_slash_commands(commands.clone());
                    return vec![AgentStreamEvent::AvailableCommandsUpdated { commands }];
                }
                return Vec::new();
            }
        }
        let mut events = Vec::new();
        if let Some(event) = self.ensure_turn_started(params) {
            events.push(event);
        }
        match method {
            METHOD_SESSION_UPDATE => self.map_session_update(params, &mut events, None, now),
            METHOD_SESSION_NOTIFICATION | "_x.ai/session/update" => {
                self.map_session_notification(params, &mut events, now)
            }
            _ => {}
        }
        if let Some(event) = self.subagent_lifecycle_event(params) {
            if matches!(
                event,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::SubagentRoster {
                        status: SubagentRosterStatus::Ended,
                        ..
                    },
                    ..
                }
            ) {
                events.extend(self.flush_pending_at(now));
            }
            events.push(event);
        }
        events
    }

    #[cfg(test)]
    pub fn on_prompt_result(&mut self, result: &Value) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_at(result, Instant::now())
    }

    pub fn on_prompt_result_at(&mut self, result: &Value, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = Vec::new();
        if let Some(event) = self.ensure_turn_started(&Value::Null) {
            events.push(event);
        }
        if self.turn_finalized {
            return events;
        }
        events.extend(self.flush_pending_at(now));
        let usage = self.usage_ledger.absorb_prompt_result(result);
        let stop_reason = result
            .get("stopReason")
            .and_then(Value::as_str)
            .map(str::to_string);
        events.push(AgentStreamEvent::TurnCompleted {
            turn_id: self.turn_id.clone(),
            usage,
            stop_reason,
            subtype: None,
        });
        self.close_turn();
        events
    }

    #[cfg(test)]
    pub fn on_prompt_error(&mut self, error: String) -> Vec<AgentStreamEvent> {
        self.on_prompt_error_at(error, Instant::now())
    }

    /// `session/prompt` 返回错误：先刷尾帧再失败收尾。
    pub fn on_prompt_error_at(&mut self, error: String, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = Vec::new();
        if let Some(event) = self.ensure_turn_started(&Value::Null) {
            events.push(event);
        }
        // 幂等：取消 / 进程退出 / 已收尾后再到达的错误不重复收尾。
        if self.turn_finalized {
            return events;
        }
        events.extend(self.flush_pending_at(now));
        events.push(AgentStreamEvent::TurnFailed {
            turn_id: self.turn_id.clone(),
            error,
            code: None,
        });
        self.close_turn();
        events
    }

    #[cfg(test)]
    pub fn on_cancel(&mut self) -> AgentStreamEvent {
        self.on_cancel_at(Instant::now())
            .into_iter()
            .rfind(|event| matches!(event, AgentStreamEvent::TurnCanceled { .. }))
            .expect("on_cancel_at always emits TurnCanceled")
    }

    /// 用户取消：先刷尾帧，再清空缓冲并收尾为 `TurnCanceled`，杜绝后续定时器补发。
    pub fn on_cancel_at(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = if self.user_canceled {
            Vec::new()
        } else {
            self.flush_pending_at(now)
        };
        self.user_canceled = true;
        self.text_accumulator.clear();
        self.close_turn();
        events.push(AgentStreamEvent::TurnCanceled {
            turn_id: self.turn_id.clone(),
            reason: "user_canceled".into(),
        });
        events
    }

    #[cfg(test)]
    pub fn on_process_exit(&mut self, error: String) -> Option<AgentStreamEvent> {
        self.on_process_exit_at(error, Instant::now())
            .into_iter()
            .rfind(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
    }

    /// 子进程异常退出：先刷出缓冲尾帧；若 turn 未收尾则失败收口。
    pub fn on_process_exit_at(&mut self, error: String, now: Instant) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        if !self.turn_finalized {
            self.close_turn();
            events.push(AgentStreamEvent::TurnFailed {
                turn_id: self.turn_id.clone(),
                error,
                code: None,
            });
        }
        events
    }

    fn ensure_turn_started(&mut self, params: &Value) -> Option<AgentStreamEvent> {
        self.adopt_turn_id(params);
        if self.turn_finalized || self.turn_started {
            return None;
        }
        self.turn_id.as_ref()?;
        self.turn_started = true;
        Some(AgentStreamEvent::TurnStarted {
            turn_id: self.turn_id.clone(),
        })
    }

    fn adopt_turn_id(&mut self, params: &Value) {
        if self.turn_id_frozen {
            return;
        }
        if let Some(prompt_id) = turn_id_from_params(params) {
            self.turn_id = Some(prompt_id);
        }
    }

    fn close_turn(&mut self) {
        self.turn_finalized = true;
        self.turn_id_frozen = true;
        self.follow_up_open = false;
    }

    fn note_output_while_closed(&mut self) -> bool {
        if self.user_canceled {
            return false;
        }
        if !self.turn_finalized {
            return true;
        }
        self.turn_finalized = false;
        self.follow_up_open = true;
        true
    }

    pub(super) fn map_session_update(
        &mut self,
        params: &Value,
        events: &mut Vec<AgentStreamEvent>,
        subagent_id: Option<String>,
        now: Instant,
    ) {
        let update = params.get("update").unwrap_or(&Value::Null);
        match string_field(update, "sessionUpdate").as_deref() {
            Some("agent_message_chunk") => {
                if let Some(delta) = content_text(update) {
                    if subagent_id.is_none() && !self.note_output_while_closed() {
                        return;
                    }
                    self.push_assistant_delta(subagent_id.as_deref(), &delta, now, events);
                }
            }
            Some("agent_thought_chunk") => {
                if let Some(delta) = content_text(update) {
                    if subagent_id.is_none() && !self.note_output_while_closed() {
                        return;
                    }
                    self.push_reasoning_delta(subagent_id.as_deref(), &delta, now, events);
                }
            }
            Some("tool_call") | Some("tool_call_update") => {
                self.map_tool_call(update, subagent_id, now, events);
            }
            Some("session_info_update") if subagent_id.is_none() => {
                events.extend(subagent::session_title_event_from_fields(
                    update,
                    &["title"],
                ));
            }
            _ => {}
        }
    }

    pub(super) fn map_session_notification(
        &mut self,
        params: &Value,
        events: &mut Vec<AgentStreamEvent>,
        now: Instant,
    ) {
        let update = params.get("update").unwrap_or(&Value::Null);
        match string_field(update, "sessionUpdate").as_deref() {
            Some("turn_completed") | Some("response_completed") => {
                events.extend(self.flush_pending_at(now));
                let usage = self.usage_ledger.absorb_notification(update);
                if let Some(usage) = usage.clone() {
                    events.push(AgentStreamEvent::UsageUpdated { usage });
                }
                if self.follow_up_open {
                    events.push(AgentStreamEvent::TurnCompleted {
                        turn_id: self.turn_id.clone(),
                        usage,
                        stop_reason: None,
                        subtype: None,
                    });
                    self.close_turn();
                }
            }
            Some("session_summary_generated") => {
                events.extend(subagent::session_title_event_from_fields(
                    update,
                    &["title", "summary"],
                ));
            }
            _ => {}
        }
    }

    pub(super) fn timeline(&self, item: AgentTimelineItem) -> AgentStreamEvent {
        AgentStreamEvent::Timeline {
            item,
            turn_id: self.turn_id.clone(),
            seq: 0,
            timestamp: 0,
        }
    }
}

#[cfg(test)]
#[path = "event_mapper_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "event_mapper_follow_up_tests.rs"]
mod follow_up_tests;

#[cfg(test)]
#[path = "event_mapper_cancel_tests.rs"]
mod cancel_tests;

#[cfg(test)]
#[path = "tool_lifecycle_tests.rs"]
mod tool_lifecycle_tests;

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
