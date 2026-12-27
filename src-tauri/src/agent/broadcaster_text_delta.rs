//! Dual-track text delta state machine for `AgentEventBroadcaster`.
//!
//! Keeps full accumulated text per `(session_id, TextStreamKey)` so JSONL
//! persistence (`SnapshotLogState`) and `latest_output` always receive full
//! snapshots, while the IPC wire emits `AgentStreamEvent::TimelineDelta` after
//! an initial baseline `Timeline` frame.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::agent::broadcaster_persistence::SessionLogLocks;
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum TextStreamKey {
    Assistant {
        message_id: String,
        subagent_id: Option<String>,
    },
    Reasoning {
        subagent_id: Option<String>,
    },
}

#[derive(Debug, Clone)]
struct ActiveTextState {
    full_text: String,
    utf16_len: usize,
    has_emitted_baseline: bool,
    turn_id: Option<String>,
    seq: u64,
    timestamp: i64,
}

/// Output of splitting a stream event between IPC wire and snapshot JSONL log.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum SplitStreamEvent {
    /// Identical event for both IPC wire and JSONL persistence.
    Passthrough(AgentStreamEvent),
    /// Wire carries `TimelineDelta`; `log_event` holds full snapshot (`None` skips log write).
    Split {
        wire_event: AgentStreamEvent,
        log_event: Option<AgentStreamEvent>,
    },
}

#[derive(Debug, Default)]
pub(super) struct BroadcasterTextDelta {
    sessions: HashMap<i64, HashMap<TextStreamKey, ActiveTextState>>,
}

impl BroadcasterTextDelta {
    pub(super) fn clear_session(&mut self, session_id: i64) {
        self.sessions.remove(&session_id);
    }

