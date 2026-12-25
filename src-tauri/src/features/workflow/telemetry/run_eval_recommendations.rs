use std::collections::{HashMap, HashSet};

use super::run_eval_anchor::{
    default_instruction_already_satisfied, field_key_for_kind, field_label_for_kind,
    pick_default_instruction_suffix,
};
use crate::types::workflow::{WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_eval::{
    RunEvalRecommendation, RunEvalRecommendationKind, TelemetryOutcome,
    WorkflowRunNodeTelemetryRecord,
};
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunNodeStatus};

pub(super) fn build_recommendations(
    detail: &WorkflowRunDetail,
    telemetry: &[WorkflowRunNodeTelemetryRecord],
    has_circuit_breaker: bool,
    template_nodes: Option<&[WorkflowNodeConfig]>,
    current_max_dispatch_rounds: Option<i64>,
) -> Vec<RunEvalRecommendation> {
    let mut recs = Vec::new();
    let mut seen_ids = HashSet::new();

    for node in &detail.nodes {
        let tpl_node = template_nodes.and_then(|list| list.iter().find(|n| n.id == node.node_id));
        let effective_max_reworks = tpl_node.map_or(node.max_reworks, |t| t.max_reworks);
        let effective_require_confirm =
            tpl_node.map_or(node.require_confirm_after, |t| t.require_confirm_after);
        let effective_instruction = tpl_node.map_or("", |t| t.instruction.as_str());

        let node_tel: Vec<_> = telemetry
            .iter()
            .filter(|t| t.node_id == node.node_id)
            .collect();
        let is_rework_limit = node.waiting_reason.as_deref() == Some("rework_limit_exceeded");
        let node_rework = node.rework_count > 0
            || node_tel.iter().any(|t| t.rework_triggered > 0)
            || is_rework_limit;
        let max_failed_calls = node_tel
            .iter()
            .map(|t| t.tool_calls_failed)
            .max()
            .unwrap_or(0);
        let has_failure = node.status == WorkflowRunNodeStatus::Failed
            || node_tel
                .iter()
                .any(|t| t.outcome == TelemetryOutcome::Failed);
        let is_cr_node = node.reject_to_node_id.is_some();
        let is_normal_cr_rework =
            is_cr_node && max_failed_calls < 3 && !has_failure && !is_rework_limit;

        let should_increase_reworks = if is_cr_node {
            is_rework_limit || (node_rework && node.rework_count >= node.max_reworks)
        } else {
            node_rework
        };
        if should_increase_reworks && effective_max_reworks < 2 {
            let id = format!("rec:increase_max_reworks:{}", node.node_id);
            if seen_ids.insert(id.clone()) {
                let kind = RunEvalRecommendationKind::IncreaseMaxReworks;
                let trigger_reason = if is_rework_limit {
                    format!(
                        "Hit rework limit (rework_limit_exceeded), current maxReworks={effective_max_reworks}"
                    )
                } else {
                    format!(
                        "Triggered rework (count={}), current maxReworks={effective_max_reworks}",
                        node.rework_count.max(1)
                    )
                };
                recs.push(RunEvalRecommendation {
                    id,
                    kind,
                    title: format!("Increase max_reworks on '{}'", node.name),
                    description: format!(
                        "Node '{}' triggered rework with template maxReworks={effective_max_reworks}; raising it to 2 prevents premature escalation.",
                        node.name
                    ),
                    target_node_id: Some(node.node_id.clone()),
                    target_team_id: None,
                    payload: serde_json::json!({
                        "maxReworks": 2,
                        "nodeName": node.name,
                        "fieldKey": field_key_for_kind(kind),
                        "fieldLabel": field_label_for_kind(kind),
                        "triggerReason": trigger_reason,
                        "reworkCount": node.rework_count,
                        "currentMaxReworks": effective_max_reworks,
                        "waitingReason": node.waiting_reason,
                    }),
                    applied: false,
                    applied_at: None,
                });
            }
        }

        if !is_normal_cr_rework && node.node_type == WorkflowNodeType::Agent {
            let high_friction_confirm = max_failed_calls >= 5 || has_failure || is_rework_limit;
            if high_friction_confirm && !effective_require_confirm {
                let id = format!("rec:enable_require_confirm_after:{}", node.node_id);
                if seen_ids.insert(id.clone()) {
                    let kind = RunEvalRecommendationKind::EnableRequireConfirmAfter;
                    let trigger_reason = format_friction_reason(
                        max_failed_calls,
                        has_failure,
                        is_rework_limit,
                        node_rework,
                    );
                    recs.push(RunEvalRecommendation {
                        id,
                        kind,
                        title: format!("Require confirmation after '{}'", node.name),
                        description: format!(
                            "Node '{}' experienced high friction ({trigger_reason}); enabling requireConfirmAfter adds a safety checkpoint.",
                            node.name
                        ),
                        target_node_id: Some(node.node_id.clone()),
                        target_team_id: None,
                        payload: serde_json::json!({
                            "requireConfirmAfter": true,
                            "nodeName": node.name,
                            "fieldKey": field_key_for_kind(kind),
                            "fieldLabel": field_label_for_kind(kind),
                            "triggerReason": trigger_reason,
                            "failedCalls": max_failed_calls,
                            "reworkCount": node.rework_count,
                            "hasFailure": has_failure,
                            "waitingReason": node.waiting_reason,
                        }),
                        applied: false,
                        applied_at: None,
                    });
                }
            }

            let default_suffix = pick_default_instruction_suffix(effective_instruction);
            if (max_failed_calls >= 3 || node_rework || has_failure)
                && !default_instruction_already_satisfied(effective_instruction, default_suffix)
            {
                let id = format!("rec:append_node_instruction:{}", node.node_id);
                if seen_ids.insert(id.clone()) {
                    let kind = RunEvalRecommendationKind::AppendNodeInstruction;
                    let trigger_reason = format_friction_reason(
                        max_failed_calls,
                        has_failure,
                        is_rework_limit,
                        node_rework,
                    );
                    recs.push(RunEvalRecommendation {
                        id,
                        kind,
                        title: format!("Add pre-submit checklist to '{}'", node.name),
                        description: format!(
                            "Append verification guidance to node '{}' instruction to reduce tool failures and rework.",
                            node.name
                        ),
                        target_node_id: Some(node.node_id.clone()),
                        target_team_id: None,
                        payload: serde_json::json!({
                            "instructionSuffix": default_suffix,
                            "nodeName": node.name,
                            "fieldKey": field_key_for_kind(kind),
                            "fieldLabel": field_label_for_kind(kind),
                            "triggerReason": trigger_reason,
                            "failedCalls": max_failed_calls,
                            "reworkCount": node.rework_count,
                            "hasFailure": has_failure,
                            "waitingReason": node.waiting_reason,
                        }),
                        applied: false,
                        applied_at: None,
                    });
                }
            }
        }
    }

    if has_circuit_breaker {
        let team_id = detail
            .run
            .team_id
            .unwrap_or(detail.run.snapshot.execution.team.id);
        let current = current_max_dispatch_rounds
            .unwrap_or(detail.run.snapshot.execution.team.max_dispatch_rounds);
        let next_rounds = (current + 2).clamp(2, 20);
        if next_rounds != current {
            let id = format!("rec:adjust_team_max_dispatch_rounds:{team_id}");
            if seen_ids.insert(id.clone()) {
                let kind = RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds;
                let trigger_reason =
                    format!("Directive ping-pong circuit breaker tripped at {current} rounds");
                recs.push(RunEvalRecommendation {
                    id,
                    kind,
                    title: "Adjust team max_dispatch_rounds".to_string(),
                    description: format!(
                        "Directive ping-pong circuit breaker tripped at {current} rounds; adjust template maxDispatchRounds to {next_rounds}."
                    ),
                    target_node_id: None,
                    target_team_id: Some(team_id),
                    payload: serde_json::json!({
                        "maxDispatchRounds": next_rounds,
                        "nodeName": serde_json::Value::Null,
                        "fieldKey": field_key_for_kind(kind),
                        "fieldLabel": field_label_for_kind(kind),
                        "triggerReason": trigger_reason,
                        "currentRounds": current,
                    }),
                    applied: false,
                    applied_at: None,
                });
            }
        }
    }

    recs
}

