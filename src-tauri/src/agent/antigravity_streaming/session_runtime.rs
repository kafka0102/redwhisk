//! Antigravity ACP 会话运行时状态、事件回调与权限挂起管理。

use std::collections::HashMap;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::agent::acp_permission::{
    auto_allow_outcome, auto_allows, build_permission_request, decision_resolution,
    is_permission_request, outcome_for_decision, parse_options, permission_request_id,
    AcpPermissionOption,
};
use crate::agent::antigravity_streaming::catalog::AntigravityCatalog;
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::apply_catalog_notification;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, CLIENT_INITIATED_CLOSE_REASON,
};
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

pub(super) struct PendingPermission {
    pub(super) sender: mpsc::Sender<Value>,
    pub(super) options: Vec<AcpPermissionOption>,
}

pub(super) struct SessionState {
    pub(super) session_id: Option<String>,
    pub(super) current_mode_id: Option<String>,
    pub(super) full_access_override: bool,
    pub(super) catalog: AntigravityCatalog,
    pub(super) mapper: AntigravityStreamMapper,
    pub(super) pending_permissions: HashMap<String, PendingPermission>,
}

pub(super) fn attach_transport_handlers(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
) {
    let notif_state = Arc::clone(state);
    let notif_config = config.clone();
    transport.set_notification_handler(Arc::new(move |method, params| {
        handle_notification(&notif_state, &notif_config, method, params);
    }));

    let req_state = Arc::clone(state);
    let req_config = config.clone();
    transport.set_request_handler(Arc::new(move |rpc_id, method, params| {
        handle_server_request(&req_state, &req_config, rpc_id, method, params)
    }));

    let exit_state = Arc::clone(state);
    let exit_config = config.clone();
    let exit_transport = transport.clone();
    transport.set_exit_handler(Arc::new(move |reason| {
        if reason == CLIENT_INITIATED_CLOSE_REASON {
            return;
        }
        let error = append_stderr_tail(
            format!("antigravity process exited: {reason}"),
            &exit_transport.stderr_tail(),
        );
        let event = {
            let Ok(mut guard) = exit_state.lock() else {
                return;
            };
            guard.pending_permissions.clear();
            guard.mapper.on_process_exit(error)
        };
        if let Some(event) = event {
            emit(&exit_config, event);
        }
    }));
}

pub(super) fn resolve_permission_request(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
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
    emit(
        config,
        AgentStreamEvent::PermissionResolved {
            request_id: request_id.to_string(),
            resolution: decision_resolution(decision).to_string(),
        },
    );
    Ok(())
}

pub(super) fn cancel_pending_permissions(
    config: &AntigravitySessionConfig,
    pending_senders: Vec<(String, mpsc::Sender<Value>)>,
) {
    let Ok(cancelled) = outcome_for_decision(AgentPermissionDecision::Cancel, &[]) else {
        return;
    };
    for (request_id, sender) in pending_senders {
        let _ = sender.send(cancelled.clone());
        emit(
            config,
            AgentStreamEvent::PermissionResolved {
                request_id,
                resolution: decision_resolution(AgentPermissionDecision::Cancel).to_string(),
            },
        );
    }
}

fn handle_server_request(
    state: &Arc<Mutex<SessionState>>,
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
    emit(config, AgentStreamEvent::PermissionRequested { request });
    receiver
        .recv()
        .map_err(|_| AntigravityStreamingError::Closed("permission decision channel closed".into()))
}

fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    method: &str,
    params: &Value,
) {
    let events = match state.lock() {
        Ok(mut guard) => {
            let mut events = guard.mapper.on_notification(method, params);
            let full_access = guard.full_access_override;
            let state_ref = &mut *guard;
            events.extend(apply_catalog_notification(
                state_ref.session_id.as_deref(),
                &mut state_ref.catalog,
                &mut state_ref.current_mode_id,
                full_access,
                method,
                params,
            ));
            events
        }
        Err(_) => return,
    };
    for event in events {
        emit(config, event);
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

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