    pub(super) fn process_event(
        &mut self,
        session_id: i64,
        event: AgentStreamEvent,
    ) -> SplitStreamEvent {
        match event {
            AgentStreamEvent::TurnCompleted { .. }
            | AgentStreamEvent::TurnFailed { .. }
            | AgentStreamEvent::TurnCanceled { .. } => {
                self.clear_session(session_id);
                SplitStreamEvent::Passthrough(event)
            }
            AgentStreamEvent::TimelineDelta(delta) => self.process_delta(session_id, delta),
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster { .. },
                ..
            } => SplitStreamEvent::Passthrough(event),
            AgentStreamEvent::Timeline { .. } => self.process_full_timeline(session_id, event),
            _ => SplitStreamEvent::Passthrough(event),
        }
    }

    fn invalidate_reasoning_baseline(&mut self, session_id: i64, subagent_id: Option<String>) {
        if let Some(entries) = self.sessions.get_mut(&session_id) {
            if let Some(active) = entries.get_mut(&TextStreamKey::Reasoning { subagent_id }) {
                active.has_emitted_baseline = false;
            }
        }
    }

    fn process_full_timeline(
        &mut self,
        session_id: i64,
        event: AgentStreamEvent,
    ) -> SplitStreamEvent {
        let AgentStreamEvent::Timeline {
            ref item,
            ref turn_id,
            seq,
            timestamp,
        } = event
        else {
            return SplitStreamEvent::Passthrough(event);
        };

        let (key, kind, message_id, subagent_id, text, duration_ms) = match item {
            AgentTimelineItem::AssistantMessage {
                text,
                message_id: Some(message_id),
                subagent_id,
            } => {
                self.invalidate_reasoning_baseline(session_id, subagent_id.clone());
                (
                    TextStreamKey::Assistant {
                        message_id: message_id.clone(),
                        subagent_id: subagent_id.clone(),
                    },
                    AgentTimelineDeltaKind::AssistantMessage,
                    Some(message_id.clone()),
                    subagent_id.clone(),
                    text.as_str(),
                    None,
                )
            }
            AgentTimelineItem::Reasoning {
                text,
                duration_ms,
                subagent_id,
            } => (
                TextStreamKey::Reasoning {
                    subagent_id: subagent_id.clone(),
                },
                AgentTimelineDeltaKind::Reasoning,
                None,
                subagent_id.clone(),
                text.as_str(),
                *duration_ms,
            ),
            other => {
                self.invalidate_reasoning_baseline(session_id, timeline_item_subagent_id(other));
                return SplitStreamEvent::Passthrough(event);
            }
        };

        let entries = self.sessions.entry(session_id).or_default();
        if let Some(active) = entries.get_mut(&key) {
            if active.has_emitted_baseline {
                if text.len() > active.full_text.len() && text.starts_with(&active.full_text) {
                    let delta = text[active.full_text.len()..].to_string();
                    let base_utf16_len = active.utf16_len;
                    active.full_text.push_str(&delta);
                    active.utf16_len = base_utf16_len + delta.encode_utf16().count();
                    active.turn_id = turn_id.clone();
                    active.seq = seq;
                    active.timestamp = timestamp;
                    return SplitStreamEvent::Split {
                        wire_event: AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                            kind,
                            message_id,
                            subagent_id,
                            delta,
                            base_utf16_len,
                            duration_ms,
                        }),
                        log_event: Some(event),
                    };
                }
                if kind == AgentTimelineDeltaKind::Reasoning
                    && text == active.full_text.as_str()
                    && duration_ms.is_some()
                {
                    active.turn_id = turn_id.clone();
                    active.seq = seq;
                    active.timestamp = timestamp;
                    return SplitStreamEvent::Split {
                        wire_event: AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                            kind,
                            message_id,
                            subagent_id,
                            delta: String::new(),
                            base_utf16_len: active.utf16_len,
                            duration_ms,
                        }),
                        log_event: Some(event),
                    };
                }
            }
            active.full_text.clear();
            active.full_text.push_str(text);
            active.utf16_len = text.encode_utf16().count();
            active.has_emitted_baseline = true;
            active.turn_id = turn_id.clone();
            active.seq = seq;
            active.timestamp = timestamp;
            return SplitStreamEvent::Passthrough(event);
        }

        entries.insert(
            key,
            ActiveTextState {
                full_text: text.to_string(),
                utf16_len: text.encode_utf16().count(),
                has_emitted_baseline: true,
                turn_id: turn_id.clone(),
                seq,
                timestamp,
            },
        );
        SplitStreamEvent::Passthrough(event)
    }

    fn process_delta(&mut self, session_id: i64, delta: AgentTimelineDelta) -> SplitStreamEvent {
        let key = match delta.kind {
            AgentTimelineDeltaKind::AssistantMessage => {
                self.invalidate_reasoning_baseline(session_id, delta.subagent_id.clone());
                let Some(message_id) = delta.message_id.clone() else {
                    return SplitStreamEvent::Split {
                        wire_event: AgentStreamEvent::TimelineDelta(delta),
                        log_event: None,
                    };
                };
                TextStreamKey::Assistant {
                    message_id,
                    subagent_id: delta.subagent_id.clone(),
                }
            }
            AgentTimelineDeltaKind::Reasoning => TextStreamKey::Reasoning {
                subagent_id: delta.subagent_id.clone(),
            },
        };

        let entries = self.sessions.entry(session_id).or_default();
        if let Some(active) = entries.get_mut(&key) {
            if active.utf16_len == delta.base_utf16_len {
                active.full_text.push_str(&delta.delta);
                active.utf16_len += delta.delta.encode_utf16().count();
                let full_event = build_full_timeline_event(&delta, active);
                if active.has_emitted_baseline {
                    return SplitStreamEvent::Split {
                        wire_event: AgentStreamEvent::TimelineDelta(delta),
                        log_event: Some(full_event),
                    };
                }
                active.has_emitted_baseline = true;
                return SplitStreamEvent::Passthrough(full_event);
            }
        }

        if delta.base_utf16_len == 0 {
            let utf16_len = delta.delta.encode_utf16().count();
            let active = ActiveTextState {
                full_text: delta.delta.clone(),
                utf16_len,
                has_emitted_baseline: true,
                turn_id: None,
                seq: 0,
                timestamp: 0,
            };
            let full_event = build_full_timeline_event(&delta, &active);
            entries.insert(key, active);
            return SplitStreamEvent::Passthrough(full_event);
        }

        SplitStreamEvent::Split {
            wire_event: AgentStreamEvent::TimelineDelta(delta),
            log_event: None,
        }
    }
}

