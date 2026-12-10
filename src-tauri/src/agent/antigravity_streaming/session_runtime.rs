//! Antigravity ACP 会话运行时状态、事件回调与权限挂起管理。

use std::collections::HashMap;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::agent::acp_permission::{
    auto_allow_outcome, auto_allows, build_permission_request, decision_resolution,
    is_permission_request, outcome_for_decision, parse_options, permission_request_id,
    AcpPermissionOption,
};
use crate::agent::antigravity_streaming::catalog::AntigravityCatalog;
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::prompt::build_prompt_blocks;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::apply_catalog_notification;
use crate::agent::antigravity_streaming::subagent_watcher::{SubagentTracker, SubagentWatcher};
use crate::agent::antigravity_streaming::transient_retry::{
    prepare_parent_turn_cancel, spawn_prompt_waiter, RetryCoordinator, TransientTurnState,
};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, CLIENT_INITIATED_CLOSE_REASON,
};
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};

pub(super) const SESSION_PROMPT_METHOD: &str = "session/prompt";
const SESSION_CANCEL_METHOD: &str = "session/cancel";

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
    pub(super) transient: TransientTurnState,
    pub(super) pending_permissions: HashMap<String, PendingPermission>,
    pub(super) subagents: SubagentTracker,
}

pub(super) fn attach_transport_handlers(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    watcher: &Arc<SubagentWatcher>,
    retry: &Arc<RetryCoordinator>,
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
    let exit_watcher = Arc::clone(watcher);
    let exit_retry = Arc::clone(retry);
    transport.set_exit_handler(Arc::new(move |reason| {
        if reason == CLIENT_INITIATED_CLOSE_REASON {
            return;
        }
        exit_retry.notify_shutdown();
        exit_watcher.stop();
        let error = append_stderr_tail(
            format!("antigravity process exited: {reason}"),
            &exit_transport.stderr_tail(),
        );
        let (ended_subagents, turn_failed) = {
            let Ok(mut guard) = exit_state.lock() else {
                return;
            };
            guard.pending_permissions.clear();
            let ended_subagents = drain_ended_subagent_events(&mut guard);
            let turn_failed = guard.mapper.on_process_exit(error);
            (ended_subagents, turn_failed)
        };
        for event in ended_subagents {
            emit(&exit_config, event);
        }
        if let Some(event) = turn_failed {
            emit(&exit_config, event);
        }
    }));
}

pub(super) fn drain_ended_subagent_events(state: &mut SessionState) -> Vec<AgentStreamEvent> {
    state
        .subagents
        .drain_active()
        .into_iter()
        .map(|subagent_id| {
            state
                .mapper
                .subagent_roster_event(subagent_id, SubagentRosterStatus::Ended)
        })
        .collect()
}

pub(super) fn steer_active_turn_runtime(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    transport: &AntigravityStreamingTransport,
    watcher: &Arc<SubagentWatcher>,
    retry: &Arc<RetryCoordinator>,
    display_text: String,
    wire_text: String,
    attachments: Vec<AgentMessageAttachment>,
    images_supported: bool,
) -> Result<(), AgentSessionError> {
    {
        let guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        if !guard.mapper.is_turn_active() {
            return Err(AgentSessionError::NoSteerableTurn);
        }
    }

    let prompt = build_prompt_blocks(&wire_text, &attachments, images_supported)
        .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;

    let (local_turn_id, next_gen, pending) = {
        let mut guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        if !guard.mapper.is_turn_active() {
            return Err(AgentSessionError::NoSteerableTurn);
        }
        let local_turn_id = guard
            .mapper
            .current_turn_id()
            .ok_or(AgentSessionError::NoSteerableTurn)?;
        let session_id = guard.session_id.clone().ok_or_else(|| {
            AgentSessionError::SteerRejected("antigravity session missing sessionId".into())
        })?;
        let pending = transport
            .start_request(
                SESSION_PROMPT_METHOD,
                json!({ "sessionId": session_id, "prompt": prompt }),
            )
            .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;
        guard.transient.on_steer();
        retry.notify_superseded();
        let next_gen = guard.mapper.begin_steer();
        (local_turn_id, next_gen, pending)
    };

    emit(
        config,
        timeline_event(
            Some(local_turn_id.clone()),
            AgentTimelineItem::UserMessage {
                text: display_text,
                message_id: Some(format!("user-{local_turn_id}-steer-{next_gen}")),
            },
        ),
    );
    spawn_prompt_waiter(
        pending,
        Arc::clone(state),
        config.clone(),
        transport.clone(),
        Arc::clone(watcher),
        Arc::clone(retry),
        local_turn_id,
        next_gen,
    );
    Ok(())
}

pub(super) fn cancel_active_turn_runtime(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    transport: &AntigravityStreamingTransport,
    watcher: &SubagentWatcher,
    retry: &RetryCoordinator,
) -> Result<(), AgentSessionError> {
    let (
        parent_turn_active,
        backoff_cancel_event,
        session_id,
        active_children,
        roster_events,
        pending_senders,
    ) = {
        let mut guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        let parent_turn_active = guard.mapper.is_turn_active();
        let active_children = guard.subagents.drain_active_for_cancel(Instant::now());
        if !parent_turn_active && active_children.is_empty() {
            return Err(AgentSessionError::NoInterruptibleTurn);
        }
        let session_id = guard.session_id.clone().ok_or_else(|| {
            AgentSessionError::Protocol("antigravity session missing sessionId".into())
        })?;
        let roster_events = active_children
            .iter()
            .map(|id| {
                guard
                    .mapper
                    .subagent_roster_event(id.clone(), SubagentRosterStatus::Ended)
            })
            .collect::<Vec<_>>();
        let pending_senders: Vec<(String, mpsc::Sender<Value>)> = guard
            .pending_permissions
            .drain()
            .map(|(id, pending)| (id, pending.sender))
            .collect();
        let backoff_cancel_event = if parent_turn_active {
            watcher.update_active_count(0);
            prepare_parent_turn_cancel(&mut guard, retry)
        } else {
            watcher.notify_cancel_without_parent();
            None
        };
        (
            parent_turn_active,
            backoff_cancel_event,
            session_id,
            active_children,
            roster_events,
            pending_senders,
        )
    };
    cancel_pending_permissions(config, pending_senders);
    let mut cancel_err: Option<AgentSessionError> = None;
    for child_id in &active_children {
        if let Err(err) = transport.notify(SESSION_CANCEL_METHOD, json!({ "sessionId": child_id }))
        {
            if cancel_err.is_none() {
                cancel_err = Some(AgentSessionError::from(err));
            }
        }
    }
    for event in roster_events {
        emit(config, event);
    }
    if let Some(event) = backoff_cancel_event {
        emit(config, event);
        watcher.notify_turn_finished();
        return match cancel_err {
            Some(err) => Err(err),
            None => Ok(()),
        };
    }
    if let Some(err) = cancel_err {
        return Err(err);
    }
    if parent_turn_active {
        transport
            .notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))
            .map_err(AgentSessionError::from)
    } else {
        emit(
            config,
            AgentStreamEvent::TurnCanceled {
                turn_id: None,
                reason: "canceled".to_string(),
            },
        );
        Ok(())
    }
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

pub(super) fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    method: &str,
    params: &Value,
) {
    let events = match state.lock() {
        Ok(mut guard) => {
            let is_child = params
                .get("sessionId")
                .and_then(Value::as_str)
                .is_some_and(|id| guard.mapper.is_child_session(id));
            guard
                .transient
                .observe_notification(is_child, method, params);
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
