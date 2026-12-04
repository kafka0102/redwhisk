use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OriginalSessionUnavailableReason {
    TuiResumeNotSupported,
    MissingSessionId,
    WorkspaceMissingUnsupportedAgent,
    ProjectDirMissing,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOriginalAgentSessionInput {
    pub project_id: i64,
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOriginalAgentSessionResult {
    pub terminal_session_id: i64,
    pub name: String,
    pub working_dir: String,
    pub launch_command: String,
    pub used_fallback_dir: bool,
}
