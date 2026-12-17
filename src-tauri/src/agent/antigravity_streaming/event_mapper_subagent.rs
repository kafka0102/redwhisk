//! Antigravity ACP 子会话流路由、分段隔离与 `CollabAgent` 绑定辅助（无 IO）。

use std::collections::HashMap;
use std::time::Instant;

use serde_json::Value;

use super::text::AntigravityTextKey;
use super::{
    apply_tool_update_to_state, content_text, explicit_message_id, string_field,
    AntigravityStreamMapper, ToolCallState,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};

#[derive(Default)]
pub(super) struct ChildStreamState {
    tools: HashMap<String, ToolCallState>,
    msg_seq: u64,
    has_open_message_segment: bool,
    thought_seq: u64,
    has_open_thought_segment: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PendingCollabLaunch {
    pub(super) call_id: String,
    pub(super) initial_prompt: Option<String>,
}

#[derive(Default)]
pub(super) struct CollabLaunchState {
    pub(super) prompt: Option<String>,
    pub(super) receiver_thread_ids: Vec<String>,
    pub(super) bound: bool,
}

impl AntigravityStreamMapper {
    /// 设置主会话 `sessionId`；空白值视作未设置（保持既有单流兼容行为）。
    pub fn set_parent_session_id(&mut self, id: String) {
        let trimmed = id.trim();
        self.parent_session_id = (!trimmed.is_empty()).then(|| trimmed.to_string());
    }

    /// 显式登记子会话 `sessionId`，使其事件强制路由到独立子流缓冲。
    pub fn register_child_session(&mut self, child_id: &str) {
        let trimmed = child_id.trim();
        if !trimmed.is_empty() && self.parent_session_id.as_deref() != Some(trimmed) {
            self.child_sessions.insert(trimmed.to_string());
        }
    }

    /// 判定给定 `sessionId` 是否属于子会话：已登记，或已设父 id 且为非空不同值。
    pub fn is_child_session(&self, session_id: &str) -> bool {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return false;
        }
        if self.parent_session_id.as_deref() == Some(trimmed) {
            return false;
        }
        self.child_sessions.contains(trimmed) || self.parent_session_id.is_some()
    }

    /// 按插入顺序返回尚未绑定子线程的 `invoke_subagent` `(call_id, initial_prompt)`。
    pub fn take_pending_invoke_call_ids(&self) -> Vec<(String, Option<String>)> {
        self.pending_collab_launches
            .iter()
            .map(|entry| (entry.call_id.clone(), entry.initial_prompt.clone()))
            .collect()
    }

    #[cfg(test)]
    pub fn bind_subagent_launch(
        &mut self,
        child_id: &str,
        call_id: Option<&str>,
        resolved_prompt: Option<String>,
    ) -> Vec<AgentStreamEvent> {
        self.bind_subagent_launch_at(child_id, call_id, resolved_prompt, Instant::now())
    }

