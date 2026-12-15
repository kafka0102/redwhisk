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

#[derive(Clone, Default)]
pub struct ToolCallCounter {
    sessions: Arc<Mutex<HashMap<i64, SessionToolCounts>>>,
}

impl ToolCallCounter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_stream_event(&self, session_id: i64, event: &AgentStreamEvent) {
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
        if matches!(status, ToolCallStatus::Running) || key.is_some() {
            self.record_tool_started(session_id, key);
        }
        if !matches!(status, ToolCallStatus::Running) {
            self.record_tool_completed(session_id, key, is_failed);
        }
    }

    pub fn record_tool_started(&self, session_id: i64, call_id: Option<&str>) {
        let Ok(mut guard) = self.sessions.lock() else {
            return;
        };
        let entry = guard.entry(session_id).or_default();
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

    pub fn record_tool_completed(&self, session_id: i64, call_id: Option<&str>, is_error: bool) {
        let Ok(mut guard) = self.sessions.lock() else {
            return;
        };
        let entry = guard.entry(session_id).or_default();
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

    pub fn snapshot(&self, session_id: i64) -> ToolCallSnapshot {
        let Ok(guard) = self.sessions.lock() else {
            return ToolCallSnapshot::default();
        };
        guard
            .get(&session_id)
            .map(|c| ToolCallSnapshot {
                total: c.total,
                failed: c.failed,
            })
            .unwrap_or_default()
    }

    pub fn clear_session(&self, session_id: i64) {
        if let Ok(mut guard) = self.sessions.lock() {
            guard.remove(&session_id);
        }
    }
}
