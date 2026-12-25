use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use super::collector::list_run_node_telemetry;
pub use super::run_eval_apply::{apply_run_eval_recommendation, preview_run_eval_recommendation};
use super::run_eval_recommendations::{
    build_recommendations, merge_preserved_applied_recommendations,
};
use super::run_eval_retro::compute_run_eval_retro_advice;
pub use super::run_eval_scoring::RUN_EVAL_PASS_THRESHOLD;
use super::run_eval_scoring::{compute_run_eval_stats, score_run_eval, RunEvalEventRow};
use crate::db::workflow_node_codec::decode_workflow_nodes;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow::WorkflowNodeConfig;
use crate::types::workflow_eval::WorkflowRunEvalRecord;
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunEventType, WorkflowRunStatus};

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

pub fn refresh_terminal_run_evals_for_issue(conn: &Connection, issue_id: i64, now_ms: i64) {
    let Ok(mut stmt) = conn.prepare(
        "SELECT id FROM workflow_runs
         WHERE issue_id = ?1 AND status IN ('completed', 'failed', 'cancelled')
         ORDER BY id ASC",
    ) else {
        return;
    };
    let Ok(rows) = stmt.query_map(params![issue_id], |row| row.get::<_, i64>(0)) else {
        return;
    };
    let repo = WorkflowRunRepository::new(conn);
    for run_id in rows.flatten() {
        if let Ok(Some(detail)) = repo.get_run_detail(run_id) {
            let _ = evaluate_and_persist_run_eval(conn, &detail, now_ms);
        }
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
    let issue_status = load_issue_status(conn, run.issue_id)?;

    let scored = score_run_eval(detail, &telemetry, &events, issue_status.as_deref());
    let existing_recs_json: Option<String> = conn
        .query_row(
            "SELECT recommendations_json FROM workflow_run_evals WHERE run_id = ?1",
            params![run.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| db_err("Failed to query existing run eval recommendations", e))?;
    let workflow_definition_id = run
        .workflow_definition_id
        .unwrap_or(run.snapshot.execution.workflow.id);
    let team_id = run.team_id.unwrap_or(run.snapshot.execution.team.id);
    let template_nodes = load_template_nodes(conn, workflow_definition_id)?;
    let current_max_dispatch_rounds = load_team_max_dispatch_rounds(conn, team_id)?;
    let recommendations = merge_preserved_applied_recommendations(
        build_recommendations(
            detail,
            &telemetry,
            scored.has_circuit_breaker,
            template_nodes.as_deref(),
            current_max_dispatch_rounds,
        ),
        existing_recs_json.as_deref(),
    );
    let dims_json = serde_json::to_string(&scored.dimensions)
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
            scored.total_score,
            i64::from(scored.passed_threshold),
            dims_json,
            recs_json,
            scored.summary,
            now_ms,
        ],
    )
    .map_err(|e| db_err("Failed to persist workflow run eval", e))?;

    get_run_eval_by_run_id(conn, run.id)?
        .ok_or_else(|| val_err("runEvalNotFound", "RunEval record missing after insert."))
}

pub(super) fn load_run_eval_events(
    conn: &Connection,
    run_id: i64,
) -> Result<Vec<RunEvalEventRow>, CommandError> {
    let mut stmt = conn
        .prepare(
            "SELECT node_id, event_type, attempt, payload_json
             FROM workflow_run_events WHERE run_id = ?1 ORDER BY seq ASC",
        )
        .map_err(|e| db_err("Failed to prepare run eval events query", e))?;
    let rows = stmt
        .query_map(params![run_id], |row| {
            let node_id: Option<String> = row.get(0)?;
            let et: String = row.get(1)?;
            let attempt: i64 = row.get(2)?;
            let pj: String = row.get(3)?;
            let event_type =
                WorkflowRunEventType::from_db_str(&et).ok_or(rusqlite::Error::InvalidQuery)?;
            let payload = serde_json::from_str::<serde_json::Value>(&pj)
                .unwrap_or_else(|_| serde_json::json!({}));
            Ok(RunEvalEventRow {
                node_id,
                event_type,
                attempt,
                payload,
            })
        })
        .map_err(|e| db_err("Failed to query run eval events", e))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| db_err("Failed to decode run eval events", e))
}

