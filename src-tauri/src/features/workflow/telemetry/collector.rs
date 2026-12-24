use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use super::tool_counter::ToolCallCounter;
use crate::features::workflow::engine::effects::EngineTransition;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow_eval::{TelemetryOutcome, WorkflowRunNodeTelemetryRecord};
use crate::types::workflow_run::{
    WorkflowRunDetail, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
    WorkflowRunStatus,
};

#[derive(Debug, Clone)]
pub struct RecordNodeAttemptTelemetryInput {
    pub run_id: i64,
    pub node_id: String,
    pub attempt: i64,
    pub session_id: Option<i64>,
    pub team_member_id: Option<i64>,
    pub agent_type: Option<String>,
    pub rework_triggered: i64,
    pub rework_reason: Option<String>,
    pub outcome: TelemetryOutcome,
    pub started_at: i64,
    pub finished_at: i64,
}

fn db_err(context: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        format!("{context}: {err}"),
    )
    .with_reason("queryFailed")
}

pub fn load_session_metrics(
    conn: &Connection,
    session_id: i64,
) -> rusqlite::Result<Option<(i64, i64, i64, i64)>> {
    conn.query_row(
        "SELECT processing_ms, COALESCE(token_input, 0), COALESCE(token_output, 0), COALESCE(token_cache, 0)
         FROM agent_sessions WHERE id = ?1",
        params![session_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()
}

fn find_session_id_by_workflow_run_node_id(
    conn: &Connection,
    run_id: i64,
    node_id: &str,
    attempt: i64,
) -> Option<i64> {
    let key = format!("run:{run_id}:node:{node_id}:attempt:{attempt}");
    conn.query_row(
        "SELECT id FROM agent_sessions
         WHERE workflow_run_node_id = ?1 AND del = 0
         ORDER BY id DESC
         LIMIT 1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn record_attempt_telemetry(
    conn: &Connection,
    tool_counter: &ToolCallCounter,
    input: RecordNodeAttemptTelemetryInput,
) -> Result<WorkflowRunNodeTelemetryRecord, CommandError> {
    record_attempt_telemetry_with_options(conn, tool_counter, input, true)
}

fn record_attempt_telemetry_with_options(
    conn: &Connection,
    tool_counter: &ToolCallCounter,
    input: RecordNodeAttemptTelemetryInput,
    allow_wall_clock_fallback: bool,
) -> Result<WorkflowRunNodeTelemetryRecord, CommandError> {
    let wall_clock_ms = |started_at: i64, finished_at: i64| -> i64 {
        if allow_wall_clock_fallback && started_at > 0 && finished_at >= started_at {
            finished_at - started_at
        } else {
            0
        }
    };
    let is_waiting_or_skipped = matches!(
        input.outcome,
        TelemetryOutcome::WaitingApproval | TelemetryOutcome::Skipped
    );
    let (processing_ms, token_input, token_output, token_cache, tool_total, tool_failed) =
        if let Some(sid) = input.session_id {
            let (ms, ti, to, tc) = load_session_metrics(conn, sid)
                .map_err(|e| db_err("Failed to query session metrics", e))?
                .unwrap_or((0, 0, 0, 0));
            let snap = tool_counter.snapshot(sid);
            let effective_ms = if ms > 0 {
                ms
            } else if !is_waiting_or_skipped {
                wall_clock_ms(input.started_at, input.finished_at)
            } else {
                0
            };
            (
                effective_ms,
                ti.max(0),
                to.max(0),
                tc.max(0),
                snap.total,
                snap.failed,
            )
        } else {
            let ms = match input.outcome {
                TelemetryOutcome::WaitingApproval
                | TelemetryOutcome::Skipped
                | TelemetryOutcome::Rework => 0,
                TelemetryOutcome::Succeeded | TelemetryOutcome::Failed => {
                    wall_clock_ms(input.started_at, input.finished_at)
                }
            };
            (ms, 0, 0, 0, 0, 0)
        };

    conn.execute(
        "INSERT INTO workflow_run_node_telemetry (
            run_id, node_id, attempt, session_id, team_member_id, agent_type,
            processing_ms, token_input, token_output, token_cache,
            tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
            outcome, started_at, finished_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
         ON CONFLICT(run_id, node_id, attempt) DO UPDATE SET
            session_id = COALESCE(excluded.session_id, workflow_run_node_telemetry.session_id),
            team_member_id = COALESCE(excluded.team_member_id, workflow_run_node_telemetry.team_member_id),
            agent_type = COALESCE(excluded.agent_type, workflow_run_node_telemetry.agent_type),
            processing_ms = MAX(workflow_run_node_telemetry.processing_ms, excluded.processing_ms),
            token_input = MAX(workflow_run_node_telemetry.token_input, excluded.token_input),
            token_output = MAX(workflow_run_node_telemetry.token_output, excluded.token_output),
            token_cache = MAX(workflow_run_node_telemetry.token_cache, excluded.token_cache),
            tool_calls_total = MAX(workflow_run_node_telemetry.tool_calls_total, excluded.tool_calls_total),
            tool_calls_failed = MAX(workflow_run_node_telemetry.tool_calls_failed, excluded.tool_calls_failed),
            rework_triggered = MAX(workflow_run_node_telemetry.rework_triggered, excluded.rework_triggered),
            rework_reason = COALESCE(excluded.rework_reason, workflow_run_node_telemetry.rework_reason),
            outcome = excluded.outcome,
            finished_at = MAX(workflow_run_node_telemetry.finished_at, excluded.finished_at)",
        params![
            input.run_id,
            input.node_id,
            input.attempt,
            input.session_id,
            input.team_member_id,
            input.agent_type,
            processing_ms,
            token_input,
            token_output,
            token_cache,
            tool_total,
            tool_failed,
            input.rework_triggered,
            input.rework_reason,
            input.outcome.as_db_str(),
            input.started_at,
            input.finished_at,
        ],
    )
    .map_err(|e| db_err("Failed to upsert workflow run node telemetry", e))?;

    query_telemetry_row(conn, input.run_id, &input.node_id, input.attempt)
}

fn query_telemetry_row(
    conn: &Connection,
    run_id: i64,
    node_id: &str,
    attempt: i64,
) -> Result<WorkflowRunNodeTelemetryRecord, CommandError> {
    conn.query_row(
        "SELECT id, run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
         FROM workflow_run_node_telemetry
         WHERE run_id = ?1 AND node_id = ?2 AND attempt = ?3",
        params![run_id, node_id, attempt],
        row_to_telemetry,
    )
    .map_err(|e| db_err("Failed to reload telemetry row", e))
}

pub fn list_run_node_telemetry(
    conn: &Connection,
    run_id: i64,
) -> Result<Vec<WorkflowRunNodeTelemetryRecord>, CommandError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, run_id, node_id, attempt, session_id, team_member_id, agent_type,
                    processing_ms, token_input, token_output, token_cache,
                    tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                    outcome, started_at, finished_at
             FROM workflow_run_node_telemetry
             WHERE run_id = ?1
             ORDER BY id ASC",
        )
        .map_err(|e| db_err("Failed to prepare telemetry query", e))?;
    let rows = stmt
        .query_map(params![run_id], row_to_telemetry)
        .map_err(|e| db_err("Failed to query telemetry", e))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| db_err("Failed to decode telemetry", e))
}

fn row_to_telemetry(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkflowRunNodeTelemetryRecord> {
    let outcome_str: String = row.get(15)?;
    let outcome =
        TelemetryOutcome::from_db_str(&outcome_str).ok_or(rusqlite::Error::InvalidQuery)?;
    Ok(WorkflowRunNodeTelemetryRecord {
        id: row.get(0)?,
        run_id: row.get(1)?,
        node_id: row.get(2)?,
        attempt: row.get(3)?,
        session_id: row.get(4)?,
        team_member_id: row.get(5)?,
        agent_type: row.get(6)?,
        processing_ms: row.get(7)?,
        token_input: row.get(8)?,
        token_output: row.get(9)?,
        token_cache: row.get(10)?,
        tool_calls_total: row.get(11)?,
        tool_calls_failed: row.get(12)?,
        rework_triggered: row.get(13)?,
        rework_reason: row.get(14)?,
        outcome,
        started_at: row.get(16)?,
        finished_at: row.get(17)?,
    })
}

pub(crate) fn collect_initial_run_telemetry(
    conn: &Connection,
    tool_counter: &ToolCallCounter,
    detail: &WorkflowRunDetail,
    now_ms: i64,
) {
    for node in &detail.nodes {
        if node.attempt <= 0 {
            continue;
        }
        let outcome = match node.status {
            WorkflowRunNodeStatus::WaitingApproval => TelemetryOutcome::WaitingApproval,
            WorkflowRunNodeStatus::Failed => TelemetryOutcome::Failed,
            _ => continue,
        };
        let _ = record_attempt_telemetry_with_options(
            conn,
            tool_counter,
            RecordNodeAttemptTelemetryInput {
                run_id: detail.run.id,
                node_id: node.node_id.clone(),
                attempt: node.attempt,
                session_id: node.session_id,
                team_member_id: node.team_member_id,
                agent_type: node
                    .agent_type_snapshot
                    .as_ref()
                    .map(|t| t.as_db_str().to_string()),
                rework_triggered: 0,
                rework_reason: None,
                outcome,
                started_at: node.started_at.unwrap_or(now_ms),
                finished_at: node.finished_at.unwrap_or(now_ms),
            },
            true,
        );
    }
}

pub(crate) fn collect_transition_telemetry(
    conn: &Connection,
    tool_counter: &ToolCallCounter,
    prev_nodes: &[WorkflowRunNodeRecord],
    transition: &EngineTransition,
    now_ms: i64,
) {
    let mut rework_reasons: HashMap<(String, i64), Option<String>> = HashMap::new();
    for evt in &transition.events {
        if evt.event_type == WorkflowRunEventType::Rework {
            if let Some(nid) = evt.node_id.clone() {
                let reason = evt
                    .payload
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                rework_reasons.insert((nid, evt.attempt), reason);
            }
        }
    }

    let is_cancelled = transition.state.run.status == WorkflowRunStatus::Cancelled;
    for prev in prev_nodes {
        let next = transition
            .state
            .nodes
            .iter()
            .find(|n| n.node_id == prev.node_id);

        if prev.attempt > 0 {
            if let Some(reason) = rework_reasons.get(&(prev.node_id.clone(), prev.attempt)) {
                let allow_wall_clock = prev.status != WorkflowRunNodeStatus::WaitingApproval
                    && (prev.status != WorkflowRunNodeStatus::Failed || prev.finished_at.is_some());
                let _ = record_attempt_telemetry_with_options(
                    conn,
                    tool_counter,
                    RecordNodeAttemptTelemetryInput {
                        run_id: transition.state.run.id,
                        node_id: prev.node_id.clone(),
                        attempt: prev.attempt,
                        session_id: prev.session_id.or_else(|| {
                            next.filter(|n| n.attempt == prev.attempt)
                                .and_then(|n| n.session_id)
                        }),
                        team_member_id: prev.team_member_id,
                        agent_type: prev
                            .agent_type_snapshot
                            .as_ref()
                            .map(|t| t.as_db_str().to_string()),
                        rework_triggered: 1,
                        rework_reason: reason.clone(),
                        outcome: TelemetryOutcome::Rework,
                        started_at: prev.started_at.unwrap_or(now_ms),
                        finished_at: prev
                            .finished_at
                            .or_else(|| {
                                next.filter(|n| n.attempt == prev.attempt)
                                    .and_then(|n| n.finished_at)
                            })
                            .unwrap_or(now_ms),
                    },
                    allow_wall_clock,
                );
            } else if let Some(next_node) = next {
                let is_human_approve = next_node.attempt == prev.attempt
                    && matches!(
                        prev.status,
                        WorkflowRunNodeStatus::WaitingApproval | WorkflowRunNodeStatus::Failed
                    )
                    && next_node.status == WorkflowRunNodeStatus::Succeeded;
                let outcome = if is_cancelled
                    && matches!(
                        prev.status,
                        WorkflowRunNodeStatus::Running | WorkflowRunNodeStatus::WaitingChildren
                    ) {
                    Some(TelemetryOutcome::Failed)
                } else if next_node.attempt == prev.attempt
                    && matches!(
                        prev.status,
                        WorkflowRunNodeStatus::Running | WorkflowRunNodeStatus::WaitingChildren
                    )
                    && matches!(
                        next_node.status,
                        WorkflowRunNodeStatus::Succeeded
                            | WorkflowRunNodeStatus::Failed
                            | WorkflowRunNodeStatus::WaitingApproval
                    )
                {
                    match next_node.status {
                        WorkflowRunNodeStatus::Succeeded => Some(TelemetryOutcome::Succeeded),
                        WorkflowRunNodeStatus::Failed => Some(TelemetryOutcome::Failed),
                        WorkflowRunNodeStatus::WaitingApproval => {
                            Some(TelemetryOutcome::WaitingApproval)
                        }
                        _ => None,
                    }
                } else if is_human_approve {
                    Some(TelemetryOutcome::Succeeded)
                } else {
                    None
                };

                if let Some(outcome) = outcome {
                    let session_id = if is_human_approve {
                        prev.session_id.or(next_node.session_id).or_else(|| {
                            find_session_id_by_workflow_run_node_id(
                                conn,
                                transition.state.run.id,
                                &next_node.node_id,
                                prev.attempt,
                            )
                        })
                    } else {
                        prev.session_id.or(next_node.session_id)
                    };
                    let _ = record_attempt_telemetry_with_options(
                        conn,
                        tool_counter,
                        RecordNodeAttemptTelemetryInput {
                            run_id: transition.state.run.id,
                            node_id: next_node.node_id.clone(),
                            attempt: prev.attempt,
                            session_id,
                            team_member_id: next_node.team_member_id,
                            agent_type: next_node
                                .agent_type_snapshot
                                .as_ref()
                                .map(|t| t.as_db_str().to_string()),
                            rework_triggered: 0,
                            rework_reason: None,
                            outcome,
                            started_at: prev.started_at.or(next_node.started_at).unwrap_or(now_ms),
                            finished_at: next_node.finished_at.unwrap_or(now_ms),
                        },
                        !is_human_approve,
                    );
                }
            }
        }

        if let Some(next_node) = next {
            if next_node.attempt > prev.attempt
                && matches!(
                    next_node.status,
                    WorkflowRunNodeStatus::WaitingApproval | WorkflowRunNodeStatus::Failed
                )
            {
                let outcome = match next_node.status {
                    WorkflowRunNodeStatus::WaitingApproval => TelemetryOutcome::WaitingApproval,
                    WorkflowRunNodeStatus::Failed => TelemetryOutcome::Failed,
                    _ => unreachable!(),
                };
                let _ = record_attempt_telemetry_with_options(
                    conn,
                    tool_counter,
                    RecordNodeAttemptTelemetryInput {
                        run_id: transition.state.run.id,
                        node_id: next_node.node_id.clone(),
                        attempt: next_node.attempt,
                        session_id: next_node.session_id,
                        team_member_id: next_node.team_member_id,
                        agent_type: next_node
                            .agent_type_snapshot
                            .as_ref()
                            .map(|t| t.as_db_str().to_string()),
                        rework_triggered: 0,
                        rework_reason: None,
                        outcome,
                        started_at: next_node.started_at.unwrap_or(now_ms),
                        finished_at: next_node.finished_at.unwrap_or(now_ms),
                    },
                    true,
                );
            }
        }
    }
}
