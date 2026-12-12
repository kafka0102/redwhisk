use serde::{Deserialize, Serialize};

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
