use serde_json::json;

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowSnapshotPayload,
};

use super::dispatch::{
    advance_or_complete, ensure_run_status, fail_node_and_run, find_node_index, normalize_opt,
    push_close_session_effect, truncate_chars,
};
use super::effects::{
    EngineEffect, EngineError, EngineErrorKind, EngineState, EngineTransition, HumanGateAction,
    RunEventDraft, SubmitGateResultInput,
};
use super::gate_submit::submit_gate_result_impl;
use super::human_gate::apply_human_gate_decision_impl;
use super::init::initialize_run_impl;
use super::rework::{apply_auto_rework, find_rework_target};
use super::subworkflow_barrier::{
    handle_child_barrier_resolved_impl, handle_subworkflow_finished_impl,
};
pub use super::subworkflow_barrier::{ChildBarrierResolvedInput, SubWorkflowFinishedInput};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InitializeRunInput {
    pub run_id: i64,
    pub project_id: i64,
    pub issue_id: i64,
    pub workflow_definition_id: Option<i64>,
    pub team_id: Option<i64>,
    pub snapshot: WorkflowSnapshotPayload,
    pub source_session_id: Option<i64>,
    pub workspace_path: Option<String>,
    pub parent_run_id: Option<i64>,
    pub parent_node_id: Option<String>,
    pub nesting_depth: i64,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompleteInteractiveNodeInput {
    pub node_id: String,
    pub summary: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScriptOutcome {
    Exited { exit_code: i32, output: String },
    TimedOut { output: String },
    SpawnError { message: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptFinishedInput {
    pub node_id: String,
    pub attempt: i64,
    pub outcome: ScriptOutcome,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentSessionEndKind {
    TurnCompleted,
    TurnFailed { message: Option<String> },
    TurnCanceled,
    ProcessExited { message: Option<String> },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSessionEndedInput {
    pub node_id: String,
    pub attempt: Option<i64>,
    pub kind: AgentSessionEndKind,
    pub fallback_summary: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CancelRunInput {
    pub reason: Option<String>,
    pub now_ms: i64,
}

pub fn initialize_run(input: InitializeRunInput) -> Result<EngineTransition, EngineError> {
    initialize_run_impl(input)
}

pub fn complete_interactive_node(
    mut state: EngineState,
    input: CompleteInteractiveNodeInput,
) -> Result<EngineTransition, EngineError> {
    ensure_run_status(&state.run, &[WorkflowRunStatus::Running])?;
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    let node = &mut state.nodes[idx];
    if node.node_type != WorkflowNodeType::Interactive {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotInteractive",
            "Only interactive nodes can be completed manually.",
        ));
    }
    if node.status != WorkflowRunNodeStatus::Running {
        return Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowNodeNotRunning",
            "Interactive node is not running.",
        ));
    }
    let summary = normalize_opt(input.summary.as_deref(), 4000);
    node.status = WorkflowRunNodeStatus::Succeeded;
    node.gate_decision = Some(WorkflowGateDecision::Complete);
    node.summary = summary.clone();
    node.finished_at = Some(input.now_ms);
    node.updated_at = input.now_ms;
    let mut events = vec![RunEventDraft::sanitized(
        &state.run,
        Some(node.node_id.clone()),
        WorkflowRunEventType::NodeSucceeded,
        node.attempt,
        node.rework_count,
        json!({ "nodeType": "interactive", "decision": "complete", "summary": summary }),
        input.now_ms,
    )];
    let mut effects = Vec::new();
    advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}

pub fn submit_gate_result(
    state: EngineState,
    input: SubmitGateResultInput,
) -> Result<EngineTransition, EngineError> {
    submit_gate_result_impl(state, input)
}

pub fn handle_script_finished(
    mut state: EngineState,
    input: ScriptFinishedInput,
) -> Result<EngineTransition, EngineError> {
    ensure_run_status(&state.run, &[WorkflowRunStatus::Running])?;
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    if state.nodes[idx].node_type != WorkflowNodeType::Script {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotScript",
            "Script result received for non-script node.",
        ));
    }
    if state.nodes[idx].status != WorkflowRunNodeStatus::Running
        || state.nodes[idx].attempt != input.attempt
    {
        return Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowNodeNotRunning",
            "Script node is not running for the specified attempt.",
        ));
    }
    let mut effects = Vec::new();
    let mut events = Vec::new();
    let raw_output = match &input.outcome {
        ScriptOutcome::Exited { output, .. } | ScriptOutcome::TimedOut { output } => {
            output.as_str()
        }
        ScriptOutcome::SpawnError { message } => message.as_str(),
    };
    let summary = truncate_chars(raw_output.trim(), 4000);
    match input.outcome {
        ScriptOutcome::Exited { exit_code: 0, .. } => {
            let n = &mut state.nodes[idx];
            n.status = WorkflowRunNodeStatus::Succeeded;
            n.summary = Some(summary.clone());
            n.waiting_reason = None;
            n.finished_at = Some(input.now_ms);
            n.updated_at = input.now_ms;
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(n.node_id.clone()),
                WorkflowRunEventType::NodeSucceeded,
                n.attempt,
                n.rework_count,
                json!({ "nodeType": "script", "exitCode": 0, "summary": summary }),
                input.now_ms,
            ));
            advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
        }
        ScriptOutcome::Exited { exit_code, .. } => {
            state.nodes[idx].summary = Some(summary.clone());
            state.nodes[idx].finished_at = Some(input.now_ms);
            state.nodes[idx].updated_at = input.now_ms;
            if find_rework_target(&state.nodes, idx).is_some() {
                state.nodes[idx].gate_decision = Some(WorkflowGateDecision::Rework);
                state.nodes[idx].gate_reason = Some(summary.clone());
                apply_auto_rework(
                    &mut state,
                    idx,
                    summary,
                    "script_nonzero_exit",
                    Some(exit_code),
                    Vec::new(),
                    input.now_ms,
                    &mut effects,
                    &mut events,
                );
            } else {
                let payload = json!({
                    "nodeType": "script",
                    "waitingReason": "script_nonzero_exit",
                    "exitCode": exit_code,
                    "summary": summary,
                });
                fail_node_and_run(
                    &mut state,
                    idx,
                    "script_nonzero_exit",
                    Some(summary),
                    payload,
                    input.now_ms,
                    &mut events,
                );
            }
        }
        ScriptOutcome::TimedOut { .. } => {
            let payload = json!({
                "nodeType": "script",
                "waitingReason": "script_timeout",
                "summary": summary,
            });
            fail_node_and_run(
                &mut state,
                idx,
                "script_timeout",
                Some(summary),
                payload,
                input.now_ms,
                &mut events,
            );
        }
        ScriptOutcome::SpawnError { .. } => {
            let payload = json!({
                "nodeType": "script",
                "waitingReason": "script_error",
                "summary": summary,
            });
            fail_node_and_run(
                &mut state,
                idx,
                "script_error",
                Some(summary),
                payload,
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

pub fn handle_agent_session_ended(
    mut state: EngineState,
    input: AgentSessionEndedInput,
) -> Result<EngineTransition, EngineError> {
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    let node = &state.nodes[idx];
    if state.run.status != WorkflowRunStatus::Running
        || node.status != WorkflowRunNodeStatus::Running
        || input.attempt.is_some_and(|a| a != node.attempt)
        || node.node_type == WorkflowNodeType::Interactive
    {
        return Ok(EngineTransition {
            state,
            effects: Vec::new(),
            events: Vec::new(),
        });
    }
    if node.node_type != WorkflowNodeType::Agent {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotAgent",
            "Session end event applies only to agent nodes.",
        ));
    }
    let (reason, msg) = match input.kind {
        AgentSessionEndKind::TurnCompleted => ("gate_result_missing", None),
        AgentSessionEndKind::TurnFailed { message } => ("agent_turn_failed", message),
        AgentSessionEndKind::TurnCanceled => ("agent_turn_canceled", None),
        AgentSessionEndKind::ProcessExited { message } => ("agent_process_exited", message),
    };
    let explicit_summary = normalize_opt(msg.as_deref(), 4000);
    let summary = explicit_summary.or_else(|| {
        input
            .fallback_summary
            .as_deref()
            .and_then(|raw| normalize_opt(Some(&super::sanitize::sanitize_text(raw)), 4000))
    });
    let mut effects = Vec::new();
    push_close_session_effect(&mut effects, state.run.id, &state.nodes[idx]);
    let payload = json!({ "nodeType": "agent", "waitingReason": reason, "summary": summary });
    let mut events = Vec::new();
    fail_node_and_run(
        &mut state,
        idx,
        reason,
        summary,
        payload,
        input.now_ms,
        &mut events,
    );
    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}

