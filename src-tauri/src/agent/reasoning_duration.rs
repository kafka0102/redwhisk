use std::collections::HashMap;

use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, SnapshotText};

#[derive(Debug, Clone)]
struct PendingReasoning {
    text: SnapshotText,
    started_at: i64,
    turn_id: Option<String>,
    seq: u64,
}

/// 按 `(session_id, subagent_id)` 跟踪尚无 `duration_ms` 的实时 `Reasoning` 快照，
/// 在同来源收到后续非 `Reasoning` 时间线条目或主会话轮次生命周期事件时前置补发已结算快照。
#[derive(Debug, Default)]
pub(crate) struct ReasoningDurationTracker {
    pending: HashMap<i64, HashMap<Option<String>, PendingReasoning>>,
}

impl ReasoningDurationTracker {
    pub(crate) fn prepare_events(
        &mut self,
        session_id: i64,
        event: AgentStreamEvent,
        now_ms: i64,
    ) -> Vec<AgentStreamEvent> {
        match &event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        text,
                        duration_ms,
                        subagent_id,
                    },
                turn_id,
                seq,
                timestamp,
            } => {
                if duration_ms.is_some() {
                    self.remove_pending(session_id, subagent_id);
                } else {
                    let effective_ts = effective_timestamp(*timestamp, now_ms);
                    self.upsert_pending(
                        session_id,
                        subagent_id.clone(),
                        text.clone(),
                        turn_id.clone(),
                        *seq,
                        effective_ts,
                    );
                }
                vec![event]
            }
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster { .. },
                ..
            } => vec![event],
            AgentStreamEvent::Timeline {
                item, timestamp, ..
            } => {
                let source = timeline_item_subagent_id(item);
                let effective_ts = effective_timestamp(*timestamp, now_ms);
                self.flush_with_event(session_id, source, effective_ts, event)
            }
            AgentStreamEvent::TurnStarted { .. }
            | AgentStreamEvent::TurnCompleted { .. }
            | AgentStreamEvent::TurnFailed { .. }
            | AgentStreamEvent::TurnCanceled { .. } => {
                self.flush_with_event(session_id, None, now_ms, event)
            }
            AgentStreamEvent::ThreadStarted { .. }
            | AgentStreamEvent::UsageUpdated { .. }
            | AgentStreamEvent::PermissionRequested { .. }
            | AgentStreamEvent::PermissionResolved { .. }
            | AgentStreamEvent::ModeChanged { .. }
            | AgentStreamEvent::ModelChanged { .. }
            | AgentStreamEvent::EffortChanged { .. }
            | AgentStreamEvent::SessionTitleUpdated { .. }
            | AgentStreamEvent::AvailableCommandsUpdated { .. } => vec![event],
        }
    }

    pub(crate) fn clear_session(&mut self, session_id: i64) {
        self.pending.remove(&session_id);
    }

    fn upsert_pending(
        &mut self,
        session_id: i64,
        subagent_id: Option<String>,
        text: SnapshotText,
        turn_id: Option<String>,
        seq: u64,
        effective_ts: i64,
    ) {
        let session_map = self.pending.entry(session_id).or_default();
        if let Some(existing) = session_map.get_mut(&subagent_id) {
            existing.text = text;
            existing.turn_id = turn_id;
            existing.seq = seq;
            return;
        }
        if effective_ts > 0 {
            session_map.insert(
                subagent_id,
                PendingReasoning {
                    text,
                    started_at: effective_ts,
                    turn_id,
                    seq,
                },
            );
        }
    }

    fn remove_pending(
        &mut self,
        session_id: i64,
        subagent_id: &Option<String>,
    ) -> Option<PendingReasoning> {
        let session_map = self.pending.get_mut(&session_id)?;
        let removed = session_map.remove(subagent_id);
        if session_map.is_empty() {
            self.pending.remove(&session_id);
        }
        removed
    }

    fn flush_with_event(
        &mut self,
        session_id: i64,
        subagent_id: Option<String>,
        end_timestamp: i64,
        event: AgentStreamEvent,
    ) -> Vec<AgentStreamEvent> {
        let Some(pending) = self.remove_pending(session_id, &subagent_id) else {
            return vec![event];
        };
        if end_timestamp <= pending.started_at {
            return vec![event];
        }
        let settled = AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text: pending.text,
                duration_ms: Some((end_timestamp - pending.started_at) as u64),
                subagent_id,
            },
            turn_id: pending.turn_id,
            seq: pending.seq,
            timestamp: end_timestamp,
        };
        vec![settled, event]
    }
}

fn effective_timestamp(timestamp: i64, now_ms: i64) -> i64 {
    if timestamp > 0 {
        timestamp
    } else {
        now_ms
    }
}

fn timeline_item_subagent_id(item: &AgentTimelineItem) -> Option<String> {
    match item {
        AgentTimelineItem::AssistantMessage { subagent_id, .. }
        | AgentTimelineItem::ToolCall { subagent_id, .. }
        | AgentTimelineItem::Compaction { subagent_id, .. }
        | AgentTimelineItem::Reasoning { subagent_id, .. } => subagent_id.clone(),
        AgentTimelineItem::UserMessage { .. }
        | AgentTimelineItem::Todo { .. }
        | AgentTimelineItem::Error { .. }
        | AgentTimelineItem::SubagentRoster { .. } => None,
    }
}

#[cfg(test)]
#[path = "reasoning_duration_tests.rs"]
mod tests;
