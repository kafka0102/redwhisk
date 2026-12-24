use serde_json::{json, Value};

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowRunRecord,
    WorkflowRunStatus,
};

use super::effects::{
    EngineEffect, EngineError, EngineErrorKind, EngineState, GateBlockingItem, RunEventDraft,
    MAX_SUBWORKFLOW_DEPTH,
};
use super::init::resolve_member_and_profile;

pub(super) fn ensure_run_status(
    run: &WorkflowRunRecord,
    allowed: &[WorkflowRunStatus],
) -> Result<(), EngineError> {
    if allowed.contains(&run.status) {
        Ok(())
    } else {
        Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowInvalidRunState",
            "Workflow run is not in a valid state for this action.",
        ))
    }
}

pub(super) fn ensure_node_parked(node: &WorkflowRunNodeRecord) -> Result<(), EngineError> {
    if matches!(
        node.status,
        WorkflowRunNodeStatus::WaitingApproval | WorkflowRunNodeStatus::Failed
    ) {
        Ok(())
    } else {
        Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowGateNotPending",
            "Workflow node is not waiting for approval or failed.",
        ))
    }
}

pub(super) fn find_node_index(
    nodes: &[WorkflowRunNodeRecord],
    node_id: &str,
) -> Result<usize, EngineError> {
    nodes
        .iter()
        .position(|n| n.node_id == node_id)
        .ok_or_else(|| {
            EngineError::new(
                EngineErrorKind::NotFound,
                "workflowNodeNotFound",
                format!("Node '{node_id}' not found."),
            )
        })
}

pub(super) fn park_waiting(
    state: &mut EngineState,
    idx: usize,
    waiting_reason: &str,
    payload: Value,
    now_ms: i64,
    events: &mut Vec<RunEventDraft>,
) {
    let n = &mut state.nodes[idx];
    n.status = WorkflowRunNodeStatus::WaitingApproval;
    n.waiting_reason = Some(waiting_reason.to_string());
    n.updated_at = now_ms;
    state.run.status = WorkflowRunStatus::WaitingApproval;
    state.run.active_node_id = Some(n.node_id.clone());
    state.run.updated_at = now_ms;
    events.push(RunEventDraft::sanitized(
        &state.run,
        Some(n.node_id.clone()),
        WorkflowRunEventType::GateWaiting,
        n.attempt,
        n.rework_count,
        payload,
        now_ms,
    ));
}

pub(super) fn fail_node_and_run(
    state: &mut EngineState,
    idx: usize,
    reason: &str,
    summary: Option<String>,
    payload: Value,
    now_ms: i64,
    events: &mut Vec<RunEventDraft>,
) {
    let n = &mut state.nodes[idx];
    n.status = WorkflowRunNodeStatus::Failed;
    n.waiting_reason = Some(reason.to_string());
    n.summary = summary;
    n.finished_at = Some(now_ms);
    n.updated_at = now_ms;
    state.run.status = WorkflowRunStatus::Failed;
    state.run.active_node_id = Some(n.node_id.clone());
    state.run.updated_at = now_ms;
    events.push(RunEventDraft::sanitized(
        &state.run,
        Some(n.node_id.clone()),
        WorkflowRunEventType::NodeFailed,
        n.attempt,
        n.rework_count,
        payload,
        now_ms,
    ));
}

