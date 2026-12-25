use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};

use super::retro_evidence::{read_bounded_sanitized_log_lines, EvidenceAggregator};
use crate::features::workflow::engine::sanitize::redact_secret_text;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow_eval::{
    GenerateRetroReportInput, ListRetroReportsInput, RetroReportRecord, RetroScope,
    TelemetryOutcome, WorkflowRunNodeTelemetryRecord,
};

fn db_err(context: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        format!("{context}: {err}"),
    )
    .with_reason("queryFailed")
}

fn val_err(reason: &'static str, msg: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, msg).with_reason(reason)
}

fn require_project_exists(conn: &Connection, project_id: i64) -> Result<(), CommandError> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM projects WHERE id = ?1 AND removed_at IS NULL",
            params![project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| db_err("Failed to query project", e))?;
    if exists.is_none() {
        return Err(CommandError::new(
            CommandErrorCode::ProjectNotFound,
            "Project not found.",
        ));
    }
    Ok(())
}

pub fn is_high_friction_telemetry(row: &WorkflowRunNodeTelemetryRecord) -> bool {
    row.rework_triggered > 0
        || matches!(
            row.outcome,
            TelemetryOutcome::Failed | TelemetryOutcome::WaitingApproval
        )
        || row.tool_calls_failed >= 3
        || row.processing_ms >= 300_000
}

