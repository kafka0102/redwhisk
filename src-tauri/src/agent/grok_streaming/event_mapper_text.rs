use std::time::Instant;

use crate::agent::acp_text_accumulator::AcpTextDelta;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

use super::GrokStreamMapper;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum GrokTextKey {
    MainAssistant { steer_segment: u64 },
    MainReasoning { steer_segment: u64 },
    ChildAssistant(String),
    ChildReasoning(String),
}

impl GrokStreamMapper {
    /// 推进一帧助手正文增量，返回按前置 80ms 节流后应立即发射的事件。
    pub(super) fn push_assistant_delta(
        &mut self,
        subagent_id: Option<&str>,
        delta: &str,
        now: Instant,
        events: &mut Vec<AgentStreamEvent>,
    ) {
        let key = match subagent_id {
            Some(child_id) => GrokTextKey::ChildAssistant(child_id.to_string()),
            None => GrokTextKey::MainAssistant {
                steer_segment: self.steer_segment,
            },
        };
        let outcome = self.text_accumulator.push(key, delta, now);
        self.push_flushed_items(outcome.emit, events);
    }

    /// 推进一帧推理增量，返回按前置 80ms 节流后应立即发射的事件。
    pub(super) fn push_reasoning_delta(
        &mut self,
        subagent_id: Option<&str>,
        delta: &str,
        now: Instant,
        events: &mut Vec<AgentStreamEvent>,
    ) {
        let key = match subagent_id {
            Some(child_id) => GrokTextKey::ChildReasoning(child_id.to_string()),
            None => GrokTextKey::MainReasoning {
                steer_segment: self.steer_segment,
            },
        };
        let outcome = self.text_accumulator.push(key, delta, now);
        self.push_flushed_items(outcome.emit, events);
    }

    pub(super) fn clear_main_text_buffers(&mut self) {
        let seg = self.steer_segment;
        self.text_accumulator
            .clear_key(&GrokTextKey::MainAssistant { steer_segment: seg });
        self.text_accumulator
            .clear_key(&GrokTextKey::MainReasoning { steer_segment: seg });
    }

    /// 强制刷出全部尚在 80ms 缓冲窗内未发射的尾帧（按脏序保序）。
    pub fn flush_pending_at(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        let items = self.text_accumulator.flush_all(now);
        let mut events = Vec::with_capacity(items.len());
        self.push_flushed_items(items, &mut events);
        events
    }

    /// 仅刷出截止到 `now` 已到期的主/子流尾帧，并返回下一次待唤醒截止时间。
    pub fn flush_due_at(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let (items, next_due) = self.text_accumulator.flush_due(now);
        let mut events = Vec::with_capacity(items.len());
        self.push_flushed_items(items, &mut events);
        (events, next_due)
    }

    pub fn next_flush_deadline(&self) -> Option<Instant> {
        self.text_accumulator.next_deadline()
    }

    fn push_flushed_items(
        &self,
        items: Vec<(GrokTextKey, AcpTextDelta)>,
        events: &mut Vec<AgentStreamEvent>,
    ) {
        for (key, chunk) in items {
            if chunk.base_utf16_len == 0 {
                events.push(self.timeline(self.timeline_item_for_key(key, chunk.delta)));
            } else {
                let (kind, message_id, subagent_id) = self.delta_target_for_key(key);
                events.push(AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind,
                    message_id,
                    subagent_id,
                    delta: chunk.delta,
                    base_utf16_len: chunk.base_utf16_len,
                    duration_ms: None,
                }));
            }
        }
    }

    fn delta_target_for_key(
        &self,
        key: GrokTextKey,
    ) -> (AgentTimelineDeltaKind, Option<String>, Option<String>) {
        match key {
            GrokTextKey::MainAssistant { steer_segment } => (
                AgentTimelineDeltaKind::AssistantMessage,
                Some(self.main_message_id(steer_segment)),
                None,
            ),
            GrokTextKey::MainReasoning { .. } => (AgentTimelineDeltaKind::Reasoning, None, None),
            GrokTextKey::ChildAssistant(child_session_id) => (
                AgentTimelineDeltaKind::AssistantMessage,
                Some(format!("grok-msg-{child_session_id}")),
                Some(child_session_id),
            ),
            GrokTextKey::ChildReasoning(child_session_id) => (
                AgentTimelineDeltaKind::Reasoning,
                None,
                Some(child_session_id),
            ),
        }
    }

    fn timeline_item_for_key(&self, key: GrokTextKey, text: String) -> AgentTimelineItem {
        match key {
            GrokTextKey::MainAssistant { steer_segment } => AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some(self.main_message_id(steer_segment)),
                subagent_id: None,
            },
            GrokTextKey::MainReasoning { .. } => AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms: None,
                subagent_id: None,
            },
            GrokTextKey::ChildAssistant(child_session_id) => AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some(format!("grok-msg-{child_session_id}")),
                subagent_id: Some(child_session_id),
            },
            GrokTextKey::ChildReasoning(child_session_id) => AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms: None,
                subagent_id: Some(child_session_id),
            },
        }
    }

    fn main_message_id(&self, steer_segment: u64) -> String {
        let turn = self.turn_id.as_deref().unwrap_or("turn");
        if steer_segment > 0 {
            format!("grok-msg-{turn}-s{steer_segment}")
        } else {
            format!("grok-msg-{turn}")
        }
    }

    #[cfg(test)]
    pub(super) fn assistant_text(&self) -> &str {
        self.text_accumulator
            .text(&GrokTextKey::MainAssistant {
                steer_segment: self.steer_segment,
            })
            .unwrap_or("")
    }

    #[cfg(test)]
    pub(super) fn reasoning_text(&self) -> &str {
        self.text_accumulator
            .text(&GrokTextKey::MainReasoning {
                steer_segment: self.steer_segment,
            })
            .unwrap_or("")
    }
}
