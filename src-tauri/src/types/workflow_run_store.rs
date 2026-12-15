use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};

use super::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
    WorkflowRunStatus, WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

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
    pub parent_run_id: Option<i64>,
    pub parent_node_id: Option<String>,
    pub nesting_depth: i64,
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