pub(super) fn advance_or_complete(
    state: &mut EngineState,
    now_ms: i64,
    effects: &mut Vec<EngineEffect>,
    events: &mut Vec<RunEventDraft>,
) {
    if let Some(next_idx) = state.nodes.iter().position(|n| {
        matches!(
            n.status,
            WorkflowRunNodeStatus::Pending | WorkflowRunNodeStatus::Stale
        )
    }) {
        dispatch_node(
            state,
            next_idx,
            now_ms,
            None,
            None,
            Vec::new(),
            effects,
            events,
        );
        return;
    }
    state.run.status = WorkflowRunStatus::Completed;
    state.run.active_node_id = None;
    state.run.finished_at = Some(now_ms);
    state.run.updated_at = now_ms;
    events.push(RunEventDraft::sanitized(
        &state.run,
        None,
        WorkflowRunEventType::RunFinished,
        0,
        0,
        json!({ "status": "completed", "revision": state.run.revision }),
        now_ms,
    ));
    if state.run.parent_run_id.is_none() {
        effects.push(EngineEffect::AdvanceIssueToReview {
            run_id: state.run.id,
            issue_id: state.run.issue_id,
        });
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn dispatch_node(
    state: &mut EngineState,
    idx: usize,
    now_ms: i64,
    gate_reason: Option<String>,
    rework_source_summary: Option<String>,
    blocking: Vec<GateBlockingItem>,
    effects: &mut Vec<EngineEffect>,
    events: &mut Vec<RunEventDraft>,
) {
    let cfg = state
        .run
        .snapshot
        .execution
        .workflow
        .nodes
        .iter()
        .find(|c| c.id == state.nodes[idx].node_id)
        .expect("node config exists in frozen snapshot")
        .clone();
    let (agent_profile_id, model, _, _) = resolve_member_and_profile(&state.run.snapshot, &cfg);
    let node = &mut state.nodes[idx];
    node.attempt += 1;
    node.session_id = None;
    node.gate_decision = None;
    node.gate_reason = gate_reason.clone();
    node.summary = None;
    node.gate_result = None;
    node.waiting_reason = None;
    node.started_at = Some(now_ms);
    node.finished_at = None;
    node.updated_at = now_ms;
    state.run.active_node_id = Some(node.node_id.clone());
    state.run.updated_at = now_ms;
    state.run.finished_at = None;

    match node.node_type {
        WorkflowNodeType::Interactive | WorkflowNodeType::Agent => {
            let is_agent = node.node_type == WorkflowNodeType::Agent;
            node.status = WorkflowRunNodeStatus::Running;
            state.run.status = WorkflowRunStatus::Running;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::NodeStarted,
                node.attempt,
                node.rework_count,
                json!({ "nodeType": node.node_type.as_db_str(), "attempt": node.attempt }),
                now_ms,
            ));
            effects.push(EngineEffect::LaunchNodeSession {
                run_id: state.run.id,
                node_id: node.node_id.clone(),
                attempt: node.attempt,
                node_type: node.node_type,
                force_structured: is_agent,
                enable_gate_mcp: is_agent,
                workflow_run_node_id: format!(
                    "run:{}:node:{}:attempt:{}",
                    state.run.id, node.node_id, node.attempt
                ),
                team_member_id: cfg.team_member_id,
                agent_profile_id,
                model,
                instruction: cfg.instruction,
                gate_reason,
                rework_source_summary,
                blocking,
                report_mode: cfg.report_mode,
                workspace_path: state.run.workspace_path.clone(),
            });
        }
        WorkflowNodeType::Script => {
            node.status = WorkflowRunNodeStatus::Running;
            state.run.status = WorkflowRunStatus::Running;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::NodeStarted,
                node.attempt,
                node.rework_count,
                json!({ "nodeType": "script", "attempt": node.attempt }),
                now_ms,
            ));
            effects.push(EngineEffect::ExecuteScript {
                run_id: state.run.id,
                node_id: node.node_id.clone(),
                attempt: node.attempt,
                command: cfg.command,
                timeout_sec: cfg.timeout_sec,
                workspace_path: state.run.workspace_path.clone(),
            });
        }
        WorkflowNodeType::Approval => {
            park_waiting(
                state,
                idx,
                "approval_gate",
                json!({ "nodeType": "approval", "waitingReason": "approval_gate" }),
                now_ms,
                events,
            );
        }
        WorkflowNodeType::SubWorkflow => {
            let Some(sub_workflow_id) = cfg.sub_workflow_id.filter(|&id| id > 0) else {
                fail_node_and_run(
                    state,
                    idx,
                    "subworkflow_missing",
                    Some("Sub-workflow node has no valid target workflow.".to_string()),
                    json!({ "nodeType": "sub_workflow", "waitingReason": "subworkflow_missing" }),
                    now_ms,
                    events,
                );
                return;
            };
            let next_depth = state.run.nesting_depth + 1;
            if next_depth > MAX_SUBWORKFLOW_DEPTH {
                fail_node_and_run(
                    state,
                    idx,
                    "subworkflow_depth_exceeded",
                    Some(format!(
                        "Sub-workflow nesting depth {next_depth} exceeds maximum {MAX_SUBWORKFLOW_DEPTH}."
                    )),
                    json!({
                        "nodeType": "sub_workflow",
                        "waitingReason": "subworkflow_depth_exceeded",
                        "nestingDepth": next_depth,
                        "maxDepth": MAX_SUBWORKFLOW_DEPTH,
                    }),
                    now_ms,
                    events,
                );
                return;
            }
            node.status = WorkflowRunNodeStatus::Running;
            state.run.status = WorkflowRunStatus::Running;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::NodeStarted,
                node.attempt,
                node.rework_count,
                json!({
                    "nodeType": "sub_workflow",
                    "attempt": node.attempt,
                    "subWorkflowId": sub_workflow_id,
                    "nestingDepth": next_depth,
                }),
                now_ms,
            ));
            effects.push(EngineEffect::LaunchSubWorkflow {
                parent_run_id: state.run.id,
                parent_node_id: node.node_id.clone(),
                attempt: node.attempt,
                sub_workflow_id,
                nesting_depth: next_depth,
                workspace_path: state.run.workspace_path.clone(),
            });
        }
        WorkflowNodeType::ChildIssues => {
            node.status = WorkflowRunNodeStatus::WaitingChildren;
            state.run.status = WorkflowRunStatus::Running;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::NodeStarted,
                node.attempt,
                node.rework_count,
                json!({ "nodeType": "child_issues", "attempt": node.attempt }),
                now_ms,
            ));
            effects.push(EngineEffect::DispatchChildIssueStageBarrier {
                run_id: state.run.id,
                node_id: node.node_id.clone(),
                issue_id: state.run.issue_id,
                attempt: node.attempt,
            });
        }
    }
}

pub(super) fn push_close_session_effect(
    effects: &mut Vec<EngineEffect>,
    run_id: i64,
    node: &WorkflowRunNodeRecord,
) {
    if let Some(session_id) = node.session_id {
        effects.push(EngineEffect::CloseNodeSession {
            run_id,
            node_id: node.node_id.clone(),
            session_id,
        });
    }
}

pub(super) fn normalize_opt(raw: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = raw?.trim();
    (!trimmed.is_empty()).then(|| truncate_chars(trimmed, max_chars))
}

pub(super) fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}
