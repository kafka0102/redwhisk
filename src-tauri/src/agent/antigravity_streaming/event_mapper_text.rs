use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_text_accumulator::AcpTextDelta;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

use super::{chunk_id, AntigravityStreamMapper};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum AntigravityTextKey {
    MainMessage {
        message_id: String,
    },
    MainThought {
        thought_id: String,
    },
    ChildMessage {
        child_id: String,
        message_id: String,
    },
    ChildImplicitThought {
        child_id: String,
        segment: u64,
    },
    ChildExplicitThought {
        child_id: String,
        thought_id: String,
    },
}

impl AntigravityStreamMapper {
    pub(super) fn push_text_key(
        &mut self,
        key: AntigravityTextKey,
        delta: &str,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let outcome = self.text_accumulator.push(key, delta, now);
        self.into_timeline_events(outcome.emit)
    }

    pub(super) fn clear_main_text_buffers(&mut self) {
        let keys: Vec<AntigravityTextKey> = self.main_text_keys.drain(..).collect();
        for key in keys {
            self.text_accumulator.clear_key(&key);
        }
    }

    pub(in crate::agent::antigravity_streaming) fn clear_all_text_buffers(&mut self) {
        self.text_accumulator.clear();
        self.main_text_keys.clear();
    }

    /// 强制刷出全部尚在 80ms 缓冲窗内的主流与子流尾帧。
    pub fn flush_pending_at(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        let items = self.text_accumulator.flush_all(now);
        self.into_timeline_events(items)
    }

    /// 仅刷出截止 `now` 到期的文本尾帧，并返回下一次待唤醒时间。
    pub fn flush_due_at(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let (items, next_due) = self.text_accumulator.flush_due(now);
        (self.into_timeline_events(items), next_due)
    }

    pub fn next_flush_deadline(&self) -> Option<Instant> {
        self.text_accumulator.next_deadline()
    }

    pub(super) fn track_main_text_key(&mut self, key: &AntigravityTextKey) {
        if !self.main_text_keys.contains(key) {
            self.main_text_keys.push(key.clone());
        }
    }

    pub(super) fn into_timeline_events(
        &mut self,
        items: Vec<(AntigravityTextKey, AcpTextDelta)>,
    ) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(items.len());
        for (key, chunk) in items {
            let (kind, message_id, subagent_id) = match key {
                AntigravityTextKey::MainMessage { message_id } => (
                    AgentTimelineDeltaKind::AssistantMessage,
                    Some(message_id),
                    None,
                ),
                AntigravityTextKey::MainThought { .. } => {
                    (AgentTimelineDeltaKind::Reasoning, None, None)
                }
                AntigravityTextKey::ChildMessage {
                    child_id,
                    message_id,
                } => (
                    AgentTimelineDeltaKind::AssistantMessage,
                    Some(message_id),
                    Some(child_id),
                ),
                AntigravityTextKey::ChildImplicitThought { child_id, .. }
                | AntigravityTextKey::ChildExplicitThought { child_id, .. } => {
                    (AgentTimelineDeltaKind::Reasoning, None, Some(child_id))
                }
            };
            if chunk.base_utf16_len == 0 {
                let item = match kind {
                    AgentTimelineDeltaKind::AssistantMessage => {
                        AgentTimelineItem::AssistantMessage {
                            text: chunk.delta.into(),
                            message_id,
                            subagent_id,
                        }
                    }
                    AgentTimelineDeltaKind::Reasoning => AgentTimelineItem::Reasoning {
                        text: chunk.delta.into(),
                        duration_ms: None,
                        subagent_id,
                    },
                };
                events.push(self.timeline(item));
            } else {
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
        events
    }

    pub(super) fn push_message_chunk_at(
        &mut self,
        update: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(delta) = super::content_text(update) else {
            return Vec::new();
        };
        let message_id = chunk_id(
            update,
            "antigravity-msg",
            self.turn_id.as_deref().unwrap_or("turn"),
            self.steer_segment,
        );
        let key = AntigravityTextKey::MainMessage { message_id };
        self.track_main_text_key(&key);
        self.push_text_key(key, &delta, now)
    }

    pub(super) fn push_thought_chunk_at(
        &mut self,
        update: &Value,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(delta) = super::content_text(update) else {
            return Vec::new();
        };
        let thought_id = chunk_id(
            update,
            "antigravity-thought",
            self.turn_id.as_deref().unwrap_or("turn"),
            self.steer_segment,
        );
        let key = AntigravityTextKey::MainThought { thought_id };
        self.track_main_text_key(&key);
        self.push_text_key(key, &delta, now)
    }

    pub fn on_prompt_result_for_gen_with_tree_usage_at(
        &mut self,
        turn_id: &str,
        prompt_gen: u64,
        result: &Value,
        tree_snapshot: Option<SessionTokenUsage>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        self.on_prompt_result_for_gen_with_tree_usage_inner(
            turn_id,
            prompt_gen,
            result,
            tree_snapshot,
            now,
        )
    }

    #[cfg(test)]
    pub(super) fn has_thought_key(&self, thought_id: &str) -> bool {
        self.text_accumulator
            .text(&AntigravityTextKey::MainThought {
                thought_id: thought_id.to_string(),
            })
            .is_some()
    }
}