pub fn generate_retro_report(
    conn: &Connection,
    input: GenerateRetroReportInput,
    now_ms: i64,
) -> Result<RetroReportRecord, CommandError> {
    require_project_exists(conn, input.project_id)?;

    let scope = if let Some(run_id) = input.run_id {
        let run_project: Option<i64> = conn
            .query_row(
                "SELECT project_id FROM workflow_runs WHERE id = ?1",
                params![run_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| db_err("Failed to query workflow run", e))?;
        let Some(run_pid) = run_project else {
            return Err(val_err(
                "workflowRunNotFound",
                "Workflow run was not found.",
            ));
        };
        if run_pid != input.project_id {
            return Err(val_err(
                "workflowRunNotInProject",
                "Workflow run does not belong to this project.",
            ));
        }
        RetroScope::SingleRun
    } else {
        if let Some(wf_id) = input.workflow_definition_id {
            let wf_exists: Option<i64> = conn
                .query_row(
                    "SELECT id FROM workflow_definitions WHERE id = ?1",
                    params![wf_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| db_err("Failed to query workflow definition", e))?;
            if wf_exists.is_none() {
                return Err(val_err(
                    "workflowDefinitionNotFound",
                    "Workflow definition was not found.",
                ));
            }
        }
        RetroScope::WorkflowAggregate
    };

    let rows = query_scoped_telemetry(
        conn,
        input.project_id,
        input.workflow_definition_id,
        input.run_id,
    )?;
    let mut sessions_high: HashMap<i64, Vec<&WorkflowRunNodeTelemetryRecord>> = HashMap::new();
    let mut clean_session_ids: BTreeSet<i64> = BTreeSet::new();
    let mut all_session_ids_in_high: BTreeSet<i64> = BTreeSet::new();

    for row in &rows {
        if let Some(sid) = row.session_id {
            if is_high_friction_telemetry(row) {
                all_session_ids_in_high.insert(sid);
                sessions_high.entry(sid).or_default().push(row);
            }
        }
    }
    for row in &rows {
        if let Some(sid) = row.session_id {
            if !all_session_ids_in_high.contains(&sid) {
                clean_session_ids.insert(sid);
            }
        }
    }

    let analyzed_session_count = all_session_ids_in_high.len() as i64;
    let skipped_clean_session_count = clean_session_ids.len() as i64;

    let mut aggregator = EvidenceAggregator::default();
    for row in rows.iter().filter(|r| is_high_friction_telemetry(r)) {
        aggregator.ingest_telemetry_row(row);
    }

    // 仅对高摩擦 Session 读取受限脱敏日志；干净 Session 严禁查询/打开日志文件。
    for (&sid, tel_rows) in &sessions_high {
        let paths = query_session_log_paths(conn, sid)?;
        let run_ids: Vec<i64> = tel_rows.iter().map(|r| r.run_id).collect();
        for path_str in paths {
            let lines = read_bounded_sanitized_log_lines(Path::new(&path_str));
            for line in lines {
                aggregator.ingest_log_line(sid, &run_ids, &line);
            }
        }
    }

    let dimensions = aggregator.into_buckets();
    let total_evidence: i64 = dimensions.iter().map(|d| d.evidence_count).sum();
    let summary = format!(
        "Analyzed {analyzed_session_count} high-friction session(s), skipped {skipped_clean_session_count} clean session(s), extracted {total_evidence} deduplicated evidence item(s)."
    );
    let dims_json = serde_json::to_string(&dimensions)
        .map_err(|e| db_err("Failed to serialize retro dimensions", e))?;

    conn.execute(
        "INSERT INTO retro_reports (
            project_id, workflow_definition_id, run_id, scope,
            analyzed_session_count, skipped_clean_session_count,
            dimensions_json, summary, deep_dive_session_id, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
        params![
            input.project_id,
            input.workflow_definition_id,
            input.run_id,
            scope.as_db_str(),
            analyzed_session_count,
            skipped_clean_session_count,
            dims_json,
            summary,
            now_ms,
        ],
    )
    .map_err(|e| db_err("Failed to persist retro report", e))?;

    let report_id = conn.last_insert_rowid();
    get_retro_report_by_id(conn, report_id)?
        .ok_or_else(|| val_err("retroReportNotFound", "Retro report missing after insert."))
}

pub fn get_retro_report_by_id(
    conn: &Connection,
    report_id: i64,
) -> Result<Option<RetroReportRecord>, CommandError> {
    conn.query_row(
        "SELECT id, project_id, workflow_definition_id, run_id, scope,
                analyzed_session_count, skipped_clean_session_count,
                dimensions_json, summary, deep_dive_session_id, created_at
         FROM retro_reports WHERE id = ?1",
        params![report_id],
        row_to_retro_report,
    )
    .optional()
    .map_err(|e| db_err("Failed to query retro report", e))
}

pub fn list_retro_reports(
    conn: &Connection,
    input: ListRetroReportsInput,
) -> Result<Vec<RetroReportRecord>, CommandError> {
    require_project_exists(conn, input.project_id)?;
    let mut clauses = vec!["project_id = ?".to_string()];
    let mut args: Vec<Value> = vec![Value::Integer(input.project_id)];
    if let Some(wf_id) = input.workflow_definition_id {
        clauses.push("workflow_definition_id = ?".to_string());
        args.push(Value::Integer(wf_id));
    }
    if let Some(run_id) = input.run_id {
        clauses.push("run_id = ?".to_string());
        args.push(Value::Integer(run_id));
    }
    let limit = input.limit.unwrap_or(50).clamp(1, 200);
    args.push(Value::Integer(limit));
    let sql = format!(
        "SELECT id, project_id, workflow_definition_id, run_id, scope,
                analyzed_session_count, skipped_clean_session_count,
                dimensions_json, summary, deep_dive_session_id, created_at
         FROM retro_reports
         WHERE {}
         ORDER BY created_at DESC, id DESC
         LIMIT ?",
        clauses.join(" AND ")
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| db_err("Failed to prepare retro report list query", e))?;
    let rows = stmt
        .query_map(params_from_iter(args), row_to_retro_report)
        .map_err(|e| db_err("Failed to list retro reports", e))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| db_err("Failed to decode retro reports", e))
}

pub fn build_deep_dive_prompt(report: &RetroReportRecord) -> String {
    let mut lines = vec![
        format!("Retro Report #{} ({})", report.id, report.scope.as_db_str()),
        format!("Summary: {}", redact_secret_text(&report.summary)),
        "Please analyze the 7-dimension deduplicated high-friction evidence below and propose concrete fixes for AGENTS.md, automation checks, and workflow templates:".to_string(),
    ];
    for bucket in &report.dimensions {
        let dim_name = serde_json::to_string(&bucket.dimension)
            .unwrap_or_default()
            .trim_matches('"')
            .to_string();
        lines.push(format!(
            "\n## Dimension `{dim_name}` ({} item(s))",
            bucket.evidence_count
        ));
        for item in &bucket.items {
            lines.push(format!(
                "- [{}] target={} hits={} | {}",
                item.pattern_key,
                item.target_hint,
                item.hit_session_count,
                redact_secret_text(&item.summary)
            ));
            for ex in &item.sample_excerpts {
                lines.push(format!("  > {}", redact_secret_text(ex)));
            }
        }
    }
    redact_secret_text(&lines.join("\n"))
}

fn row_to_retro_report(row: &rusqlite::Row<'_>) -> rusqlite::Result<RetroReportRecord> {
    let scope_str: String = row.get(4)?;
    let scope = RetroScope::from_db_str(&scope_str).ok_or(rusqlite::Error::InvalidQuery)?;
    let dims_json: String = row.get(7)?;
    let dimensions = serde_json::from_str(&dims_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(RetroReportRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        workflow_definition_id: row.get(2)?,
        run_id: row.get(3)?,
        scope,
        analyzed_session_count: row.get(5)?,
        skipped_clean_session_count: row.get(6)?,
        dimensions,
        summary: row.get(8)?,
        deep_dive_session_id: row.get(9)?,
        created_at: row.get(10)?,
    })
}

fn query_scoped_telemetry(
    conn: &Connection,
    project_id: i64,
    workflow_definition_id: Option<i64>,
    run_id: Option<i64>,
) -> Result<Vec<WorkflowRunNodeTelemetryRecord>, CommandError> {
    let mut clauses = vec!["r.project_id = ?".to_string()];
    let mut args: Vec<Value> = vec![Value::Integer(project_id)];
    if let Some(wf_id) = workflow_definition_id {
        clauses.push("r.workflow_definition_id = ?".to_string());
        args.push(Value::Integer(wf_id));
    }
    if let Some(rid) = run_id {
        clauses.push("t.run_id = ?".to_string());
        args.push(Value::Integer(rid));
    }
    let sql = format!(
        "SELECT t.id, t.run_id, t.node_id, t.attempt, t.session_id, t.team_member_id, t.agent_type,
                t.processing_ms, t.token_input, t.token_output, t.token_cache,
                t.tool_calls_total, t.tool_calls_failed, t.rework_triggered, t.rework_reason,
                t.outcome, t.started_at, t.finished_at
         FROM workflow_run_node_telemetry t
         JOIN workflow_runs r ON r.id = t.run_id
         WHERE {}
         ORDER BY t.id ASC",
        clauses.join(" AND ")
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| db_err("Failed to prepare scoped telemetry query", e))?;
    let rows = stmt
        .query_map(params_from_iter(args), |row| {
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
        })
        .map_err(|e| db_err("Failed to query scoped telemetry", e))?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| db_err("Failed to decode scoped telemetry", e))
}

pub(super) fn query_session_log_paths(
    conn: &Connection,
    session_id: i64,
) -> Result<Vec<String>, CommandError> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT log_path, runtime_log_path FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| db_err("Failed to query session log paths", e))?;
    let mut out = Vec::new();
    if let Some((log_path, runtime_log_path)) = row {
        for candidate in [runtime_log_path, Some(log_path)].into_iter().flatten() {
            let trimmed = candidate.trim();
            if !trimmed.is_empty() && !out.iter().any(|p| p == trimmed) {
                out.push(trimmed.to_string());
            }
        }
    }
    Ok(out)
}
