use serde_json::json;

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::effects::{EngineState, EngineTransition, RunEventDraft};

#[derive(Debug, Clone, PartialEq)]
pub struct RecoveryPlan {
    pub updated_runs: Vec<EngineTransition>,
    pub preserved_run_ids: Vec<i64>,
}

pub fn recover_runs_on_startup(runs: Vec<EngineState>, now_ms: i64) -> RecoveryPlan {
    let mut updated_runs = Vec::new();
    let mut preserved_run_ids = Vec::new();

    for mut state in runs {
        if !state.run.status.is_active() {
            preserved_run_ids.push(state.run.id);
            continue;
        }
        let mut events = Vec::new();
        let mut failed_node_id = None;
        for node in &mut state.nodes {
            let interrupted = node.status == WorkflowRunNodeStatus::Running
                && matches!(
                    node.node_type,
                    WorkflowNodeType::Agent | WorkflowNodeType::Script
                );
            if !interrupted {
                continue;
            }
            node.status = WorkflowRunNodeStatus::Failed;
            node.waiting_reason = Some("app_restarted".to_string());
            node.finished_at = Some(now_ms);
            node.updated_at = now_ms;
            failed_node_id = Some(node.node_id.clone());
            events.push(RunEventDraft::sanitized(
                &state.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::NodeFailed,
                node.attempt,
                node.rework_count,
                json!({
                    "nodeType": node.node_type.as_db_str(),
                    "waitingReason": "app_restarted",
                }),
                now_ms,
            ));
        }
        if let Some(node_id) = failed_node_id {
            state.run.status = WorkflowRunStatus::Failed;
            state.run.active_node_id = Some(node_id);
            state.run.updated_at = now_ms;
            updated_runs.push(EngineTransition {
                state,
                effects: Vec::new(),
                events,
            });
        } else {
            preserved_run_ids.push(state.run.id);
        }
    }

    RecoveryPlan {
        updated_runs,
        preserved_run_ids,
    }
}
