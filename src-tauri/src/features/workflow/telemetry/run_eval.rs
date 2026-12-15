use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use super::collector::list_run_node_telemetry;
pub use super::run_eval_apply::apply_run_eval_recommendation;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RunEvalDimensionKey, RunEvalDimensionScore, RunEvalRecommendation, RunEvalRecommendationKind,
    TelemetryOutcome, WorkflowRunEvalRecord,
};
use crate::types::workflow_run::{
    WorkflowRunDetail, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
    WorkflowRunStatus,
};

pub(super) fn db_err(context: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        format!("{context}: {err}"),
    )
    .with_reason("queryFailed")
}

pub(super) fn val_err(reason: &'static str, msg: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, msg).with_reason(reason)
}

pub fn maybe_evaluate_terminal_run_eval(conn: &Connection, detail: &WorkflowRunDetail) {
    if matches!(
        detail.run.status,
        WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
    ) {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
            .unwrap_or(0);
        let _ = evaluate_and_persist_run_eval(conn, detail, now_ms);
    }
}

pub fn evaluate_and_persist_run_eval(
    conn: &Connection,
    detail: &WorkflowRunDetail,
    now_ms: i64,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let run = &detail.run;
    let telemetry = list_run_node_telemetry(conn, run.id)?;
    let events = load_run_eval_events(conn, run.id)?;

    let telemetry_reworks: i64 = telemetry.iter().map(|t| t.rework_triggered.max(0)).sum();
    let event_reworks = events
        .iter()
        .filter(|(etype, _)| *etype == WorkflowRunEventType::Rework)
        .count() as i64;
    let rework_count = telemetry_reworks.max(event_reworks);

    let cb_events = events
        .iter()
        .filter(|(etype, _)| *etype == WorkflowRunEventType::CircuitBreakerTripped)
        .count() as i64;
    let unexpected_gate_waits = events
        .iter()
        .filter(|(etype, payload)| {
            *etype == WorkflowRunEventType::GateWaiting
                && matches!(
                    payload.get("waitingReason").and_then(|v| v.as_str()),
                    Some("agent_human" | "rework_limit_exceeded" | "invalid_reject_target")
                )
        })
        .count() as i64;
    let node_failed_events = events
        .iter()
        .filter(|(etype, _)| *etype == WorkflowRunEventType::NodeFailed)
        .count() as i64;
    let fallback_failed_nodes = if node_failed_events == 0 {
        detail
            .nodes
            .iter()
            .filter(|n| n.status == WorkflowRunNodeStatus::Failed)
            .count() as i64
    } else {
        0
    };
    let interruption_count =
        cb_events + unexpected_gate_waits + node_failed_events + fallback_failed_nodes;

    let d1 = (100 - rework_count * 15 - interruption_count * 20).clamp(0, 100);

    let total_processing_ms: i64 = telemetry.iter().map(|t| t.processing_ms.max(0)).sum();
    let d2 = if total_processing_ms <= 600_000 {
        100
    } else {
        let excess_min = (total_processing_ms - 600_000) as f64 / 60_000.0;
        (100.0 - excess_min * 5.0).round().clamp(0.0, 100.0) as i64
    };

    let total_calls: i64 = telemetry.iter().map(|t| t.tool_calls_total.max(0)).sum();
    let failed_calls: i64 = telemetry
        .iter()
        .map(|t| t.tool_calls_failed.max(0))
        .sum::<i64>()
        .min(total_calls);
    let d3 = if total_calls == 0 {
        100
    } else {
        let failed_ratio = failed_calls as f64 / total_calls as f64;
        let excess_calls = (total_calls - 80).max(0) as f64;
        (100.0 - failed_ratio * 100.0 - excess_calls * 0.5)
            .round()
            .clamp(0.0, 100.0) as i64
    };

    let total_tokens: i64 = telemetry
        .iter()
        .map(|t| t.token_input.max(0) + t.token_output.max(0))
        .sum();
    let d4 = if total_tokens <= 100_000 {
        100
    } else {
        let excess_blocks = (total_tokens - 100_000) as f64 / 20_000.0;
        (100.0 - excess_blocks * 5.0).round().clamp(0.0, 100.0) as i64
    };

    let has_circuit_breaker = cb_events > 0
        || detail
            .nodes
            .iter()
            .any(|n| n.waiting_reason.as_deref() == Some("directive_circuit_breaker"));
    let has_unresolved_failed = detail
        .nodes
        .iter()
        .any(|n| n.status == WorkflowRunNodeStatus::Failed);
    let d5 = if run.status == WorkflowRunStatus::Completed && !has_unresolved_failed {
        let base = if rework_count > 0 { 90 } else { 100 };
        if has_circuit_breaker {
            (base - 20).max(0)
        } else {
            base
        }
    } else if has_circuit_breaker {
        0
    } else {
        20
    };

    let non_skipped: Vec<&WorkflowRunNodeRecord> = detail
        .nodes
        .iter()
        .filter(|n| n.status != WorkflowRunNodeStatus::Skipped)
        .collect();
    let d6 = if non_skipped.is_empty() {
        100
    } else {
        let with_output = non_skipped
            .iter()
            .filter(|n| {
                n.status == WorkflowRunNodeStatus::Succeeded
                    && (n.summary.as_deref().is_some_and(|s| !s.trim().is_empty())
                        || n.gate_result
                            .as_ref()
                            .and_then(|v| v.get("artifacts"))
                            .and_then(|a| a.as_array())
                            .is_some_and(|arr| !arr.is_empty()))
            })
            .count();
        (100.0 * with_output as f64 / non_skipped.len() as f64)
            .round()
            .clamp(0.0, 100.0) as i64
    };

    let total_score = (0.25 * d1 as f64
        + 0.20 * d2 as f64
        + 0.20 * d3 as f64
        + 0.15 * d4 as f64
        + 0.10 * d5 as f64
        + 0.10 * d6 as f64)
        .round()
        .clamp(0.0, 100.0) as i64;
    let passed_threshold = total_score >= 70;

    let dimensions = vec![
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ControlFlow,
            weight: 0.25,
            score: d1,
            detail: format!("reworks={rework_count}, interruptions={interruption_count}"),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::DurationEfficiency,
            weight: 0.20,
            score: d2,
            detail: format!("processingMs={total_processing_ms}"),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ToolEconomy,
            weight: 0.20,
            score: d3,
            detail: format!("totalCalls={total_calls}, failedCalls={failed_calls}"),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::TokenEconomy,
            weight: 0.15,
            score: d4,
            detail: format!("totalTokens={total_tokens}"),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::ErrorRecovery,
            weight: 0.10,
            score: d5,
            detail: format!(
                "status={}, circuitBreaker={has_circuit_breaker}",
                run.status.as_db_str()
            ),
        },
        RunEvalDimensionScore {
            key: RunEvalDimensionKey::DeliveryCompleteness,
            weight: 0.10,
            score: d6,
            detail: format!("nonSkippedNodes={}", non_skipped.len()),
        },
    ];

    let recommendations = build_recommendations(detail, &telemetry, has_circuit_breaker);
    let summary = format!(
        "RunEval score {total_score}/100 ({}) across 6 dimensions.",
        if passed_threshold {
            "passed"
        } else {
            "needs attention"
        }
    );
    let workflow_definition_id = run
        .workflow_definition_id
        .unwrap_or(run.snapshot.execution.workflow.id);
    let dims_json = serde_json::to_string(&dimensions)
        .map_err(|e| db_err("Failed to serialize run eval dimensions", e))?;
    let recs_json = serde_json::to_string(&recommendations)
        .map_err(|e| db_err("Failed to serialize run eval recommendations", e))?;

    conn.execute(
        "INSERT INTO workflow_run_evals (
            run_id, workflow_definition_id, project_id, total_score, passed_threshold,
            dimensions_json, recommendations_json, summary, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(run_id) DO UPDATE SET
            workflow_definition_id = excluded.workflow_definition_id,
            project_id = excluded.project_id,
            total_score = excluded.total_score,
            passed_threshold = excluded.passed_threshold,
            dimensions_json = excluded.dimensions_json,
            recommendations_json = excluded.recommendations_json,
            summary = excluded.summary,
            created_at = excluded.created_at",
        params![
            run.id,
            workflow_definition_id,
            run.project_id,
            total_score,
            i64::from(passed_threshold),
            dims_json,
            recs_json,
            summary,
            now_ms,
        ],
    )
    .map_err(|e| db_err("Failed to persist workflow run eval", e))?;

    get_run_eval_by_run_id(conn, run.id)?
        .ok_or_else(|| val_err("runEvalNotFound", "RunEval record missing after insert."))
}

