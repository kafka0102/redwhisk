use serde_json::json;

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus,
};

use super::dispatch::{
    advance_or_complete, dispatch_node, ensure_node_parked, ensure_run_status, find_node_index,
    normalize_opt,
};
use super::effects::{
    EngineEffect, EngineError, EngineErrorKind, EngineState, EngineTransition, GateBlockingItem,
    HumanGateAction, RunEventDraft,
};
use super::rework::mark_nodes_stale;

struct CapturedRejectSource {
    node_id: String,
    attempt: i64,
    rework_count: i64,
    session_id: Option<i64>,
    gate_reason: Option<String>,
    summary: Option<String>,
    blocking: Vec<GateBlockingItem>,
    started_at: Option<i64>,
    finished_at: Option<i64>,
}

pub(super) fn apply_human_gate_decision_impl(
    mut state: EngineState,
    action: HumanGateAction,
    now_ms: i64,
) -> Result<EngineTransition, EngineError> {
    let mut effects = Vec::new();
    let mut events = Vec::new();
    match action {
        HumanGateAction::Approve { node_id, reason } => {
            ensure_run_status(
                &state.run,
                &[
                    WorkflowRunStatus::WaitingApproval,
                    WorkflowRunStatus::Failed,
                ],
            )?;
            let idx = find_node_index(&state.nodes, &node_id)?;
            ensure_node_parked(&state.nodes[idx])?;
            let reason_clean = normalize_opt(reason.as_deref(), 2000);
            let n = &mut state.nodes[idx];
            n.status = WorkflowRunNodeStatus::Succeeded;
            n.gate_decision = Some(WorkflowGateDecision::Approve);
            n.gate_reason = reason_clean.clone();
            n.waiting_reason = None;
            n.finished_at = Some(now_ms);
            n.updated_at = now_ms;
            state.run.status = WorkflowRunStatus::Running;
            state.run.updated_at = now_ms;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(n.node_id.clone()),
                WorkflowRunEventType::GateDecided,
                n.attempt,
                n.rework_count,
                json!({ "action": "approve", "reason": reason_clean }),
                now_ms,
            ));
            advance_or_complete(&mut state, now_ms, &mut effects, &mut events);
        }
        HumanGateAction::Rerun { node_id, reason } => {
            ensure_run_status(
                &state.run,
                &[
                    WorkflowRunStatus::WaitingApproval,
                    WorkflowRunStatus::Failed,
                ],
            )?;
            let idx = find_node_index(&state.nodes, &node_id)?;
            ensure_node_parked(&state.nodes[idx])?;
            let reason_clean = normalize_opt(reason.as_deref(), 2000);
            let target_idx = resolve_rerun_target(&state.nodes, idx)?;
            let target_order = state.nodes[target_idx].node_order;
            let current_order = state.nodes[idx].node_order;
            if target_idx != idx {
                mark_nodes_stale(
                    &mut state.nodes,
                    target_order,
                    Some(current_order),
                    false,
                    now_ms,
                );
            }
            let target_id = state.nodes[target_idx].node_id.clone();
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node_id),
                WorkflowRunEventType::GateDecided,
                state.nodes[idx].attempt,
                state.nodes[idx].rework_count,
                json!({ "action": "rerun", "targetNodeId": target_id, "reason": reason_clean }),
                now_ms,
            ));
            dispatch_node(
                &mut state,
                target_idx,
                now_ms,
                reason_clean,
                None,
                Vec::new(),
                &mut effects,
                &mut events,
            );
        }
        HumanGateAction::RejectTo {
            target_node_id,
            reason,
        } => {
            let from_completed = state.run.status == WorkflowRunStatus::Completed;
            if !from_completed {
                ensure_run_status(
                    &state.run,
                    &[
                        WorkflowRunStatus::WaitingApproval,
                        WorkflowRunStatus::Failed,
                    ],
                )?;
            }
            let target_idx = find_node_index(&state.nodes, &target_node_id)?;
            if state.nodes[target_idx].status == WorkflowRunNodeStatus::Skipped {
                return Err(EngineError::new(
                    EngineErrorKind::Validation,
                    "workflowRejectTargetInvalid",
                    "Cannot reject to a skipped workflow node.",
                ));
            }
            let source_idx = resolve_reject_source(&state, target_idx, from_completed)?;
            let reason_clean = normalize_opt(reason.as_deref(), 2000);
            let src_node = &state.nodes[source_idx];
            let blocking = if from_completed {
                Vec::new()
            } else {
                extract_blocking_items(src_node.gate_result.as_ref())
            };
            let captured = CapturedRejectSource {
                node_id: src_node.node_id.clone(),
                attempt: src_node.attempt.max(1),
                rework_count: src_node.rework_count,
                session_id: src_node.session_id,
                gate_reason: normalize_opt(src_node.gate_reason.as_deref(), 2000),
                summary: normalize_opt(src_node.summary.as_deref(), 2000),
                blocking,
                started_at: src_node.started_at,
                finished_at: src_node.finished_at,
            };
            let rework_reason = reason_clean
                .clone()
                .or_else(|| captured.gate_reason.clone())
                .or_else(|| captured.summary.clone());
            if from_completed {
                state.run.revision += 1;
                state.run.finished_at = None;
                state.run.directive_rounds_used = 0;
                state.run.last_directive_pair = None;
                state.run.consecutive_pair_rounds = 0;
                effects.push(EngineEffect::ReopenIssueToRunning {
                    run_id: state.run.id,
                    issue_id: state.run.issue_id,
                    revision: state.run.revision,
                });
            }
            let target_order = state.nodes[target_idx].node_order;
            mark_nodes_stale(&mut state.nodes, target_order, None, true, now_ms);
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(captured.node_id.clone()),
                WorkflowRunEventType::GateDecided,
                captured.attempt,
                captured.rework_count,
                json!({ "action": "reject_to", "targetNodeId": target_node_id, "reason": reason_clean, "fromReview": from_completed }),
                now_ms,
            ));
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(captured.node_id),
                WorkflowRunEventType::Rework,
                captured.attempt,
                captured.rework_count,
                json!({
                    "targetNodeId": target_node_id,
                    "reason": rework_reason,
                    "trigger": "human_reject",
                    "revision": state.run.revision,
                    "sourceSessionId": captured.session_id,
                    "sourceStartedAt": captured.started_at,
                    "sourceFinishedAt": captured.finished_at,
                }),
                now_ms,
            ));
            dispatch_node(
                &mut state,
                target_idx,
                now_ms,
                reason_clean,
                None,
                captured.blocking,
                &mut effects,
                &mut events,
            );
        }
    }
    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}

