//! Lightweight control-channel routing for `agent-session-control-event`.
//!
//! Delivers high-frequency stream envelopes and their lightweight control
//! counterparts exclusively to `MAIN_WINDOW_LABEL`, while keeping
//! `agent-session-list-changed` as a global broadcast for secondary windows
//! such as `session-monitor`.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::types::agent_session_control::{
    AgentSessionControlEvent, AgentSessionControlEventEnvelope,
};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentStreamEventEnvelope};

/// Structured Agent event stream Tauri event name.
pub const AGENT_SESSION_STREAM_EVENT: &str = "agent-session-stream-event";
/// Lightweight Agent control channel Tauri event name.
pub const AGENT_SESSION_CONTROL_EVENT: &str = "agent-session-control-event";
/// Global session list refresh Tauri event name (broadcast to all windows).
pub const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentSessionListChangedPayload {
    pub(super) project_id: i64,
    pub(super) session_id: Option<i64>,
    pub(super) reason: &'static str,
}

/// Extract the lightweight control event variant if `event` belongs on the control channel.
pub(crate) fn extract_control_event(event: &AgentStreamEvent) -> Option<AgentSessionControlEvent> {
    match event {
        AgentStreamEvent::PermissionRequested { request } => {
            Some(AgentSessionControlEvent::PermissionRequested {
                request: request.clone(),
            })
        }
        AgentStreamEvent::PermissionResolved { request_id, .. } => {
            Some(AgentSessionControlEvent::PermissionResolved {
                request_id: request_id.clone(),
            })
        }
        AgentStreamEvent::TurnCompleted { turn_id, .. } => {
            Some(AgentSessionControlEvent::TurnCompleted {
                turn_id: turn_id.clone(),
            })
        }
        AgentStreamEvent::TurnFailed { turn_id, error, .. } => {
            Some(AgentSessionControlEvent::TurnFailed {
                turn_id: turn_id.clone(),
                error: error.clone(),
            })
        }
        _ => None,
    }
}

pub(crate) fn build_control_envelope(
    envelope: &AgentStreamEventEnvelope,
) -> Option<AgentSessionControlEventEnvelope> {
    let event = extract_control_event(&envelope.event)?;
    Some(AgentSessionControlEventEnvelope {
        project_id: envelope.project_id,
        session_id: envelope.session_id,
        seq: envelope.seq,
        epoch: envelope.epoch.clone(),
        event,
    })
}

/// Route a prepared stream envelope to `main`, emit its control counterpart to
/// `main` when applicable, and broadcast `agent-session-list-changed` globally
/// when `should_refresh_list` is true.
pub(crate) fn route_stream_broadcast_with<FStream, FControl, FList>(
    envelope: &AgentStreamEventEnvelope,
    should_refresh_list: bool,
    emit_stream_to: FStream,
    emit_control_to: FControl,
    emit_list_broadcast: FList,
) where
    FStream: FnOnce(&str, &str, &AgentStreamEventEnvelope),
    FControl: FnOnce(&str, &str, &AgentSessionControlEventEnvelope),
    FList: FnOnce(&str),
{
    emit_stream_to(
        crate::MAIN_WINDOW_LABEL,
        AGENT_SESSION_STREAM_EVENT,
        envelope,
    );
    if let Some(control) = build_control_envelope(envelope) {
        emit_control_to(
            crate::MAIN_WINDOW_LABEL,
            AGENT_SESSION_CONTROL_EVENT,
            &control,
        );
    }
    if should_refresh_list {
        emit_list_broadcast(AGENT_SESSION_LIST_CHANGED_EVENT);
    }
}

pub(super) fn emit_session_list_changed(
    app_handle: &AppHandle,
    payload: AgentSessionListChangedPayload,
) {
    let _ = app_handle.emit(AGENT_SESSION_LIST_CHANGED_EVENT, payload);
}

pub(super) fn emit_stream_and_control(
    app_handle: &AppHandle,
    envelope: &AgentStreamEventEnvelope,
    list_payload: Option<AgentSessionListChangedPayload>,
) {
    route_stream_broadcast_with(
        envelope,
        list_payload.is_some(),
        |target, event_name, payload| {
            let _ = app_handle.emit_to(target, event_name, payload);
        },
        |target, event_name, payload| {
            let _ = app_handle.emit_to(target, event_name, payload);
        },
        |event_name| {
            if let Some(payload) = list_payload {
                let _ = app_handle.emit(event_name, payload);
            }
        },
    );
}

#[cfg(test)]
#[path = "broadcaster_control_events_tests.rs"]
mod tests;
