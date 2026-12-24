use std::collections::{HashMap, HashSet};

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RunEvalRecommendation, RunEvalRecommendationKind, TelemetryOutcome,
    WorkflowRunNodeTelemetryRecord,
};
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunNodeStatus};

pub(super) fn build_recommendations(
    detail: &WorkflowRunDetail,
    telemetry: &[WorkflowRunNodeTelemetryRecord],
    has_circuit_breaker: bool,
) -> Vec<RunEvalRecommendation> {
    let mut recs = Vec::new();
    let mut seen_ids = HashSet::new();

    for node in &detail.nodes {
        let node_tel: Vec<_> = telemetry
            .iter()
            .filter(|t| t.node_id == node.node_id)
            .collect();
        let node_rework = node.rework_count > 0
            || node_tel.iter().any(|t| t.rework_triggered > 0)
            || node.waiting_reason.as_deref() == Some("rework_limit_exceeded");
        let max_failed_calls = node_tel
            .iter()
            .map(|t| t.tool_calls_failed)
            .max()
            .unwrap_or(0);
        let has_failure = node.status == WorkflowRunNodeStatus::Failed
            || node_tel
                .iter()
                .any(|t| t.outcome == TelemetryOutcome::Failed);

        if node_rework && node.max_reworks < 2 {
            let id = format!("rec:increase_max_reworks:{}", node.node_id);
            if seen_ids.insert(id.clone()) {
                recs.push(RunEvalRecommendation {
                    id,
                    kind: RunEvalRecommendationKind::IncreaseMaxReworks,
                    title: format!("Increase max_reworks on '{}'", node.name),
                    description: format!(
                        "Node '{}' triggered rework with max_reworks={}; raising template max_reworks to 2 prevents premature escalation.",
                        node.name, node.max_reworks
                    ),
                    target_node_id: Some(node.node_id.clone()),
                    target_team_id: None,
                    payload: serde_json::json!({ "maxReworks": 2 }),
                    applied: false,
                    applied_at: None,
                });
            }
        }

        if (max_failed_calls >= 3 || node_rework || has_failure)
            && node.node_type == WorkflowNodeType::Agent
        {
            if !node.require_confirm_after {
                let id = format!("rec:enable_require_confirm_after:{}", node.node_id);
                if seen_ids.insert(id.clone()) {
                    recs.push(RunEvalRecommendation {
                        id,
                        kind: RunEvalRecommendationKind::EnableRequireConfirmAfter,
                        title: format!("Require confirmation after '{}'", node.name),
                        description: format!(
                            "Node '{}' experienced high friction (failedCalls={max_failed_calls}, rework={node_rework}); enabling require_confirm_after adds a safety checkpoint.",
                            node.name
                        ),
                        target_node_id: Some(node.node_id.clone()),
                        target_team_id: None,
                        payload: serde_json::json!({ "requireConfirmAfter": true }),
                        applied: false,
                        applied_at: None,
                    });
                }
            }

            let id = format!("rec:append_node_instruction:{}", node.node_id);
            if seen_ids.insert(id.clone()) {
                let suffix = "Before finishing, verify modified files, run relevant checks, and resolve failing commands before submitting the gate result.";
                recs.push(RunEvalRecommendation {
                    id,
                    kind: RunEvalRecommendationKind::AppendNodeInstruction,
                    title: format!("Add pre-submit checklist to '{}'", node.name),
                    description: format!(
                        "Append verification guidance to node '{}' instruction to reduce tool failures and rework.",
                        node.name
                    ),
                    target_node_id: Some(node.node_id.clone()),
                    target_team_id: None,
                    payload: serde_json::json!({ "instructionSuffix": suffix }),
                    applied: false,
                    applied_at: None,
                });
            }
        }
    }

    if has_circuit_breaker {
        let team_id = detail
            .run
            .team_id
            .unwrap_or(detail.run.snapshot.execution.team.id);
        let current = detail.run.snapshot.execution.team.max_dispatch_rounds;
        let next_rounds = (current + 2).clamp(2, 20);
        let id = format!("rec:adjust_team_max_dispatch_rounds:{team_id}");
        if seen_ids.insert(id.clone()) {
            recs.push(RunEvalRecommendation {
                id,
                kind: RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds,
                title: "Adjust team max_dispatch_rounds".to_string(),
                description: format!(
                    "Directive ping-pong circuit breaker tripped at {current} rounds; adjust template max_dispatch_rounds to {next_rounds}."
                ),
                target_node_id: None,
                target_team_id: Some(team_id),
                payload: serde_json::json!({ "maxDispatchRounds": next_rounds }),
                applied: false,
                applied_at: None,
            });
        }
    }

    recs
}

pub(super) fn merge_preserved_applied_recommendations(
    mut next: Vec<RunEvalRecommendation>,
    existing_recs_json: Option<&str>,
) -> Vec<RunEvalRecommendation> {
    let Some(raw) = existing_recs_json else {
        return next;
    };
    let Ok(existing) = serde_json::from_str::<Vec<RunEvalRecommendation>>(raw) else {
        return next;
    };
    let applied_map: HashMap<String, Option<i64>> = existing
        .into_iter()
        .filter(|rec| rec.applied)
        .map(|rec| (rec.id, rec.applied_at))
        .collect();
    for rec in &mut next {
        if let Some(applied_at) = applied_map.get(&rec.id) {
            rec.applied = true;
            rec.applied_at = *applied_at;
        }
    }
    next
}
