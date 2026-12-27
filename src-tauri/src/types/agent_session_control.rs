//! Lightweight control-channel event DTOs emitted to the main window.
//!
//! Only the four control events consumed by global attention and notification
//! hooks (`permission_requested`, `permission_resolved`, `turn_completed`,
//! `turn_failed`) are mirrored here so root-level listeners do not subscribe
//! to the full structured stream channel.

use serde::{Deserialize, Serialize};

use super::agent_session_stream::AgentPermissionRequest;

/// Lightweight control event payload carried by `agent-session-control-event`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum AgentSessionControlEvent {
    /// Tool or approval prompt requested by the agent.
    PermissionRequested { request: AgentPermissionRequest },
    /// Previously requested approval has been resolved.
    PermissionResolved { request_id: String },
    /// A turn completed normally.
    TurnCompleted { turn_id: Option<String> },
    /// A turn failed with an error message.
    TurnFailed {
        turn_id: Option<String>,
        error: String,
    },
}

/// Complete payload of `agent-session-control-event`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionControlEventEnvelope {
    pub project_id: i64,
    pub session_id: i64,
    pub seq: u64,
    pub epoch: String,
    pub event: AgentSessionControlEvent,
}
