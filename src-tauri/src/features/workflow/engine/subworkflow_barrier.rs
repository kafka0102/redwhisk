use serde_json::json;

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::dispatch::{
    advance_or_complete, fail_node_and_run, find_node_index, normalize_opt, park_waiting,
};
use super::effects::{EngineError, EngineErrorKind, EngineState, EngineTransition, RunEventDraft};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubWorkflowFinishedInput {
    pub node_id: String,
    pub child_run_id: i64,
    pub child_status: WorkflowRunStatus,
    pub summary: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChildBarrierResolvedInput {
    pub node_id: String,
    pub attempt: i64,
    pub has_children: bool,
    pub total_children: usize,
    pub now_ms: i64,
}

pub(super) fn handle_subworkflow_finished_impl(
    mut state: EngineState,
    input: SubWorkflowFinishedInput,
) -> Result<EngineTransition, EngineError> {
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    let node = &state.nodes[idx];
    if state.run.status != WorkflowRunStatus::Running
        || node.status != WorkflowRunNodeStatus::Running
    {
        return Ok(EngineTransition {
            state,
            effects: Vec::new(),
            events: Vec::new(),
        });
    }
    if node.node_type != WorkflowNodeType::SubWorkflow {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotSubWorkflow",
            "Sub-workflow completion applies only to sub_workflow nodes.",
        ));
    }

    let summary = normalize_opt(input.summary.as_deref(), 4000);
    let mut effects = Vec::new();
    let mut events = vec![RunEventDraft::sanitized(
        &state.run,
        Some(node.node_id.clone()),
        WorkflowRunEventType::SubworkflowFinished,
        node.attempt,
        node.rework_count,
        json!({
            "childRunId": input.child_run_id,
            "status": input.child_status.as_db_str(),
            "summary": summary,
        }),
        input.now_ms,
    )];

    match input.child_status {
        WorkflowRunStatus::Completed => {
            state.nodes[idx].summary = summary.clone();
            state.nodes[idx].finished_at = Some(input.now_ms);
            state.nodes[idx].updated_at = input.now_ms;
            if state.nodes[idx].require_confirm_after {
                park_waiting(
                    &mut state,
                    idx,
                    "require_confirm_after",
                    json!({
                        "nodeType": "sub_workflow",
                        "childRunId": input.child_run_id,
                        "status": "completed",
                        "summary": summary,
                    }),
                    input.now_ms,
                    &mut events,
                );
            } else {
                let n = &mut state.nodes[idx];
                n.status = WorkflowRunNodeStatus::Succeeded;
                n.waiting_reason = None;
                events.push(RunEventDraft::sanitized(
                    &state.run,
                    Some(n.node_id.clone()),
                    WorkflowRunEventType::NodeSucceeded,
                    n.attempt,
                    n.rework_count,
                    json!({
                        "nodeType": "sub_workflow",
                        "childRunId": input.child_run_id,
                        "summary": summary,
                    }),
                    input.now_ms,
                ));
                advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
            }
        }
        WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled => {
            let reason = if input.child_status == WorkflowRunStatus::Cancelled {
                "subworkflow_cancelled"
            } else {
                "subworkflow_failed"
            };
            let payload = json!({
                "nodeType": "sub_workflow",
                "waitingReason": reason,
                "childRunId": input.child_run_id,
                "summary": summary,
            });
            fail_node_and_run(
                &mut state,
                idx,
                reason,
                summary,
                payload,
                input.now_ms,
                &mut events,
            );
        }
        _ => {}
    }

    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}

pub(super) fn handle_child_barrier_resolved_impl(
    mut state: EngineState,
    input: ChildBarrierResolvedInput,
) -> Result<EngineTransition, EngineError> {
    let idx = find_node_index(&state.nodes, &input.node_id)?;
    let node = &state.nodes[idx];
    if state.run.status != WorkflowRunStatus::Running
        || node.status != WorkflowRunNodeStatus::WaitingChildren
        || node.attempt != input.attempt
    {
        return Ok(EngineTransition {
            state,
            effects: Vec::new(),
            events: Vec::new(),
        });
    }
    if node.node_type != WorkflowNodeType::ChildIssues {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodeNotChildIssues",
            "Child barrier resolution applies only to child_issues nodes.",
        ));
    }

    let mut effects = Vec::new();
    let mut events = Vec::new();
    if input.has_children {
        events.push(RunEventDraft::sanitized(
            &state.run,
            Some(node.node_id.clone()),
            WorkflowRunEventType::ChildBarrierReleased,
            node.attempt,
            node.rework_count,
            json!({
                "nodeId": node.node_id,
                "totalChildren": input.total_children,
            }),
            input.now_ms,
        ));
    }

    let summary = if input.has_children {
        format!("Completed {} child issue(s).", input.total_children)
    } else {
        "No child issues to execute.".to_string()
    };
    state.nodes[idx].summary = Some(summary.clone());
    state.nodes[idx].finished_at = Some(input.now_ms);
    state.nodes[idx].updated_at = input.now_ms;

    if input.has_children && state.nodes[idx].require_confirm_after {
        park_waiting(
            &mut state,
            idx,
            "require_confirm_after",
            json!({
                "nodeType": "child_issues",
                "totalChildren": input.total_children,
                "summary": summary,
            }),
            input.now_ms,
            &mut events,
        );
    } else {
        let n = &mut state.nodes[idx];
        n.status = WorkflowRunNodeStatus::Succeeded;
        n.waiting_reason = None;
        events.push(RunEventDraft::sanitized(
            &state.run,
            Some(n.node_id.clone()),
            WorkflowRunEventType::NodeSucceeded,
            n.attempt,
            n.rework_count,
            json!({
                "nodeType": "child_issues",
                "totalChildren": input.total_children,
                "summary": summary,
            }),
            input.now_ms,
        ));
        advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
    }

    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}
