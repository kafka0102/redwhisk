use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, ToolCallStatus};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ToolCallSnapshot {
    pub total: i64,
    pub failed: i64,
}

#[derive(Debug, Default)]
struct SessionToolCounts {
    seen_call_ids: HashSet<String>,
    failed_call_ids: HashSet<String>,
    total: i64,
    failed: i64,
}

#[derive(Debug, Default)]
struct ToolCallCounterState {
    tracked_sessions: HashSet<i64>,
    sessions: HashMap<i64, SessionToolCounts>,
}

#[derive(Clone, Default)]
pub struct ToolCallCounter {
    state: Arc<Mutex<ToolCallCounterState>>,
}

impl ToolCallCounter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn track_session(&self, session_id: i64) {
        if let Ok(mut guard) = self.state.lock() {
            guard.tracked_sessions.insert(session_id);
        }
    }

    pub fn record_stream_event(&self, session_id: i64, event: &AgentStreamEvent) {
        self.record_stream_event_inner(session_id, event, false);
    }

    pub fn record_stream_event_if_tracked(&self, session_id: i64, event: &AgentStreamEvent) {
        self.record_stream_event_inner(session_id, event, true);
    }

    fn record_stream_event_inner(
        &self,
        session_id: i64,
        event: &AgentStreamEvent,
        require_tracked: bool,
    ) {
        let AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    call_id,
                    status,
                    error,
                    ..
                },
            ..
        } = event
        else {
            return;
        };
        let is_failed = matches!(status, ToolCallStatus::Failed)
            || (!matches!(status, ToolCallStatus::Running)
                && error.as_deref().is_some_and(|e| !e.trim().is_empty()));
        let key = (!call_id.trim().is_empty()).then(|| call_id.trim());
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        if require_tracked && !guard.tracked_sessions.contains(&session_id) {
            return;
        }
        let entry = guard.sessions.entry(session_id).or_default();
        if matches!(status, ToolCallStatus::Running) || key.is_some() {
            apply_tool_started(entry, key);
        }
        if !matches!(status, ToolCallStatus::Running) {
            apply_tool_completed(entry, key, is_failed);
        }
    }

    pub fn record_tool_started(&self, session_id: i64, call_id: Option<&str>) {
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        let entry = guard.sessions.entry(session_id).or_default();
        apply_tool_started(entry, call_id);
    }

    pub fn record_tool_completed(&self, session_id: i64, call_id: Option<&str>, is_error: bool) {
        let Ok(mut guard) = self.state.lock() else {
            return;
        };
        let entry = guard.sessions.entry(session_id).or_default();
        apply_tool_completed(entry, call_id, is_error);
    }

    pub fn snapshot(&self, session_id: i64) -> ToolCallSnapshot {
        let Ok(guard) = self.state.lock() else {
            return ToolCallSnapshot::default();
        };
        guard
            .sessions
            .get(&session_id)
            .map(|c| ToolCallSnapshot {
                total: c.total,
                failed: c.failed,
            })
            .unwrap_or_default()
    }

    pub fn clear_session(&self, session_id: i64) {
        if let Ok(mut guard) = self.state.lock() {
            guard.tracked_sessions.remove(&session_id);
            guard.sessions.remove(&session_id);
        }
    }

    #[cfg(test)]
    pub fn is_tracked(&self, session_id: i64) -> bool {
        self.state
            .lock()
            .map(|guard| guard.tracked_sessions.contains(&session_id))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub fn session_entry_count(&self) -> usize {
        self.state
            .lock()
            .map(|guard| guard.sessions.len())
            .unwrap_or(0)
    }
}

fn apply_tool_started(entry: &mut SessionToolCounts, call_id: Option<&str>) {
    match call_id.map(str::trim).filter(|id| !id.is_empty()) {
        Some(id) => {
            if entry.seen_call_ids.insert(id.to_string()) {
                entry.total += 1;
            }
        }
        None => {
            entry.total += 1;
        }
    }
}

fn apply_tool_completed(entry: &mut SessionToolCounts, call_id: Option<&str>, is_error: bool) {
    if let Some(id) = call_id.map(str::trim).filter(|id| !id.is_empty()) {
        if entry.seen_call_ids.insert(id.to_string()) {
            entry.total += 1;
        }
        if is_error && entry.failed_call_ids.insert(id.to_string()) {
            entry.failed += 1;
        }
    } else if is_error {
        entry.failed += 1;
    }
}