fn extract_blocking_items(gate_result: Option<&serde_json::Value>) -> Vec<GateBlockingItem> {
    let Some(raw) = gate_result.and_then(|value| value.get("blocking")) else {
        return Vec::new();
    };
    match serde_json::from_value::<Vec<GateBlockingItem>>(raw.clone()) {
        Ok(items) => items,
        Err(_) => Vec::new(),
    }
}

fn resolve_rerun_target(
    nodes: &[crate::types::workflow_run::WorkflowRunNodeRecord],
    idx: usize,
) -> Result<usize, EngineError> {
    if nodes[idx].node_type != WorkflowNodeType::Approval {
        return Ok(idx);
    }
    let current_order = nodes[idx].node_order;
    nodes
        .iter()
        .enumerate()
        .rev()
        .find(|(_, n)| {
            n.node_order < current_order
                && n.status != WorkflowRunNodeStatus::Skipped
                && n.node_type != WorkflowNodeType::Approval
        })
        .map(|(i, _)| i)
        .ok_or_else(|| {
            EngineError::new(
                EngineErrorKind::Validation,
                "workflowNodeNotRerunnable",
                "Approval node has no preceding executable node to rerun.",
            )
        })
}

fn resolve_reject_source(
    state: &EngineState,
    target_idx: usize,
    from_completed: bool,
) -> Result<usize, EngineError> {
    if from_completed {
        let src = state
            .nodes
            .iter()
            .enumerate()
            .rev()
            .find(|(_, n)| n.status != WorkflowRunNodeStatus::Skipped && n.attempt > 0)
            .map(|(i, _)| i)
            .unwrap_or(target_idx);
        return Ok(src);
    }
    let src = state
        .run
        .active_node_id
        .as_deref()
        .and_then(|id| state.nodes.iter().position(|n| n.node_id == id))
        .or_else(|| {
            state
                .nodes
                .iter()
                .position(|n| ensure_node_parked(n).is_ok())
        })
        .ok_or_else(|| {
            EngineError::new(
                EngineErrorKind::Conflict,
                "workflowGateNotPending",
                "No parked node found for reject action.",
            )
        })?;
    if state.nodes[target_idx].node_order >= state.nodes[src].node_order {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowRejectTargetInvalid",
            "In-flight reject target must be strictly upstream.",
        ));
    }
    Ok(src)
}