fn format_friction_reason(
    max_failed_calls: i64,
    has_failure: bool,
    is_rework_limit: bool,
    node_rework: bool,
) -> String {
    let mut parts = Vec::new();
    if max_failed_calls > 0 {
        parts.push(format!("failedCalls={max_failed_calls}"));
    }
    if has_failure {
        parts.push("nodeFailed=true".to_string());
    }
    if is_rework_limit {
        parts.push("waitingReason=rework_limit_exceeded".to_string());
    } else if node_rework {
        parts.push("rework=true".to_string());
    }
    if parts.is_empty() {
        "anomalyDetected".to_string()
    } else {
        parts.join(", ")
    }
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
    let applied_list: Vec<RunEvalRecommendation> =
        existing.into_iter().filter(|rec| rec.applied).collect();
    let applied_map: HashMap<String, Option<i64>> = applied_list
        .iter()
        .map(|rec| (rec.id.clone(), rec.applied_at))
        .collect();
    let mut present_ids = HashSet::new();
    for rec in &mut next {
        present_ids.insert(rec.id.clone());
        if let Some(applied_at) = applied_map.get(&rec.id) {
            rec.applied = true;
            rec.applied_at = *applied_at;
        }
    }
    for old_applied in applied_list {
        if !present_ids.contains(&old_applied.id) {
            next.push(old_applied);
        }
    }
    next
}