fn load_issue_status(conn: &Connection, issue_id: i64) -> Result<Option<String>, CommandError> {
    conn.query_row(
        "SELECT status FROM issues WHERE id = ?1",
        params![issue_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| db_err("Failed to query issue status for run eval", e))
}

fn load_template_nodes(
    conn: &Connection,
    workflow_definition_id: i64,
) -> Result<Option<Vec<WorkflowNodeConfig>>, CommandError> {
    let nodes_json: Option<String> = conn
        .query_row(
            "SELECT nodes_json FROM workflow_definitions WHERE id = ?1 AND del = 0",
            params![workflow_definition_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| db_err("Failed to query workflow template nodes", e))?;
    match nodes_json {
        Some(raw) => decode_workflow_nodes(&raw)
            .map(Some)
            .map_err(|e| db_err("Failed to decode workflow template nodes", e)),
        None => Ok(None),
    }
}

fn load_team_max_dispatch_rounds(
    conn: &Connection,
    team_id: i64,
) -> Result<Option<i64>, CommandError> {
    conn.query_row(
        "SELECT max_dispatch_rounds FROM agent_teams WHERE id = ?1 AND del = 0",
        params![team_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| db_err("Failed to query team max_dispatch_rounds", e))
}

fn hydrate_run_eval_stats(
    conn: &Connection,
    record: &mut WorkflowRunEvalRecord,
) -> Result<(), CommandError> {
    let telemetry = list_run_node_telemetry(conn, record.run_id)?;
    let events = load_run_eval_events(conn, record.run_id)?;
    let stats = compute_run_eval_stats(&events, &telemetry);
    record.auto_rework_count = stats.auto_rework_count;
    record.human_reject_count = stats.human_reject_count;
    record.blocking_by_category = stats.blocking_by_category;
    if let Ok(Some(detail)) = WorkflowRunRepository::new(conn).get_run_detail(record.run_id) {
        record.retro_advice =
            compute_run_eval_retro_advice(conn, &detail, &events, &telemetry).ok();
    }
    Ok(())
}

pub fn get_run_eval_by_run_id(
    conn: &Connection,
    run_id: i64,
) -> Result<Option<WorkflowRunEvalRecord>, CommandError> {
    let mut record = conn
        .query_row(
            "SELECT id, run_id, workflow_definition_id, project_id, total_score, passed_threshold,
                    dimensions_json, recommendations_json, summary, created_at
             FROM workflow_run_evals WHERE run_id = ?1",
            params![run_id],
            row_to_run_eval,
        )
        .optional()
        .map_err(|e| db_err("Failed to query workflow run eval", e))?;
    if let Some(ref mut rec) = record {
        hydrate_run_eval_stats(conn, rec)?;
    }
    Ok(record)
}

pub(super) fn get_run_eval_by_id(
    conn: &Connection,
    eval_id: i64,
) -> Result<Option<WorkflowRunEvalRecord>, CommandError> {
    let mut record = conn
        .query_row(
            "SELECT id, run_id, workflow_definition_id, project_id, total_score, passed_threshold,
                    dimensions_json, recommendations_json, summary, created_at
             FROM workflow_run_evals WHERE id = ?1",
            params![eval_id],
            row_to_run_eval,
        )
        .optional()
        .map_err(|e| db_err("Failed to query workflow run eval by id", e))?;
    if let Some(ref mut rec) = record {
        hydrate_run_eval_stats(conn, rec)?;
    }
    Ok(record)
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
        auto_rework_count: 0,
        human_reject_count: 0,
        blocking_by_category: BTreeMap::new(),
        retro_advice: None,
    })
}