    /// 将新发现的子会话绑定到已有父 `invoke_subagent` 工具调用，或发出合成 `CollabAgent`（边界前先刷尾帧）。
    pub fn bind_subagent_launch_at(
        &mut self,
        child_id: &str,
        call_id: Option<&str>,
        resolved_prompt: Option<String>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let child_id = child_id.trim();
        if child_id.is_empty() {
            return Vec::new();
        }
        let mut events = self.flush_pending_at(now);
        let normalized_prompt = resolved_prompt
            .map(|text| text.trim().to_string())
            .filter(|text| !text.is_empty());

        if let Some(call_id) = call_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .filter(|id| self.collab_launches.contains_key(*id))
        {
            self.pending_collab_launches
                .retain(|entry| entry.call_id != call_id);
            let (prompt, receiver_thread_ids) = {
                let launch = self
                    .collab_launches
                    .get_mut(call_id)
                    .expect("checked collab_launches key");
                launch.prompt = normalized_prompt.or_else(|| launch.prompt.clone());
                launch.receiver_thread_ids = vec![child_id.to_string()];
                launch.bound = true;
                (launch.prompt.clone(), launch.receiver_thread_ids.clone())
            };
            let (status, error) = self
                .tools
                .get(call_id)
                .map(|state| {
                    let status = state.status.unwrap_or(ToolCallStatus::Running);
                    let error = (status == ToolCallStatus::Failed)
                        .then(|| state.raw_output.clone())
                        .flatten();
                    (status, error)
                })
                .unwrap_or((ToolCallStatus::Running, None));

            events.push(self.timeline(AgentTimelineItem::ToolCall {
                call_id: call_id.to_string(),
                name: "invoke_subagent".to_string(),
                detail: ToolCallDetail::CollabAgent {
                    prompt,
                    receiver_thread_ids,
                    sender_thread_id: None,
                },
                status,
                error,
                subagent_id: None,
            }));
            return events;
        }

        events.push(self.timeline(AgentTimelineItem::ToolCall {
            call_id: format!("antigravity-subagent-{child_id}"),
            name: "invoke_subagent".to_string(),
            detail: ToolCallDetail::CollabAgent {
                prompt: normalized_prompt,
                receiver_thread_ids: vec![child_id.to_string()],
                sender_thread_id: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        }));
        events
    }

    /// 构造子智能体花名册状态事件（供外层发现/状态轮询直接广播）。
    pub fn subagent_roster_event(
        &self,
        subagent_id: String,
        status: SubagentRosterStatus,
    ) -> AgentStreamEvent {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id,
                status,
            },
            turn_id: self.turn_id.clone(),
            seq: 0,
            timestamp: 0,
        }
    }

    pub(super) fn child_session_id(&self, params: &Value) -> Option<String> {
        string_field(params, "sessionId")
            .map(|id| id.trim().to_string())
            .filter(|id| self.is_child_session(id))
    }

    /// 子会话仅映射时间轴四类输出并打上 `subagent_id`；非时间轴通知彻底忽略。
    pub(super) fn on_child_notification(
        &mut self,
        child_id: &str,
        update: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        match string_field(update, "sessionUpdate").as_deref() {
            Some("agent_message_chunk") => self.push_child_message_chunk(child_id, update, now),
            Some("agent_thought_chunk") => self.push_child_thought_chunk(child_id, update, now),
            Some("tool_call") => self.push_child_tool(child_id, update, true, now),
            Some("tool_call_update") => self.push_child_tool(child_id, update, false, now),
            _ => Vec::new(),
        }
    }

    pub(super) fn apply_parent_collab_tracking(
        &mut self,
        call_id: &str,
        name: String,
        detail: ToolCallDetail,
    ) -> (String, ToolCallDetail) {
        if let Some(launch) = self.collab_launches.get_mut(call_id) {
            if launch.bound {
                let (computed_prompt, sender_thread_id) = match detail {
                    ToolCallDetail::CollabAgent {
                        prompt,
                        sender_thread_id,
                        ..
                    } => (prompt, sender_thread_id),
                    _ => (None, None),
                };
                return (
                    "invoke_subagent".to_string(),
                    ToolCallDetail::CollabAgent {
                        prompt: launch.prompt.clone().or(computed_prompt),
                        receiver_thread_ids: launch.receiver_thread_ids.clone(),
                        sender_thread_id,
                    },
                );
            }
            if let ToolCallDetail::CollabAgent { ref prompt, .. } = detail {
                if let Some(next_prompt) = prompt.clone() {
                    launch.prompt = Some(next_prompt.clone());
                    if let Some(pending) = self
                        .pending_collab_launches
                        .iter_mut()
                        .find(|entry| entry.call_id == call_id)
                    {
                        pending.initial_prompt = Some(next_prompt);
                    }
                }
            }
            return (name, detail);
        }

        if let ToolCallDetail::CollabAgent { ref prompt, .. } = detail {
            self.collab_launches.insert(
                call_id.to_string(),
                CollabLaunchState {
                    prompt: prompt.clone(),
                    receiver_thread_ids: Vec::new(),
                    bound: false,
                },
            );
            self.pending_collab_launches.push(PendingCollabLaunch {
                call_id: call_id.to_string(),
                initial_prompt: prompt.clone(),
            });
        }
        (name, detail)
    }

    fn push_child_message_chunk(
        &mut self,
        child_id: &str,
        update: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(delta) = content_text(update) else {
            return Vec::new();
        };
        let explicit_id = explicit_message_id(update);
        let (should_flush_thought, prev_thought_seq) = {
            let state = self.child_states.entry(child_id.to_string()).or_default();
            (state.has_open_thought_segment, state.thought_seq)
        };
        let mut events = if should_flush_thought {
            self.flush_pending_at(now)
        } else {
            Vec::new()
        };
        if should_flush_thought {
            let old_key = AntigravityTextKey::ChildImplicitThought {
                child_id: child_id.to_string(),
                segment: prev_thought_seq,
            };
            self.text_accumulator.clear_key(&old_key);
        }
        let message_id = {
            let state = self.child_states.entry(child_id.to_string()).or_default();
            if state.has_open_thought_segment {
                state.thought_seq = state.thought_seq.saturating_add(1);
                state.has_open_thought_segment = false;
            }
            match explicit_id {
                Some(id) => {
                    if state.has_open_message_segment {
                        state.msg_seq = state.msg_seq.saturating_add(1);
                        state.has_open_message_segment = false;
                    }
                    id
                }
                None => {
                    state.has_open_message_segment = true;
                    format!("antigravity-msg-{child_id}-{}", state.msg_seq)
                }
            }
        };
        let key = AntigravityTextKey::ChildMessage {
            child_id: child_id.to_string(),
            message_id,
        };
        events.extend(self.push_text_key(key, &delta, now));
        events
    }

    fn push_child_thought_chunk(
        &mut self,
        child_id: &str,
        update: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(delta) = content_text(update) else {
            return Vec::new();
        };
        let explicit_id = explicit_message_id(update);
        let should_roll_msg_seq = self
            .child_states
            .get(child_id)
            .is_some_and(|state| state.has_open_message_segment);
        let mut events = if should_roll_msg_seq {
            self.flush_pending_at(now)
        } else {
            Vec::new()
        };
        let key = {
            let state = self.child_states.entry(child_id.to_string()).or_default();
            if state.has_open_message_segment {
                state.msg_seq = state.msg_seq.saturating_add(1);
                state.has_open_message_segment = false;
            }
            match explicit_id {
                Some(thought_id) => AntigravityTextKey::ChildExplicitThought {
                    child_id: child_id.to_string(),
                    thought_id,
                },
                None => {
                    state.has_open_thought_segment = true;
                    AntigravityTextKey::ChildImplicitThought {
                        child_id: child_id.to_string(),
                        segment: state.thought_seq,
                    }
                }
            }
        };
        events.extend(self.push_text_key(key, &delta, now));
        events
    }

    fn push_child_tool(
        &mut self,
        child_id: &str,
        update: &Value,
        opening: bool,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let mut events = self.flush_pending_at(now);
        let (call_id, name, detail, status, error) = {
            let state = self.child_states.entry(child_id.to_string()).or_default();
            if state.has_open_message_segment {
                state.msg_seq = state.msg_seq.saturating_add(1);
                state.has_open_message_segment = false;
            }
            if state.has_open_thought_segment {
                let old_key = AntigravityTextKey::ChildImplicitThought {
                    child_id: child_id.to_string(),
                    segment: state.thought_seq,
                };
                self.text_accumulator.clear_key(&old_key);
                state.thought_seq = state.thought_seq.saturating_add(1);
                state.has_open_thought_segment = false;
            }
            apply_tool_update_to_state(&mut state.tools, update, opening)
        };
        events.push(self.timeline(AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            status,
            error,
            subagent_id: Some(child_id.to_string()),
        }));
        events
    }
}