fn load_run_eval_events(
    conn: &Connection,
    run_id: i64,
) -> Result<Vec<(WorkflowRunEventType, serde_json::Value)>, CommandError> {
    let mut stmt = conn
        .prepare("SELECT event_type, payload_json FROM workflow_run_events WHERE run_id = ?1 ORDER BY seq ASC")
        .map_err(|e| db_err("Failed to prepare run eval events query", e))?;
    let rows = stmt
        .query_map(params![run_id], |row| {
            let et: String = row.get(0)?;
            let pj: String = row.get(1)?;
            let etype =
                WorkflowRunEventType::from_db_str(&et).ok_or(rusqlite::Error::InvalidQuery)?;
            let payload = serde_json::from_str::<serde_json::Value>(&pj)
                .unwrap_or_else(|_| serde_json::json!({}));
            Ok((etype, payload))
        })
        .map_err(|e| db_err("Failed to query run eval events", e))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| db_err("Failed to decode run eval events", e))
}

fn build_recommendations(
    detail: &WorkflowRunDetail,
    telemetry: &[crate::types::workflow_eval::WorkflowRunNodeTelemetryRecord],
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

pub fn get_run_eval_by_run_id(
    conn: &Connection,
    run_id: i64,
) -> Result<Option<WorkflowRunEvalRecord>, CommandError> {
    conn.query_row(
        "SELECT id, run_id, workflow_definition_id, project_id, total_score, passed_threshold,
                dimensions_json, recommendations_json, summary, created_at
         FROM workflow_run_evals WHERE run_id = ?1",
        params![run_id],
        row_to_run_eval,
    )
    .optional()
    .map_err(|e| db_err("Failed to query workflow run eval", e))
}

pub(super) fn get_run_eval_by_id(
    conn: &Connection,
    eval_id: i64,
) -> Result<Option<WorkflowRunEvalRecord>, CommandError> {
    conn.query_row(
        "SELECT id, run_id, workflow_definition_id, project_id, total_score, passed_threshold,
                dimensions_json, recommendations_json, summary, created_at
         FROM workflow_run_evals WHERE id = ?1",
        params![eval_id],
        row_to_run_eval,
    )
    .optional()
    .map_err(|e| db_err("Failed to query workflow run eval by id", e))
}

fn row_to_run_eval(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkflowRunEvalRecord> {
    let dims_json: String = row.get(6)?;
    let recs_json: String = row.get(7)?;
    let dimensions = serde_json::from_str(&dims_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(6, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let recommendations = serde_json::from_str(&recs_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(WorkflowRunEvalRecord {
        id: row.get(0)?,
        run_id: row.get(1)?,
        workflow_definition_id: row.get(2)?,
        project_id: row.get(3)?,
        total_score: row.get(4)?,
        passed_threshold: row.get::<_, i64>(5)? != 0,
        dimensions,
        recommendations,
        summary: row.get(8)?,
        created_at: row.get(9)?,
    })
}
