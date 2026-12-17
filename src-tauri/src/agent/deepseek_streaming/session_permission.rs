//! DeepSeek 会话权限反向请求、通知桥接与 `AcpFlushState` 适配。

use std::collections::HashMap;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::agent::acp_permission::{
    auto_allow_outcome, auto_allows, build_permission_request, decision_resolution,
    is_permission_request, outcome_for_decision, parse_options, permission_request_id,
    AcpPermissionOption,
};
use crate::agent::acp_session_flush::{AcpFlushState, AcpSessionEmitter};
use crate::agent::deepseek_streaming::event_mapper::DeepSeekStreamMapper;
use crate::agent::deepseek_streaming::session::DeepSeekSessionConfig;
use crate::agent::deepseek_streaming::transport::DeepSeekStreamingError;
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

pub(super) struct PendingPermission {
    pub(super) sender: mpsc::Sender<Value>,
    pub(super) options: Vec<AcpPermissionOption>,
}

pub(super) struct SessionState {
    pub(super) session_id: Option<String>,
    pub(super) mapper: DeepSeekStreamMapper,
    pub(super) pending_permissions: HashMap<String, PendingPermission>,
}

impl AcpFlushState for SessionState {
    fn flush_due_events(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        self.mapper.flush_due_at(now)
    }

    fn flush_pending_events(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        self.mapper.flush_pending_at(now)
    }
}

pub(super) fn resolve_permission(
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    request_id: &str,
    decision: AgentPermissionDecision,
) -> Result<(), AgentSessionError> {
    let (sender, outcome) = {
        let mut state = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        let pending = state
            .pending_permissions
            .remove(request_id)
            .ok_or_else(|| {
                AgentSessionError::Protocol(format!("no pending permission request: {request_id}"))
            })?;
        match outcome_for_decision(decision, &pending.options) {
            Ok(outcome) => (pending.sender, outcome),
            Err(error) => {
                state
                    .pending_permissions
                    .insert(request_id.to_string(), pending);
                return Err(AgentSessionError::from(DeepSeekStreamingError::from(error)));
            }
        }
    };
    sender
        .send(outcome)
        .map_err(|_| AgentSessionError::Protocol("permission decision channel closed".into()))?;
    emitter.emit_event(AgentStreamEvent::PermissionResolved {
        request_id: request_id.to_string(),
        resolution: decision_resolution(decision).to_string(),
    });
    Ok(())
}

pub(super) fn handle_server_request(
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &DeepSeekSessionConfig,
    rpc_id: &Value,
    method: &str,
    params: &Value,
) -> Result<Value, DeepSeekStreamingError> {
    if !is_permission_request(method) {
        return Err(DeepSeekStreamingError::Protocol(format!(
            "unhandled ACP request: {method}"
        )));
    }
    emitter.run_and_emit(|guard| {
        let events = guard.mapper.flush_pending_at(Instant::now());
        (events, guard.mapper.next_flush_deadline())
    });

    let options = parse_options(params);
    if auto_allows(config.dangerous, config.mode_id.as_deref()) {
        return auto_allow_outcome(&options).map_err(DeepSeekStreamingError::from);
    }
    let request_id = permission_request_id(rpc_id);
    let turn_id = state
        .lock()
        .ok()
        .and_then(|guard| guard.mapper.current_turn_id());
    let request = build_permission_request(request_id.clone(), turn_id, params);
    let (sender, receiver) = mpsc::channel();
    {
        let mut guard = state
            .lock()
            .map_err(|_| DeepSeekStreamingError::Protocol("session lock poisoned".into()))?;
        guard
            .pending_permissions
            .insert(request_id, PendingPermission { sender, options });
    }
    emitter.emit_event(AgentStreamEvent::PermissionRequested { request });
    receiver
        .recv()
        .map_err(|_| DeepSeekStreamingError::Closed("permission decision channel closed".into()))
}

pub(super) fn handle_notification_with_emitter(
    emitter: &AcpSessionEmitter<SessionState>,
    method: &str,
    params: &Value,
) {
    emitter.run_and_emit(|guard| {
        let events = guard
            .mapper
            .on_notification_at(method, params, Instant::now());
        (events, guard.mapper.next_flush_deadline())
    });
}

#[cfg(test)]
pub(super) fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &DeepSeekSessionConfig,
    method: &str,
    params: &Value,
) {
    let events = match state.lock() {
        Ok(mut guard) => guard.mapper.on_notification(method, params),
        Err(_) => return,
    };
    for event in events {
        emit(config, event);
    }
}

pub(super) fn emit(config: &DeepSeekSessionConfig, event: AgentStreamEvent) {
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
        .unwrap_or_else(|_| cwd.to_string())
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
