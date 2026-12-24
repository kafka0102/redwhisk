use serde_json::{json, Value};

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus,
};

use super::dispatch::{
    advance_or_complete, fail_node_and_run, find_node_index, normalize_opt, park_waiting,
    push_close_session_effect,
};
use super::effects::{
    EngineError, EngineErrorKind, EngineState, EngineTransition, GateBlockingItem,
    GateDecisionInput, RunEventDraft, SubmitGateResultInput,
};
use super::rework::apply_auto_rework;

pub(super) fn submit_gate_result_impl(
    mut state: EngineState,
    input: SubmitGateResultInput,
) -> Result<EngineTransition, EngineError> {
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    if state.nodes[idx].node_type != WorkflowNodeType::Agent {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotAgent",
            "Gate results can only be submitted for agent nodes.",
        ));
    }
    if state.nodes[idx].attempt != input.attempt {
        return Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowGateAttemptMismatch",
            "Gate submission attempt does not match active node attempt.",
        ));
    }
    if state.nodes[idx].status != WorkflowRunNodeStatus::Running
        || state.run.status != WorkflowRunStatus::Running
    {
        return Err(EngineError::new(
            EngineErrorKind::AlreadySubmitted,
            "alreadySubmitted",
            "Gate result was already submitted for this node attempt.",
        ));
    }
    let summary = normalize_opt(Some(input.summary.as_str()), 4000).ok_or_else(|| {
        EngineError::new(
            EngineErrorKind::Validation,
            "gateSummaryRequired",
            "Gate summary is required.",
        )
    })?;
    let action_required = normalize_opt(input.action_required.as_deref(), 2000);
    if input.decision == GateDecisionInput::Human && action_required.is_none() {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "gateActionRequiredMissing",
            "actionRequired is required for human gate decisions.",
        ));
    }
    if input.artifacts.len() > 50 || input.findings.len() > 50 || input.blocking.len() > 50 {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "gateResultTooManyItems",
            "Gate artifacts, findings, and blocking items must each have at most 50 items.",
        ));
    }
    let blocking = normalize_blocking_items(input.blocking)?;
    if input.decision == GateDecisionInput::Rework && !blocking.iter().any(|item| item.blocking) {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "gateBlockingRequired",
            "At least one blocking item with blocking=true is required for rework decisions.",
        ));
    }
    let findings_json: Vec<Value> = input
        .findings
        .iter()
        .map(|f| json!({ "severity": f.severity.as_str(), "title": f.title, "evidence": f.evidence }))
        .collect();
    let gate_json = json!({
        "decision": input.decision.as_str(),
        "summary": summary,
        "actionRequired": action_required,
        "artifacts": input.artifacts,
        "findings": findings_json,
        "blocking": blocking,
    });
    let mut effects = Vec::new();
    push_close_session_effect(&mut effects, state.run.id, &state.nodes[idx]);
    state.nodes[idx].summary = Some(summary.clone());
    state.nodes[idx].gate_result = Some(gate_json.clone());
    state.nodes[idx].updated_at = input.now_ms;
    let mut events = Vec::new();
    match input.decision {
        GateDecisionInput::Pass => {
            state.nodes[idx].gate_decision = Some(WorkflowGateDecision::Pass);
            state.nodes[idx].finished_at = Some(input.now_ms);
            if state.nodes[idx].require_confirm_after {
                park_waiting(
                    &mut state,
                    idx,
                    "require_confirm_after",
                    gate_json,
                    input.now_ms,
                    &mut events,
                );
            } else {
                state.nodes[idx].status = WorkflowRunNodeStatus::Succeeded;
                state.nodes[idx].waiting_reason = None;
                let n = &state.nodes[idx];
                events.push(RunEventDraft::sanitized(
                    &state.run,
                    Some(n.node_id.clone()),
                    WorkflowRunEventType::NodeSucceeded,
                    n.attempt,
                    n.rework_count,
                    gate_json,
                    input.now_ms,
                ));
                advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
            }
        }
        GateDecisionInput::Rework => {
            state.nodes[idx].gate_decision = Some(WorkflowGateDecision::Rework);
            state.nodes[idx].gate_reason = Some(summary.clone());
            state.nodes[idx].finished_at = Some(input.now_ms);
            apply_auto_rework(
                &mut state,
                idx,
                summary,
                "agent_rework",
                None,
                blocking,
                input.now_ms,
                &mut effects,
                &mut events,
            );
        }
        GateDecisionInput::Human => {
            state.nodes[idx].gate_decision = Some(WorkflowGateDecision::Human);
            state.nodes[idx].gate_reason = action_required;
            state.nodes[idx].finished_at = Some(input.now_ms);
            park_waiting(
                &mut state,
                idx,
                "agent_human",
                gate_json,
                input.now_ms,
                &mut events,
            );
        }
        GateDecisionInput::Fail => {
            state.nodes[idx].gate_decision = Some(WorkflowGateDecision::Fail);
            state.nodes[idx].gate_reason = Some(summary.clone());
            fail_node_and_run(
                &mut state,
                idx,
                "agent_fail",
                Some(summary),
                gate_json,
                input.now_ms,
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

fn normalize_blocking_items(
    items: Vec<GateBlockingItem>,
) -> Result<Vec<GateBlockingItem>, EngineError> {
    items
        .into_iter()
        .map(|item| {
            let location = normalize_opt(Some(item.location.as_str()), 500).ok_or_else(|| {
                EngineError::new(
                    EngineErrorKind::Validation,
                    "gateBlockingRequired",
                    "Blocking item location must not be empty.",
                )
            })?;
            let message = normalize_opt(Some(item.message.as_str()), 2000).ok_or_else(|| {
                EngineError::new(
                    EngineErrorKind::Validation,
                    "gateBlockingRequired",
                    "Blocking item message must not be empty.",
                )
            })?;
            Ok(GateBlockingItem {
                category: item.category,
                location,
                blocking: item.blocking,
                message,
                fix_requirement: normalize_opt(item.fix_requirement.as_deref(), 2000),
            })
        })
        .collect()
}
