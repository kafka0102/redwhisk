use serde_json::{json, Value};

use crate::features::workflow::gate_mcp::socket::DirectiveRerunWorkflowNodeArgs;
use crate::types::errors::CommandError;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction as ApiHumanGateAction, WorkflowRunNodeStatus,
    WorkflowRunStatus,
};

use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{load_run_detail, open_db, validation_err};

impl WorkflowEngineService<'_> {
    pub(super) fn rerun_workflow_node_from_directive(
        &self,
        run_id: i64,
        member_id: Option<i64>,
        args: DirectiveRerunWorkflowNodeArgs,
    ) -> Result<Value, CommandError> {
        let target_node_id = args.target_node_id.trim().to_string();
        if target_node_id.is_empty() {
            return Err(validation_err(
                "workflowNodeIdInvalid",
                "Target workflow node id must not be empty.",
            ));
        }

        let (prev_status, parked_node_id) = {
            let db = open_db(self.data_dir)?;
            let detail = load_run_detail(&db.connection, run_id)?;
            let team = &detail.run.snapshot.execution.team;
            if team.enable_leader && (member_id.is_none() || member_id != team.leader_member_id) {
                return Err(validation_err(
                    "workflowRerunRequiresLeader",
                    "Only the team leader can rerun a workflow node.",
                ));
            }
            let parked = detail
                .run
                .active_node_id
                .as_deref()
                .and_then(|id| {
                    detail.nodes.iter().find(|n| {
                        n.node_id == id
                            && matches!(
                                n.status,
                                WorkflowRunNodeStatus::WaitingApproval
                                    | WorkflowRunNodeStatus::Failed
                            )
                    })
                })
                .or_else(|| {
                    detail.nodes.iter().find(|n| {
                        matches!(
                            n.status,
                            WorkflowRunNodeStatus::WaitingApproval | WorkflowRunNodeStatus::Failed
                        )
                    })
                })
                .map(|n| n.node_id.clone());
            (detail.run.status, parked)
        };

        let (gate_input, reopened_from_review) = match prev_status {
            WorkflowRunStatus::Cancelled => {
                return Err(validation_err(
                    "workflowRunCancelled",
                    "Cannot rerun a cancelled workflow run.",
                ));
            }
            WorkflowRunStatus::Running => {
                return Err(validation_err(
                    "workflowInvalidRunState",
                    "Cannot rerun a workflow node while the run is already running.",
                ));
            }
            WorkflowRunStatus::Completed => (
                DecideWorkflowGateInput {
                    run_id,
                    action: ApiHumanGateAction::RejectTo,
                    node_id: None,
                    target_node_id: Some(target_node_id.clone()),
                    reason: args.reason,
                },
                true,
            ),
            WorkflowRunStatus::WaitingApproval | WorkflowRunStatus::Failed => {
                if parked_node_id.as_deref() == Some(target_node_id.as_str()) {
                    (
                        DecideWorkflowGateInput {
                            run_id,
                            action: ApiHumanGateAction::Rerun,
                            node_id: Some(target_node_id.clone()),
                            target_node_id: None,
                            reason: args.reason,
                        },
                        false,
                    )
                } else {
                    (
                        DecideWorkflowGateInput {
                            run_id,
                            action: ApiHumanGateAction::RejectTo,
                            node_id: None,
                            target_node_id: Some(target_node_id.clone()),
                            reason: args.reason,
                        },
                        false,
                    )
                }
            }
        };

        let updated = self.decide_workflow_gate(gate_input)?;
        Ok(json!({
            "runId": updated.run.id,
            "status": updated.run.status.as_db_str(),
            "revision": updated.run.revision,
            "activeNodeId": updated.run.active_node_id,
            "targetNodeId": target_node_id,
            "reopenedFromReview": reopened_from_review,
        }))
    }
}
