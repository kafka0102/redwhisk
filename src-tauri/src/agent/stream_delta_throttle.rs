use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

pub(crate) const DEFAULT_STREAM_DELTA_THROTTLE_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ThrottleKey {
    Assistant {
        message_id: String,
        subagent_id: Option<String>,
    },
    Reasoning {
        subagent_id: Option<String>,
    },
}

#[derive(Debug)]
struct PendingThrottleEntry {
    key: ThrottleKey,
    event: AgentStreamEvent,
    due_at: Instant,
}

#[derive(Debug, Default)]
struct SessionThrottleState {
    last_emit_at: HashMap<ThrottleKey, Instant>,
    pending: Vec<PendingThrottleEntry>,
}

/// 按会话与流式块键合并高频 `AssistantMessage` / `Reasoning` 增量快照的节流器。
#[derive(Debug)]
pub(crate) struct StreamDeltaThrottler {
    interval: Duration,
    sessions: HashMap<i64, SessionThrottleState>,
}

impl Default for StreamDeltaThrottler {
    fn default() -> Self {
        Self::with_interval(DEFAULT_STREAM_DELTA_THROTTLE_INTERVAL)
    }
}

impl StreamDeltaThrottler {
    pub(crate) fn with_interval(interval: Duration) -> Self {
        Self {
            interval,
            sessions: HashMap::new(),
        }
    }

    pub(crate) fn process_event(
        &mut self,
        session_id: i64,
        event: AgentStreamEvent,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(key) = throttle_key(&event) else {
            let Some(state) = self.sessions.get_mut(&session_id) else {
                return vec![event];
            };
            let mut out = flush_all_pending(state, now);
            out.push(event);
            return out;
        };

        let state = self.sessions.entry(session_id).or_default();
        let mut out = flush_other_pending(state, &key, now);

        match state.last_emit_at.get(&key).copied() {
            Some(last) if now.saturating_duration_since(last) < self.interval => {
                let due_at = last + self.interval;
                if let Some(entry) = state.pending.iter_mut().find(|entry| entry.key == key) {
                    if let Some(flushed_prev) = merge_or_replace_pending(entry, event) {
                        out.push(flushed_prev);
                    }
                } else {
                    state
                        .pending
                        .push(PendingThrottleEntry { key, event, due_at });
                }
            }
            _ => {
                state.pending.retain(|entry| entry.key != key);
                state.last_emit_at.insert(key, now);
                out.push(event);
            }
        }
        out
    }

    pub(crate) fn process_events(
        &mut self,
        session_id: i64,
        events: Vec<AgentStreamEvent>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let mut out = Vec::with_capacity(events.len());
        for event in events {
            out.extend(self.process_event(session_id, event, now));
        }
        out
    }

    pub(crate) fn flush_session(&mut self, session_id: i64) -> Vec<AgentStreamEvent> {
        self.sessions
            .remove(&session_id)
            .map(|state| state.pending.into_iter().map(|entry| entry.event).collect())
            .unwrap_or_default()
    }

    pub(crate) fn clear_session(&mut self, session_id: i64) {
        self.sessions.remove(&session_id);
    }

    pub(crate) fn next_due_deadline(&self) -> Option<Instant> {
        self.sessions
            .values()
            .flat_map(|state| state.pending.iter().map(|entry| entry.due_at))
            .min()
    }

    pub(crate) fn due_sessions(&self, now: Instant) -> Vec<i64> {
        let mut ids: Vec<i64> = self
            .sessions
            .iter()
            .filter(|(_, state)| state.pending.iter().any(|entry| entry.due_at <= now))
            .map(|(&session_id, _)| session_id)
            .collect();
        ids.sort_unstable();
        ids
    }

    pub(crate) fn flush_due_for_session(
        &mut self,
        session_id: i64,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let Some(state) = self.sessions.get_mut(&session_id) else {
            return Vec::new();
        };
        let pending = std::mem::take(&mut state.pending);
        let mut flushed = Vec::new();
        for entry in pending {
            if entry.due_at <= now {
                state.last_emit_at.insert(entry.key, now);
                flushed.push(entry.event);
            } else {
                state.pending.push(entry);
            }
        }
        flushed
    }

    #[cfg(test)]
    pub(crate) fn flush_due(&mut self, now: Instant) -> Vec<(i64, Vec<AgentStreamEvent>)> {
        self.due_sessions(now)
            .into_iter()
            .map(|session_id| {
                let events = self.flush_due_for_session(session_id, now);
                (session_id, events)
            })
            .filter(|(_, events)| !events.is_empty())
            .collect()
    }
}

fn throttle_key(event: &AgentStreamEvent) -> Option<ThrottleKey> {
    match event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::AssistantMessage {
                    message_id: Some(message_id),
                    subagent_id,
                    ..
                },
            ..
        } => Some(ThrottleKey::Assistant {
            message_id: message_id.clone(),
            subagent_id: subagent_id.clone(),
        }),
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::Reasoning {
                    duration_ms: None,
                    subagent_id,
                    ..
                },
            ..
        } => Some(ThrottleKey::Reasoning {
            subagent_id: subagent_id.clone(),
        }),
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::AssistantMessage,
            message_id: Some(message_id),
            subagent_id,
            ..
        }) => Some(ThrottleKey::Assistant {
            message_id: message_id.clone(),
            subagent_id: subagent_id.clone(),
        }),
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::Reasoning,
            duration_ms: None,
            subagent_id,
            ..
        }) => Some(ThrottleKey::Reasoning {
            subagent_id: subagent_id.clone(),
        }),
        _ => None,
    }
}

fn merge_or_replace_pending(
    entry: &mut PendingThrottleEntry,
    incoming: AgentStreamEvent,
) -> Option<AgentStreamEvent> {
    match (&mut entry.event, incoming) {
        (AgentStreamEvent::TimelineDelta(prev), AgentStreamEvent::TimelineDelta(next)) => {
            let expected_base = prev.base_utf16_len + prev.delta.encode_utf16().count();
            if next.base_utf16_len == expected_base {
                prev.delta.push_str(&next.delta);
                if next.duration_ms.is_some() {
                    prev.duration_ms = next.duration_ms;
                }
                None
            } else {
                Some(std::mem::replace(
                    &mut entry.event,
                    AgentStreamEvent::TimelineDelta(next),
                ))
            }
        }
        (AgentStreamEvent::Timeline { .. }, next @ AgentStreamEvent::Timeline { .. }) => {
            entry.event = next;
            None
        }
        (slot, next) => Some(std::mem::replace(slot, next)),
    }
}

fn flush_all_pending(state: &mut SessionThrottleState, now: Instant) -> Vec<AgentStreamEvent> {
    state
        .pending
        .drain(..)
        .map(|entry| {
            state.last_emit_at.insert(entry.key, now);
            entry.event
        })
        .collect()
}

fn flush_other_pending(
    state: &mut SessionThrottleState,
    active_key: &ThrottleKey,
    now: Instant,
) -> Vec<AgentStreamEvent> {
    if state.pending.iter().all(|entry| &entry.key == active_key) {
        return Vec::new();
    }
    let pending = std::mem::take(&mut state.pending);
    let mut flushed = Vec::with_capacity(pending.len());
    for entry in pending {
        if &entry.key == active_key {
            state.pending.push(entry);
        } else {
            state.last_emit_at.insert(entry.key, now);
            flushed.push(entry.event);
        }
    }
    flushed
}

#[cfg(test)]
#[path = "stream_delta_throttle_tests.rs"]
mod tests;
