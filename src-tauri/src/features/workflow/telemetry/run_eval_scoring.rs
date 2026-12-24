use std::collections::BTreeMap;

use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RunEvalDimensionKey, RunEvalDimensionScore, WorkflowRunNodeTelemetryRecord,
};
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunDetail, WorkflowRunEventType, WorkflowRunNodeRecord,
    WorkflowRunNodeStatus, WorkflowRunStatus,
};

pub const RUN_EVAL_PASS_THRESHOLD: i64 = 80;

pub(super) struct RunEvalEventRow {
    pub node_id: Option<String>,
    pub event_type: WorkflowRunEventType,
    pub attempt: i64,
    pub payload: serde_json::Value,
}

pub(super) struct RunEvalStats {
    pub auto_rework_count: i64,
    pub human_reject_count: i64,
    pub blocking_by_category: BTreeMap<String, i64>,
}

pub(super) struct RunEvalScoreResult {
    pub total_score: i64,
    pub passed_threshold: bool,
    pub dimensions: Vec<RunEvalDimensionScore>,
    pub has_circuit_breaker: bool,
    pub summary: String,
}

pub(super) fn compute_run_eval_stats(
    events: &[RunEvalEventRow],
    telemetry: &[WorkflowRunNodeTelemetryRecord],
) -> RunEvalStats {
    let mut event_auto_reworks = 0_i64;
    let mut event_human_rejects = 0_i64;
    let mut blocking_by_category: BTreeMap<String, i64> = BTreeMap::new();

    for ev in events {
        if ev.event_type == WorkflowRunEventType::Rework {
            if ev.payload.get("trigger").and_then(|v| v.as_str()) == Some("human_reject") {
                event_human_rejects += 1;
            } else {
                event_auto_reworks += 1;
            }
        }
        if matches!(
            ev.event_type,
            WorkflowRunEventType::Rework | WorkflowRunEventType::GateWaiting
        ) {
            accumulate_blocking_categories(&ev.payload, &mut blocking_by_category);
        }
    }

    let telemetry_reworks: i64 = telemetry.iter().map(|t| t.rework_triggered.max(0)).sum();
    let extra_telemetry_auto =
        (telemetry_reworks - (event_auto_reworks + event_human_rejects)).max(0);

    RunEvalStats {
        auto_rework_count: event_auto_reworks + extra_telemetry_auto,
        human_reject_count: event_human_rejects,
        blocking_by_category,
    }
}

fn accumulate_blocking_categories(payload: &serde_json::Value, target: &mut BTreeMap<String, i64>) {
    if let Some(counts) = payload
        .get("blockingCategoryCounts")
        .and_then(|v| v.as_object())
    {
        for (category, val) in counts {
            if !category.trim().is_empty() {
                if let Some(n) = val.as_i64().filter(|&n| n > 0) {
                    *target.entry(category.clone()).or_insert(0) += n;
                }
            }
        }
    } else if let Some(items) = payload.get("blocking").and_then(|v| v.as_array()) {
        for item in items {
            if item.get("blocking").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(category) = item
                    .get("category")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    *target.entry(category.to_string()).or_insert(0) += 1;
                }
            }
        }
    }
}

fn is_key_execution_node(node: &WorkflowRunNodeRecord) -> bool {
    matches!(
        node.node_type,
        WorkflowNodeType::Agent
            | WorkflowNodeType::Script
            | WorkflowNodeType::SubWorkflow
            | WorkflowNodeType::ChildIssues
    ) && node.status != WorkflowRunNodeStatus::Skipped
}

fn has_node_output(node: &WorkflowRunNodeRecord) -> bool {
    node.summary
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || node
            .gate_result
            .as_ref()
            .and_then(|v| v.get("artifacts"))
            .and_then(|a| a.as_array())
            .is_some_and(|arr| !arr.is_empty())
}

fn is_human_override_node(node: &WorkflowRunNodeRecord, events: &[RunEvalEventRow]) -> bool {
    if node.gate_decision != Some(WorkflowGateDecision::Approve) {
        return false;
    }
    let has_anomaly_on_attempt = events.iter().any(|ev| {
        ev.node_id.as_deref() == Some(node.node_id.as_str())
            && ev.attempt == node.attempt
            && (matches!(
                ev.event_type,
                WorkflowRunEventType::NodeFailed | WorkflowRunEventType::CircuitBreakerTripped
            ) || (ev.event_type == WorkflowRunEventType::GateWaiting
                && matches!(
                    ev.payload.get("waitingReason").and_then(|v| v.as_str()),
                    Some(
                        "rework_limit_exceeded"
                            | "agent_human"
                            | "invalid_reject_target"
                            | "directive_circuit_breaker"
                    )
                )))
    });
    if has_anomaly_on_attempt {
        return true;
    }
    match node
        .gate_result
        .as_ref()
        .and_then(|v| v.get("decision"))
        .and_then(|v| v.as_str())
    {
        Some("pass") => false,
        Some(_) => true,
        None => !events.iter().any(|ev| {
            ev.node_id.as_deref() == Some(node.node_id.as_str())
                && ev.attempt == node.attempt
                && ev.event_type == WorkflowRunEventType::GateWaiting
                && ev.payload.get("waitingReason").and_then(|v| v.as_str())
                    == Some("require_confirm_after")
        }),
    }
}