fn build_full_timeline_event(
    delta: &AgentTimelineDelta,
    active: &ActiveTextState,
) -> AgentStreamEvent {
    let item = match delta.kind {
        AgentTimelineDeltaKind::AssistantMessage => AgentTimelineItem::AssistantMessage {
            text: active.full_text.as_str().into(),
            message_id: delta.message_id.clone(),
            subagent_id: delta.subagent_id.clone(),
        },
        AgentTimelineDeltaKind::Reasoning => AgentTimelineItem::Reasoning {
            text: active.full_text.as_str().into(),
            duration_ms: delta.duration_ms,
            subagent_id: delta.subagent_id.clone(),
        },
    };
    AgentStreamEvent::Timeline {
        item,
        turn_id: active.turn_id.clone(),
        seq: active.seq,
        timestamp: active.timestamp,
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

pub(super) fn persist_and_prepare_wire_event<FPersist, FPrepare, FShouldRefresh>(
    split: SplitStreamEvent,
    skip_list: bool,
    prepare: FPrepare,
    persist: FPersist,
    should_refresh_for: FShouldRefresh,
) -> (
    crate::types::agent_session_stream::AgentStreamEventEnvelope,
    bool,
)
where
    FPrepare:
        FnOnce(AgentStreamEvent) -> crate::types::agent_session_stream::AgentStreamEventEnvelope,
    FPersist: FnOnce(&mut crate::types::agent_session_stream::AgentStreamEventEnvelope) -> bool,
    FShouldRefresh: FnOnce(&AgentStreamEvent) -> bool,
{
    match split {
        SplitStreamEvent::Passthrough(ev) => {
            let mut env = prepare(ev);
            let refresh = !skip_list && (persist(&mut env) || should_refresh_for(&env.event));
            (env, refresh)
        }
        SplitStreamEvent::Split {
            wire_event,
            log_event: Some(full),
        } => {
            let mut env = prepare(full);
            let refresh = !skip_list && (persist(&mut env) || should_refresh_for(&wire_event));
            env.event = wire_event;
            (env, refresh)
        }
        SplitStreamEvent::Split {
            wire_event,
            log_event: None,
        } => (prepare(wire_event), false),
    }
}

pub(super) fn flush_session_snapshot_log(
    log_locks: &SessionLogLocks,
    snapshot_logs: &Mutex<HashMap<i64, Arc<Mutex<SnapshotLogState>>>>,
    fallback_path: Option<String>,
    session_id: i64,
) {
    let session_lock = log_locks.lock_for(session_id);
    let Ok(_write_guard) = session_lock.lock() else {
        return;
    };
    let state_arc = snapshot_logs
        .lock()
        .ok()
        .and_then(|logs| logs.get(&session_id).cloned());
    let Some(state_arc) = state_arc else {
        return;
    };
    if let Ok(mut state) = state_arc.lock() {
        if let Some(path) = state.log_path().map(str::to_owned).or(fallback_path) {
            let _ = state.flush_pending_and_close_for_path(&path);
        }
    };
}

pub(super) fn take_split_event(
    text_deltas: &Mutex<BroadcasterTextDelta>,
    session_id: i64,
    event: AgentStreamEvent,
) -> SplitStreamEvent {
    text_deltas
        .lock()
        .map(|mut tracker| tracker.process_event(session_id, event.clone()))
        .unwrap_or(SplitStreamEvent::Passthrough(event))
}

#[cfg(test)]
#[path = "broadcaster_text_delta_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "broadcaster_text_delta_reasoning_tests.rs"]
mod reasoning_tests;

#[cfg(test)]
#[path = "broadcaster_timeline_flush_tests.rs"]
mod timeline_flush_tests;
