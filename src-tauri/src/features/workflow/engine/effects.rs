use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunRecord,
};

use super::sanitize::sanitize_event_payload;

pub const MAX_SUBWORKFLOW_DEPTH: i64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineErrorKind {
    AlreadySubmitted,
    Validation,
    Conflict,
    NotFound,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineError {
    pub kind: EngineErrorKind,
    pub reason: &'static str,
    pub message: String,
}

impl EngineError {
    pub fn new(kind: EngineErrorKind, reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            reason,
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct EngineState {
    pub run: WorkflowRunRecord,
    pub nodes: Vec<WorkflowRunNodeRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineEffect {
    LaunchNodeSession {
        run_id: i64,
        node_id: String,
        attempt: i64,
        node_type: WorkflowNodeType,
        force_structured: bool,
        enable_gate_mcp: bool,
        workflow_run_node_id: String,
        team_member_id: Option<i64>,
        agent_profile_id: Option<i64>,
        model: Option<String>,
        instruction: String,
        gate_reason: Option<String>,
        rework_source_summary: Option<String>,
        blocking: Vec<GateBlockingItem>,
        report_mode: WorkflowReportMode,
        workspace_path: Option<String>,
    },
    ExecuteScript {
        run_id: i64,
        node_id: String,
        attempt: i64,
        command: String,
        timeout_sec: i64,
        workspace_path: Option<String>,
    },
    CloseNodeSession {
        run_id: i64,
        node_id: String,
        session_id: i64,
    },
    AdvanceIssueToReview {
        run_id: i64,
        issue_id: i64,
    },
    ReopenIssueToRunning {
        run_id: i64,
        issue_id: i64,
        revision: i64,
    },
    CancelActiveWork {
        run_id: i64,
        session_ids: Vec<i64>,
        script_node_ids: Vec<String>,
    },
    LaunchSubWorkflow {
        parent_run_id: i64,
        parent_node_id: String,
        attempt: i64,
        sub_workflow_id: i64,
        nesting_depth: i64,
        workspace_path: Option<String>,
    },
    DispatchChildIssueStageBarrier {
        run_id: i64,
        node_id: String,
        issue_id: i64,
        attempt: i64,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunEventDraft {
    pub run_id: i64,
    pub issue_id: i64,
    pub project_id: i64,
    pub node_id: Option<String>,
    pub event_type: WorkflowRunEventType,
    pub attempt: i64,
    pub rework_count: i64,
    pub payload: Value,
    pub created_at: i64,
}

impl RunEventDraft {
    pub fn sanitized(
        run: &WorkflowRunRecord,
        node_id: Option<String>,
        event_type: WorkflowRunEventType,
        attempt: i64,
        rework_count: i64,
        payload: Value,
        created_at: i64,
    ) -> Self {
        Self {
            run_id: run.id,
            issue_id: run.issue_id,
            project_id: run.project_id,
            node_id,
            event_type,
            attempt,
            rework_count,
            payload: sanitize_event_payload(payload),
            created_at,
        }
    }

    pub fn to_new_record(&self) -> NewWorkflowRunEventRecord {
        NewWorkflowRunEventRecord {
            run_id: self.run_id,
            issue_id: self.issue_id,
            project_id: self.project_id,
            node_id: self.node_id.clone(),
            event_type: self.event_type,
            attempt: self.attempt,
            rework_count: self.rework_count,
            payload: self.payload.clone(),
            created_at: self.created_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct EngineTransition {
    pub state: EngineState,
    pub effects: Vec<EngineEffect>,
    pub events: Vec<RunEventDraft>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateDecisionInput {
    Pass,
    Rework,
    Fail,
    Human,
}

impl GateDecisionInput {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pass => "pass",
            Self::Rework => "rework",
            Self::Fail => "fail",
            Self::Human => "human",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateFindingSeverity {
    Info,
    Warn,
    Error,
}

impl GateFindingSeverity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GateFinding {
    pub severity: GateFindingSeverity,
    pub title: String,
    pub evidence: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GateBlockingCategory {
    Correctness,
    Spec,
    TestQuality,
    Docs,
    Evidence,
    Other,
}

impl GateBlockingCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Correctness => "correctness",
            Self::Spec => "spec",
            Self::TestQuality => "test_quality",
            Self::Docs => "docs",
            Self::Evidence => "evidence",
            Self::Other => "other",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "correctness" => Some(Self::Correctness),
            "spec" => Some(Self::Spec),
            "test_quality" => Some(Self::TestQuality),
            "docs" => Some(Self::Docs),
            "evidence" => Some(Self::Evidence),
            "other" => Some(Self::Other),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateBlockingItem {
    pub category: GateBlockingCategory,
    pub location: String,
    pub blocking: bool,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix_requirement: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmitGateResultInput {
    pub node_id: String,
    pub attempt: i64,
    pub decision: GateDecisionInput,
    pub summary: String,
    pub action_required: Option<String>,
    pub artifacts: Vec<String>,
    pub findings: Vec<GateFinding>,
    pub blocking: Vec<GateBlockingItem>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HumanGateAction {
    Approve {
        node_id: String,
        reason: Option<String>,
    },
    Rerun {
        node_id: String,
        reason: Option<String>,
    },
    RejectTo {
        target_node_id: String,
        reason: Option<String>,
    },
}