pub(super) fn score_run_eval(
    detail: &WorkflowRunDetail,
    telemetry: &[WorkflowRunNodeTelemetryRecord],
    events: &[RunEvalEventRow],
    issue_status: Option<&str>,
) -> RunEvalScoreResult {
    let run = &detail.run;
    let stats = compute_run_eval_stats(events, telemetry);
    let cb_events = events
        .iter()
        .filter(|ev| ev.event_type == WorkflowRunEventType::CircuitBreakerTripped)
        .count() as i64;
    let unexpected_gate_waits = events
        .iter()
        .filter(|ev| {
            ev.event_type == WorkflowRunEventType::GateWaiting
                && matches!(
                    ev.payload.get("waitingReason").and_then(|v| v.as_str()),
                    Some("agent_human" | "invalid_reject_target")
                )
        })
        .count() as i64;
    let node_failed_events = events
        .iter()
        .filter(|ev| ev.event_type == WorkflowRunEventType::NodeFailed)
        .count() as i64;
    let unresolved_failed_nodes = detail
        .nodes
        .iter()
        .filter(|n| n.status == WorkflowRunNodeStatus::Failed)
        .count() as i64;
    let fallback_failed_nodes = if node_failed_events == 0 {
        unresolved_failed_nodes
    } else {
        0
    };
    let anomalies = cb_events + unexpected_gate_waits + node_failed_events + fallback_failed_nodes;

    let has_circuit_breaker = cb_events > 0
        || detail
            .nodes
            .iter()
            .any(|n| n.waiting_reason.as_deref() == Some("directive_circuit_breaker"));
    let has_unresolved_failed = unresolved_failed_nodes > 0;

    let key_nodes: Vec<&WorkflowRunNodeRecord> = detail
        .nodes
        .iter()
        .filter(|n| is_key_execution_node(n))
        .collect();
    let has_human_override = key_nodes.iter().any(|n| is_human_override_node(n, events));

    let delivery_outcome = if run.status == WorkflowRunStatus::Cancelled {
        0
    } else if run.status == WorkflowRunStatus::Failed || has_unresolved_failed {
        10
    } else if run.status == WorkflowRunStatus::Completed {
        let gate_part = if has_human_override { 25 } else { 60 };
        let issue_part = match issue_status {
            Some("completed") => 40,
            Some("review") => 25,
            Some("cancelled") => 0,
            _ => 15,
        };
        (gate_part + issue_part).clamp(0, 100)
    } else {
        10
    };

    let excess_auto = (stats.auto_rework_count - 1).max(0);
    let control_flow =
        (100 - excess_auto * 20 - stats.human_reject_count * 20 - anomalies * 25).clamp(0, 100);

    let error_recovery = if run.status == WorkflowRunStatus::Completed && !has_unresolved_failed {
        (100 - node_failed_events * 25 - if has_circuit_breaker { 25 } else { 0 }).max(40)
    } else if has_circuit_breaker {
        0
    } else {
        20
    };

    let total_calls: i64 = telemetry.iter().map(|t| t.tool_calls_total.max(0)).sum();
    let failed_calls: i64 = telemetry
        .iter()
        .map(|t| t.tool_calls_failed.max(0))
        .sum::<i64>()
        .min(total_calls);
    let tool_economy = if total_calls == 0 {
        100
    } else {
        (100.0 - failed_calls as f64 / total_calls as f64 * 100.0)
            .round()
            .clamp(0.0, 100.0) as i64
    };

    let delivery_completeness = if key_nodes.is_empty() {
        100
    } else {
        let with_output = key_nodes
            .iter()
            .filter(|n| {
                n.status == WorkflowRunNodeStatus::Succeeded
                    && !is_human_override_node(n, events)
                    && has_node_output(n)
            })
            .count();
        (100.0 * with_output as f64 / key_nodes.len() as f64)
            .round()
            .clamp(0.0, 100.0) as i64
    };

    let total_score = (0.30 * delivery_outcome as f64
        + 0.35 * control_flow as f64
        + 0.15 * error_recovery as f64
        + 0.15 * tool_economy as f64
        + 0.05 * delivery_completeness as f64)
        .round()
        .clamp(0.0, 100.0) as i64;
    let passed_threshold = total_score >= RUN_EVAL_PASS_THRESHOLD;

    let dimensions = vec![
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::DeliveryOutcome,
            weight: 0.30,
            score: delivery_outcome,
            detail: format!(
                "runStatus={}, issueStatus={}, humanOverride={has_human_override}",
                run.status.as_db_str(),
                issue_status.unwrap_or("missing")
            ),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ControlFlow,
            weight: 0.35,
            score: control_flow,
            detail: format!(
                "autoReworks={}, humanRejects={}, anomalies={anomalies}",
                stats.auto_rework_count, stats.human_reject_count
            ),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ErrorRecovery,
            weight: 0.15,
            score: error_recovery,
            detail: format!(
                "status={}, nodeFailedEvents={node_failed_events}, circuitBreaker={has_circuit_breaker}",
                run.status.as_db_str()
            ),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ToolEconomy,
            weight: 0.15,
            score: tool_economy,
            detail: format!("totalCalls={total_calls}, failedCalls={failed_calls}"),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::DeliveryCompleteness,
            weight: 0.05,
            score: delivery_completeness,
            detail: format!("keyNodes={}", key_nodes.len()),
        },
    ];

    let summary = format!(
        "RunEval score {total_score}/100 ({}) across 5 dimensions.",
        if passed_threshold {
            "passed"
        } else {
            "needs attention"
        }
    );

    RunEvalScoreResult {
        total_score,
        passed_threshold,
        dimensions,
        has_circuit_breaker,
        summary,
    }
}
