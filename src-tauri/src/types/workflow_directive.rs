use serde::{Deserialize, Serialize};

use crate::types::workflow::WorkflowNodeConfig;
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunEventRecord};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanRevisionStatus {
    PendingApproval,
    Applied,
    Rejected,
}

impl PlanRevisionStatus {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::PendingApproval => "pending_approval",
            Self::Applied => "applied",
            Self::Rejected => "rejected",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "pending_approval" => Some(Self::PendingApproval),
            "applied" => Some(Self::Applied),
            "rejected" => Some(Self::Rejected),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanRevisionOperation {
    InsertNode {
        #[serde(default, rename = "afterNodeId")]
        after_node_id: Option<String>,
        node: WorkflowNodeConfig,
    },
    SkipNode {
        #[serde(rename = "nodeId")]
        node_id: String,
        #[serde(default, rename = "skipReason")]
        skip_reason: Option<String>,
    },
    RebindMember {
        #[serde(rename = "nodeId")]
        node_id: String,
        #[serde(rename = "teamMemberId")]
        team_member_id: i64,
    },
    ReorderPending {
        #[serde(rename = "nodeIds")]
        node_ids: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanRevisionRecord {
    pub id: i64,
    pub run_id: i64,
    pub base_revision: i64,
    pub applied_revision: Option<i64>,
    pub proposed_by_member_id: Option<i64>,
    pub proposed_by_name: String,
    pub reason: String,
    pub operations: Vec<PlanRevisionOperation>,
    pub status: PlanRevisionStatus,
    pub decision_reason: Option<String>,
    pub created_at: i64,
    pub decided_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchWorkflowDirectiveInput {
    pub run_id: i64,
    #[serde(default)]
    pub target_member_id: Option<i64>,
    pub prompt: String,
    #[serde(default)]
    pub from_member_id: Option<i64>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchWorkflowDirectiveResponse {
    pub event: WorkflowRunEventRecord,
    pub session_id: i64,
    pub target_member_id: i64,
    pub target_member_name: String,
    pub origin: String,
    pub directive_rounds_used: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideWorkflowPlanRevisionInput {
    pub revision_id: i64,
    pub approve: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideWorkflowPlanRevisionResponse {
    pub revision: WorkflowPlanRevisionRecord,
    pub run: WorkflowRunDetail,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListWorkflowPlanRevisionsInput {
    pub run_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanRevisionListResponse {
    pub revisions: Vec<WorkflowPlanRevisionRecord>,
}
