//! Incremental text delta DTOs for `AgentStreamEvent::TimelineDelta`.

use serde::{Deserialize, Serialize};

/// Stream target kind for an incremental timeline delta.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTimelineDeltaKind {
    AssistantMessage,
    Reasoning,
}

/// Incremental UTF-16-indexed text delta appended to an active timeline entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTimelineDelta {
    pub kind: AgentTimelineDeltaKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
    pub delta: String,
    pub base_utf16_len: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}
