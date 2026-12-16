use std::collections::HashMap;
use std::time::{Duration, Instant};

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

#[derive(Debug, Default)]
struct SessionThrottleState {
    last_emit_at: HashMap<ThrottleKey, Instant>,
    pending: Vec<(ThrottleKey, AgentStreamEvent)>,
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

        let should_emit = match state.last_emit_at.get(&key) {
            Some(last) => now.saturating_duration_since(*last) >= self.interval,
            None => true,
        };
        if should_emit {
            state.pending.retain(|(pending_key, _)| pending_key != &key);
            state.last_emit_at.insert(key, now);
            out.push(event);
        } else if let Some((_, pending_event)) = state
            .pending
            .iter_mut()
            .find(|(pending_key, _)| pending_key == &key)
        {
            *pending_event = event;
        } else {
            state.pending.push((key, event));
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
            .map(|state| state.pending.into_iter().map(|(_, event)| event).collect())
            .unwrap_or_default()
    }

    pub(crate) fn clear_session(&mut self, session_id: i64) {
        self.sessions.remove(&session_id);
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
        _ => None,
    }
}

fn flush_all_pending(state: &mut SessionThrottleState, now: Instant) -> Vec<AgentStreamEvent> {
    state
        .pending
        .drain(..)
        .map(|(key, event)| {
            state.last_emit_at.insert(key, now);
            event
        })
        .collect()
}

fn flush_other_pending(
    state: &mut SessionThrottleState,
    active_key: &ThrottleKey,
    now: Instant,
) -> Vec<AgentStreamEvent> {
    if state.pending.iter().all(|(key, _)| key == active_key) {
        return Vec::new();
    }
    let pending = std::mem::take(&mut state.pending);
    let mut flushed = Vec::with_capacity(pending.len());
    for (key, event) in pending {
        if &key == active_key {
            state.pending.push((key, event));
        } else {
            state.last_emit_at.insert(key, now);
            flushed.push(event);
        }
    }
    flushed
}

#[cfg(test)]
#[path = "stream_delta_throttle_tests.rs"]
mod tests;