pub fn apply_human_gate_decision(
    state: EngineState,
    action: HumanGateAction,
    now_ms: i64,
) -> Result<EngineTransition, EngineError> {
    apply_human_gate_decision_impl(state, action, now_ms)
}

pub fn handle_subworkflow_finished(
    state: EngineState,
    input: SubWorkflowFinishedInput,
) -> Result<EngineTransition, EngineError> {
    handle_subworkflow_finished_impl(state, input)
}

pub fn handle_child_barrier_resolved(
    state: EngineState,
    input: ChildBarrierResolvedInput,
) -> Result<EngineTransition, EngineError> {
    handle_child_barrier_resolved_impl(state, input)
}

pub fn cancel_run(
    mut state: EngineState,
    input: CancelRunInput,
) -> Result<EngineTransition, EngineError> {
    if !state.run.status.is_active() {
        return Err(EngineError::new(
            EngineErrorKind::Conflict,
            "workflowRunAlreadyTerminal",
            "Workflow run is already in a terminal state.",
        ));
    }
    let mut session_ids = Vec::new();
    let mut script_node_ids = Vec::new();
    for node in &mut state.nodes {
        if matches!(
            node.status,
            WorkflowRunNodeStatus::Running | WorkflowRunNodeStatus::WaitingChildren
        ) {
            if let Some(sid) = node.session_id {
                session_ids.push(sid);
            }
            if node.node_type == WorkflowNodeType::Script {
                script_node_ids.push(node.node_id.clone());
            }
            node.finished_at = Some(input.now_ms);
            node.updated_at = input.now_ms;
        }
    }
    state.run.status = WorkflowRunStatus::Cancelled;
    state.run.active_node_id = None;
    state.run.finished_at = Some(input.now_ms);
    state.run.updated_at = input.now_ms;
    let reason = normalize_opt(input.reason.as_deref(), 2000);
    let events = vec![RunEventDraft::sanitized(
        &state.run,
        None,
        WorkflowRunEventType::RunFinished,
        0,
        0,
        json!({ "status": "cancelled", "reason": reason }),
        input.now_ms,
    )];
    let effects = vec![EngineEffect::CancelActiveWork {
        run_id: state.run.id,
        session_ids,
        script_node_ids,
    }];
    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}
