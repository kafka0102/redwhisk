//! Antigravity ACP 会话共享状态、`AcpFlushState` 适配与发射辅助。

use std::collections::HashMap;
use std::sync::Weak;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::agent::acp_session_flush::AcpFlushState;
use crate::agent::antigravity_streaming::catalog::AntigravityCatalog;
use crate::agent::antigravity_streaming::detached_continuation::{
    stream_events_indicate_parent_active_work, DetachedContinuationState,
};
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::idle_turn_reconcile::IdleTurnReconcileState;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_permission::PendingPermission;
use crate::agent::antigravity_streaming::subagent_watcher::{SubagentTracker, SubagentWatcher};
use crate::agent::antigravity_streaming::transient_retry::{RetryCoordinator, TransientTurnState};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::session_handle::{AgentSessionError, HibernatedRuntimeSnapshot};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[derive(Default)]
pub(super) struct SessionState {
    pub(super) session_id: Option<String>,
    pub(super) current_mode_id: Option<String>,
    pub(super) full_access_override: bool,
    pub(super) catalog: AntigravityCatalog,
    pub(super) mapper: AntigravityStreamMapper,
    pub(super) transient: TransientTurnState,
    pub(super) detached: DetachedContinuationState,
    pub(super) idle_reconcile: IdleTurnReconcileState,
    pub(super) pending_permissions: HashMap<String, PendingPermission>,
    pub(super) subagents: SubagentTracker,
    pub(super) watcher: Option<Weak<SubagentWatcher>>,
    pub(super) retry: Option<Weak<RetryCoordinator>>,
}

impl AcpFlushState for SessionState {
    fn flush_due_events(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let (events, next_due) = self.mapper.flush_due_at(now);
        if !self.mapper.is_turn_active() && stream_events_indicate_parent_active_work(&events) {
            if self.detached.record_activity(now) {
                if let Some(watcher) = self.watcher.as_ref().and_then(Weak::upgrade) {
                    watcher.set_detached_active(true);
                }
            }
        }
        (events, next_due)
    }

    fn flush_pending_events(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        self.mapper.flush_pending_at(now)
    }
}

pub(super) fn emit(config: &AntigravitySessionConfig, event: AgentStreamEvent) {
    #[cfg(test)]
    {
        if let Ok(mut log) = config.event_log.lock() {
            log.push(event.clone());
        }
    }
    config
        .broadcaster
        .emit_stream_event(config.project_id, config.session_id, event);
}

pub(super) fn prompt_failure_message(
    error: &AntigravityStreamingError,
    transport: &AntigravityStreamingTransport,
) -> String {
    match error {
        AntigravityStreamingError::Closed(_) => {
            append_stderr_tail(error.to_string(), &transport.stderr_tail())
        }
        _ => error.to_string(),
    }
}

pub(super) fn append_stderr_tail(message: String, stderr_tail: &str) -> String {
    let stderr = stderr_tail.trim();
    if stderr.is_empty() {
        message
    } else {
        format!("{message}\nstderr:\n{stderr}")
    }
}

pub(super) fn timeline_event(turn_id: Option<String>, item: AgentTimelineItem) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item,
        turn_id,
        seq: 0,
        timestamp: now_ms(),
    }
}

pub(super) fn canonical_cwd(cwd: &str) -> String {
    std::fs::canonicalize(cwd)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| cwd.trim().to_string())
}

pub(super) fn is_idle_for_hibernation(
    transport: &std::sync::Mutex<Option<AntigravityStreamingTransport>>,
    state: &std::sync::Mutex<SessionState>,
    retry: &RetryCoordinator,
) -> bool {
    !retry.is_sleeping()
        && transport.lock().is_ok_and(|guard| {
            guard
                .as_ref()
                .is_some_and(AntigravityStreamingTransport::has_no_pending_requests)
        })
        && state.lock().is_ok_and(|guard| {
            !guard.mapper.is_turn_active()
                && !guard.mapper.has_pending_question()
                && !guard.mapper.has_running_tool()
                && guard.pending_permissions.is_empty()
                && guard.subagents.active_count() == 0
                && !guard.detached.is_active()
        })
}

pub(super) fn hibernation_snapshot(
    state: &std::sync::Mutex<SessionState>,
) -> HibernatedRuntimeSnapshot {
    state
        .lock()
        .map(|guard| HibernatedRuntimeSnapshot {
            mode_id: guard.current_mode_id.clone(),
            model: guard.catalog.current_model_id.clone(),
            effort: guard.catalog.current_effort.clone(),
            last_known_cwd: None,
        })
        .unwrap_or_default()
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

impl From<AntigravityStreamingError> for AgentSessionError {
    fn from(error: AntigravityStreamingError) -> Self {
        match error {
            AntigravityStreamingError::BinaryNotFound(_)
            | AntigravityStreamingError::SpawnFailed(_)
            | AntigravityStreamingError::Closed(_) => {
                AgentSessionError::NotRunning(error.to_string())
            }
            AntigravityStreamingError::RequestTimeout { .. }
            | AntigravityStreamingError::ServerError { .. }
            | AntigravityStreamingError::MethodNotFound(_)
            | AntigravityStreamingError::Protocol(_)
            | AntigravityStreamingError::Serialize(_)
            | AntigravityStreamingError::Io(_) => AgentSessionError::Protocol(error.to_string()),
        }
    }
}
