use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowExecutionSnapshot, WorkflowNodeType, WorkflowReportMode};

macro_rules! define_db_enum {
    ($name:ident { $($variant:ident => $lit:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name {
            $($variant,)+
        }

        impl $name {
            pub fn as_db_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $lit,)+
                }
            }

            pub fn from_db_str(value: &str) -> Option<Self> {
                match value {
                    $($lit => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

define_db_enum!(WorkflowRunStatus {
    Running => "running",
    WaitingApproval => "waiting_approval",
    Failed => "failed",
    Completed => "completed",
    Cancelled => "cancelled",
});

impl WorkflowRunStatus {
    pub fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::WaitingApproval | Self::Failed)
    }
}

define_db_enum!(WorkflowRunNodeStatus {
    Pending => "pending",
    Running => "running",
    WaitingApproval => "waiting_approval",
    Succeeded => "succeeded",
    Skipped => "skipped",
    Stale => "stale",
    Failed => "failed",
});

define_db_enum!(WorkflowGateDecision {
    Pass => "pass",
    Rework => "rework",
    Fail => "fail",
    Human => "human",
    Approve => "approve",
    Rerun => "rerun",
    Reject => "reject",
    Complete => "complete",
});

define_db_enum!(WorkflowRunEventType {
    RunStarted => "run_started",
    RunFinished => "run_finished",
    NodeStarted => "node_started",
    NodeSucceeded => "node_succeeded",
    NodeFailed => "node_failed",
    NodeSkipped => "node_skipped",
    GateWaiting => "gate_waiting",
    GateDecided => "gate_decided",
    Rework => "rework",
});

define_db_enum!(WorkflowWorkspaceMode {
    CurrentBranch => "current_branch",
    Worktree => "worktree",
});

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowNodeOverride {
    pub node_id: String,
    pub agent_profile_id: Option<i64>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowSnapshotPayload {
    pub execution: WorkflowExecutionSnapshot,
    pub overrides: Vec<WorkflowNodeOverride>,
    pub skipped_node_ids: Vec<String>,
    pub workspace_mode: WorkflowWorkspaceMode,
    pub target_branch: Option<String>,
    pub worktree_setup_command: Option<String>,
    pub source_context_summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowRunRecord {
    pub id: i64,
    pub project_id: i64,
    pub issue_id: i64,
    pub workflow_definition_id: Option<i64>,
    pub team_id: Option<i64>,
    pub workflow_name_snapshot: String,
    pub team_name_snapshot: String,
    pub snapshot: WorkflowSnapshotPayload,
    pub status: WorkflowRunStatus,
    pub revision: i64,
    pub active_node_id: Option<String>,
    pub anchor_session_id: Option<i64>,
    pub source_session_id: Option<i64>,
    pub workspace_mode: WorkflowWorkspaceMode,
    pub workspace_path: Option<String>,
    pub target_branch: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowRunNodeRecord {
    pub id: i64,
    pub run_id: i64,
    pub node_id: String,
    pub node_order: i64,
    pub name: String,
    pub node_type: WorkflowNodeType,
    pub status: WorkflowRunNodeStatus,
    pub attempt: i64,
    pub rework_count: i64,
    pub max_reworks: i64,
    pub reject_to_node_id: Option<String>,
    pub require_confirm_after: bool,
    pub report_mode: WorkflowReportMode,
    pub team_member_id: Option<i64>,
    pub member_name_snapshot: Option<String>,
    pub agent_type_snapshot: Option<AgentType>,
    pub session_id: Option<i64>,
    pub gate_decision: Option<WorkflowGateDecision>,
    pub gate_reason: Option<String>,
    pub summary: Option<String>,
    pub gate_result: Option<serde_json::Value>,
    pub skip_reason: Option<String>,
    pub waiting_reason: Option<String>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowRunDetail {
    pub run: WorkflowRunRecord,
    pub nodes: Vec<WorkflowRunNodeRecord>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowRunEventRecord {
    pub seq: i64,
    pub run_id: i64,
    pub issue_id: i64,
    pub project_id: i64,
    pub node_id: Option<String>,
    pub event_type: WorkflowRunEventType,
    pub attempt: i64,
    pub rework_count: i64,
    pub payload: serde_json::Value,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateWorkflowRunRecord {
    pub project_id: i64,
    pub issue_id: i64,
    pub workflow_definition_id: Option<i64>,
    pub team_id: Option<i64>,
    pub workflow_name_snapshot: String,
    pub team_name_snapshot: String,
    pub snapshot: WorkflowSnapshotPayload,
    pub status: WorkflowRunStatus,
    pub revision: i64,
    pub active_node_id: Option<String>,
    pub anchor_session_id: Option<i64>,
    pub source_session_id: Option<i64>,
    pub workspace_mode: WorkflowWorkspaceMode,
    pub workspace_path: Option<String>,
    pub target_branch: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewWorkflowRunNodeRecord {
    pub node_id: String,
    pub node_order: i64,
    pub name: String,
    pub node_type: WorkflowNodeType,
    pub status: WorkflowRunNodeStatus,
    pub attempt: i64,
    pub rework_count: i64,
    pub max_reworks: i64,
    pub reject_to_node_id: Option<String>,
    pub require_confirm_after: bool,
    pub report_mode: WorkflowReportMode,
    pub team_member_id: Option<i64>,
    pub member_name_snapshot: Option<String>,
    pub agent_type_snapshot: Option<AgentType>,
    pub session_id: Option<i64>,
    pub gate_decision: Option<WorkflowGateDecision>,
    pub gate_reason: Option<String>,
    pub summary: Option<String>,
    pub gate_result: Option<serde_json::Value>,
    pub skip_reason: Option<String>,
    pub waiting_reason: Option<String>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewWorkflowRunEventRecord {
    pub run_id: i64,
    pub issue_id: i64,
    pub project_id: i64,
    pub node_id: Option<String>,
    pub event_type: WorkflowRunEventType,
    pub attempt: i64,
    pub rework_count: i64,
    pub payload: serde_json::Value,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorkflowRunListFilter {
    pub project_id: Option<i64>,
    pub issue_id: Option<i64>,
    pub statuses: Option<Vec<WorkflowRunStatus>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowRunNodeUpdate {
    pub run_id: i64,
    pub node_id: String,
    pub status: WorkflowRunNodeStatus,
    pub attempt: i64,
    pub rework_count: i64,
    pub session_id: Option<i64>,
    pub gate_decision: Option<WorkflowGateDecision>,
    pub gate_reason: Option<String>,
    pub summary: Option<String>,
    pub gate_result: Option<serde_json::Value>,
    pub skip_reason: Option<String>,
    pub waiting_reason: Option<String>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    pub updated_at: i64,
}

impl WorkflowRunNodeUpdate {
    pub fn from_node(node: &WorkflowRunNodeRecord, updated_at: i64) -> Self {
        Self {
            run_id: node.run_id,
            node_id: node.node_id.clone(),
            status: node.status,
            attempt: node.attempt,
            rework_count: node.rework_count,
            session_id: node.session_id,
            gate_decision: node.gate_decision,
            gate_reason: node.gate_reason.clone(),
            summary: node.summary.clone(),
            gate_result: node.gate_result.clone(),
            skip_reason: node.skip_reason.clone(),
            waiting_reason: node.waiting_reason.clone(),
            started_at: node.started_at,
            finished_at: node.finished_at,
            updated_at,
        }
    }
}
