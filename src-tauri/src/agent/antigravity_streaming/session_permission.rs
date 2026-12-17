//! Antigravity ACP 权限请求挂起与决策写回。

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_permission::{
    auto_allow_outcome, auto_allows, build_permission_request, decision_resolution,
    is_permission_request, outcome_for_decision, parse_options, permission_request_id,
    AcpPermissionOption,
};
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_runtime::SessionState;
use crate::agent::antigravity_streaming::transport::AntigravityStreamingError;
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::AgentStreamEvent;

pub(super) struct PendingPermission {
    pub(super) sender: mpsc::Sender<Value>,
    pub(super) options: Vec<AcpPermissionOption>,
}

pub(super) fn resolve_permission_request(
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    request_id: &str,
    decision: AgentPermissionDecision,
) -> Result<(), AgentSessionError> {
    let (sender, outcome) = {
        let mut guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        let pending = guard
            .pending_permissions
            .remove(request_id)
            .ok_or_else(|| {
                AgentSessionError::Protocol(format!("no pending permission request: {request_id}"))
            })?;
        match outcome_for_decision(decision, &pending.options) {
            Ok(outcome) => (pending.sender, outcome),
            Err(error) => {
                guard
                    .pending_permissions
                    .insert(request_id.to_string(), pending);
                return Err(AgentSessionError::from(AntigravityStreamingError::from(
                    error,
                )));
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

pub(super) fn cancel_pending_permissions(
    emitter: &AcpSessionEmitter<SessionState>,
    pending_senders: Vec<(String, mpsc::Sender<Value>)>,
) {
    let Ok(cancelled) = outcome_for_decision(AgentPermissionDecision::Cancel, &[]) else {
        return;
    };
    for (request_id, sender) in pending_senders {
        let _ = sender.send(cancelled.clone());
        emitter.emit_event(AgentStreamEvent::PermissionResolved {
            request_id,
            resolution: decision_resolution(AgentPermissionDecision::Cancel).to_string(),
        });
    }
}

pub(super) fn handle_server_request(
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    rpc_id: &Value,
    method: &str,
    params: &Value,
) -> Result<Value, AntigravityStreamingError> {
    if !is_permission_request(method) {
        return Err(AntigravityStreamingError::MethodNotFound(format!(
            "Method not found: {method}"
        )));
    }
    emitter.run_and_emit(|guard| {
        let events = guard.mapper.flush_pending_at(Instant::now());
        (events, guard.mapper.next_flush_deadline())
    });

    let options = parse_options(params);
    let (should_auto_allow, turn_id) = {
        let guard = state
            .lock()
            .map_err(|_| AntigravityStreamingError::Protocol("session lock poisoned".into()))?;
        (
            auto_allows(config.dangerous, guard.current_mode_id.as_deref()),
            guard.mapper.current_turn_id(),
        )
    };
    if should_auto_allow {
        return auto_allow_outcome(&options).map_err(AntigravityStreamingError::from);
    }

    let request_id = permission_request_id(rpc_id);
    let request = build_permission_request(request_id.clone(), turn_id, params);
    let (sender, receiver) = mpsc::channel();
    {
        let mut guard = state
            .lock()
            .map_err(|_| AntigravityStreamingError::Protocol("session lock poisoned".into()))?;
        guard
            .pending_permissions
            .insert(request_id, PendingPermission { sender, options });
    }
    emitter.emit_event(AgentStreamEvent::PermissionRequested { request });
    receiver
        .recv()
        .map_err(|_| AntigravityStreamingError::Closed("permission decision channel closed".into()))
}
