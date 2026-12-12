use serde::{Deserialize, Serialize};

use crate::types::agent_session::{AgentSessionListItem, WorktreeOwner};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSessionKind {
    SingleExecution,
    Standalone,
    WorkflowNode,
    Subagent,
}

impl AgentSessionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SingleExecution => "single_execution",
            Self::Standalone => "standalone",
            Self::WorkflowNode => "workflow_node",
            Self::Subagent => "subagent",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "single_execution" => Some(Self::SingleExecution),
            "standalone" => Some(Self::Standalone),
            "workflow_node" => Some(Self::WorkflowNode),
            "subagent" => Some(Self::Subagent),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedWorktreeStatus {
    Active,
    Released,
    Cleaned,
}

impl ManagedWorktreeStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Released => "released",
            Self::Cleaned => "cleaned",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "active" => Some(Self::Active),
            "released" => Some(Self::Released),
            "cleaned" => Some(Self::Cleaned),
            _ => None,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListIssueAgentSessionsInput {
    pub project_id: i64,
    pub issue_id: i64,
    #[serde(default = "default_true")]
    pub include_closed: bool,
    #[serde(default)]
    pub include_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSharedWorktreeInfo {
    pub workspace_path: String,
    pub workspace_branch: String,
    pub target_branch: Option<String>,
    pub worktree_owner: WorktreeOwner,
    pub ref_count: i64,
    pub status: ManagedWorktreeStatus,
    pub active_session_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListIssueAgentSessionsResponse {
    pub sessions: Vec<AgentSessionListItem>,
    pub shared_worktree: Option<IssueSharedWorktreeInfo>,
}
