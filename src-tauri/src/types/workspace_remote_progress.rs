use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceRemoteOperation {
    Pull,
    Push,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceRemoteProgressPhase {
    FetchingRemote,
    FastForwarding,
    IntegratingRemote,
    PushingRemote,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRemoteProgressEvent {
    pub project_id: i64,
    pub workspace_path: String,
    pub operation: WorkspaceRemoteOperation,
    pub phase: WorkspaceRemoteProgressPhase,
    pub steps: Vec<WorkspaceRemoteProgressPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}
