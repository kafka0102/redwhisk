use std::collections::HashMap;

use rusqlite::{params, params_from_iter, Connection, Row};

use super::workflow_run_codec::{decode_json_value, decode_snapshot_payload, encode_json_value};
use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, NewWorkflowRunNodeRecord, WorkflowGateDecision,
    WorkflowRunEventRecord, WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
    WorkflowRunRecord, WorkflowRunStatus, WorkflowWorkspaceMode,
};

pub(super) const RUN_COLUMNS: &str = "id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, parent_run_id, parent_node_id, nesting_depth, directive_rounds_used, last_directive_pair, consecutive_pair_rounds, started_at, finished_at, updated_at";
pub(super) const NODE_COLUMNS: &str = "id, run_id, node_id, node_order, name, node_type, status, attempt, rework_count, max_reworks, reject_to_node_id, require_confirm_after, report_mode, team_member_id, member_name_snapshot, agent_type_snapshot, session_id, gate_decision, gate_reason, summary, gate_result_json, skip_reason, waiting_reason, started_at, finished_at, updated_at";
pub(super) const EVENT_COLUMNS: &str = "seq, run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at";

pub(super) fn insert_node_row(
    connection: &Connection,
    run_id: i64,
    n: &NewWorkflowRunNodeRecord,
) -> rusqlite::Result<()> {
    let gate_result_json = n.gate_result.as_ref().map(encode_json_value).transpose()?;
    connection.execute(
        "INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, attempt, rework_count, max_reworks, reject_to_node_id, require_confirm_after, report_mode, team_member_id, member_name_snapshot, agent_type_snapshot, session_id, gate_decision, gate_reason, summary, gate_result_json, skip_reason, waiting_reason, started_at, finished_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
        params![
            run_id,
            n.node_id,
            n.node_order,
            n.name,
            n.node_type.as_db_str(),
            n.status.as_db_str(),
            n.attempt,
            n.rework_count,
            n.max_reworks,
            n.reject_to_node_id,
            i64::from(n.require_confirm_after),
            n.report_mode.as_db_str(),
            n.team_member_id,
            n.member_name_snapshot,
            n.agent_type_snapshot.as_ref().map(AgentType::as_db_str),
            n.session_id,
            n.gate_decision.map(WorkflowGateDecision::as_db_str),
            n.gate_reason,
            n.summary,
            gate_result_json,
            n.skip_reason,
            n.waiting_reason,
            n.started_at,
            n.finished_at,
            n.updated_at,
        ],
    )?;
    Ok(())
}

pub(super) fn insert_event_row(
    connection: &Connection,
    run_id: i64,
    e: &NewWorkflowRunEventRecord,
) -> rusqlite::Result<i64> {
    let payload_json = encode_json_value(&e.payload)?;
    connection.execute(
        "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            run_id,
            e.issue_id,
            e.project_id,
            e.node_id,
            e.event_type.as_db_str(),
            e.attempt,
            e.rework_count,
            payload_json,
            e.created_at,
        ],
    )?;
    Ok(connection.last_insert_rowid())
}

pub(super) fn load_nodes_for_runs(
    connection: &Connection,
    run_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, Vec<WorkflowRunNodeRecord>>> {
    let mut grouped: HashMap<i64, Vec<WorkflowRunNodeRecord>> = HashMap::new();
    if run_ids.is_empty() {
        return Ok(grouped);
    }
    let placeholders = vec!["?"; run_ids.len()].join(", ");
    let sql = format!("SELECT {NODE_COLUMNS} FROM workflow_run_nodes WHERE run_id IN ({placeholders}) ORDER BY run_id ASC, node_order ASC, id ASC");
    let mut stmt = connection.prepare(&sql)?;
    let nodes = stmt.query_map(params_from_iter(run_ids.iter().copied()), node_from_row)?;
    for node in nodes {
        let node = node?;
        grouped.entry(node.run_id).or_default().push(node);
    }
    Ok(grouped)
}

pub(super) fn load_pending_plan_revision_counts_for_runs(
    connection: &Connection,
    run_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, i64>> {
    let mut counts: HashMap<i64, i64> = HashMap::new();
    if run_ids.is_empty() {
        return Ok(counts);
    }
    let placeholders = vec!["?"; run_ids.len()].join(", ");
    let sql = format!(
        "SELECT run_id, COUNT(*) FROM workflow_plan_revisions WHERE run_id IN ({placeholders}) AND status = 'pending_approval' GROUP BY run_id"
    );
    let mut stmt = connection.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(run_ids.iter().copied()), |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (run_id, count) = row?;
        counts.insert(run_id, count);
    }
    Ok(counts)
}

pub fn format_initial_issue_prompt(
    issue_number: i64,
    issue_title: &str,
    issue_description: &str,
    source_context_summary: Option<&str>,
) -> String {
    let mut parts = vec![format!("Issue #{issue_number}: {issue_title}")];
    let description = issue_description.trim();
    if !description.is_empty() {
        parts.push(format!("Description:\n{description}"));
    }
    if let Some(summary) = source_context_summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(format!("Context from previous session:\n{summary}"));
    }
    parts.join("\n\n")
}

pub(super) fn load_issue_prompts_for_runs(
    connection: &Connection,
    runs: &[WorkflowRunRecord],
) -> rusqlite::Result<HashMap<i64, String>> {
    let mut prompts = HashMap::new();
    if runs.is_empty() {
        return Ok(prompts);
    }
    let mut issue_ids: Vec<i64> = runs.iter().map(|r| r.issue_id).collect();
    issue_ids.sort_unstable();
    issue_ids.dedup();
    let placeholders = vec!["?"; issue_ids.len()].join(", ");
    let sql = format!(
        "SELECT id, number, title, description FROM issues WHERE id IN ({placeholders}) AND del = 0"
    );
    let mut stmt = connection.prepare(&sql)?;
    let mut issues_by_id: HashMap<i64, (i64, String, String)> = HashMap::new();
    let rows = stmt.query_map(params_from_iter(issue_ids.iter().copied()), |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (id, number, title, description) = row?;
        issues_by_id.insert(id, (number, title, description));
    }
    for run in runs {
        if let Some((number, title, description)) = issues_by_id.get(&run.issue_id) {
            prompts.insert(
                run.id,
                format_initial_issue_prompt(
                    *number,
                    title,
                    description,
                    run.snapshot.source_context_summary.as_deref(),
                ),
            );
        }
    }
    Ok(prompts)
}

fn db_enum<T>(raw: String, parse: fn(&str) -> Option<T>) -> rusqlite::Result<T> {
    parse(&raw).ok_or(rusqlite::Error::InvalidQuery)
}

fn db_opt_enum<T>(
    raw: Option<String>,
    parse: fn(&str) -> Option<T>,
) -> rusqlite::Result<Option<T>> {
    raw.as_deref()
        .map(|s| parse(s).ok_or(rusqlite::Error::InvalidQuery))
        .transpose()
}

pub(super) fn run_from_row(row: &Row<'_>) -> rusqlite::Result<WorkflowRunRecord> {
    let snapshot_json: String = row.get(7)?;
    Ok(WorkflowRunRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        issue_id: row.get(2)?,
        workflow_definition_id: row.get(3)?,
        team_id: row.get(4)?,
        workflow_name_snapshot: row.get(5)?,
        team_name_snapshot: row.get(6)?,
        snapshot: decode_snapshot_payload(&snapshot_json)?,
        status: db_enum(row.get(8)?, WorkflowRunStatus::from_db_str)?,
        revision: row.get(9)?,
        active_node_id: row.get(10)?,
        anchor_session_id: row.get(11)?,
        source_session_id: row.get(12)?,
        workspace_mode: db_enum(row.get(13)?, WorkflowWorkspaceMode::from_db_str)?,
        workspace_path: row.get(14)?,
        target_branch: row.get(15)?,
        parent_run_id: row.get(16)?,
        parent_node_id: row.get(17)?,
        nesting_depth: row.get(18)?,
        directive_rounds_used: row.get(19)?,
        last_directive_pair: row.get(20)?,
        consecutive_pair_rounds: row.get(21)?,
        started_at: row.get(22)?,
        finished_at: row.get(23)?,
        updated_at: row.get(24)?,
    })
}

pub(super) fn node_from_row(row: &Row<'_>) -> rusqlite::Result<WorkflowRunNodeRecord> {
    let gate_result_json: Option<String> = row.get(20)?;
    Ok(WorkflowRunNodeRecord {
        id: row.get(0)?,
        run_id: row.get(1)?,
        node_id: row.get(2)?,
        node_order: row.get(3)?,
        name: row.get(4)?,
        node_type: db_enum(row.get(5)?, WorkflowNodeType::from_db_str)?,
        status: db_enum(row.get(6)?, WorkflowRunNodeStatus::from_db_str)?,
        attempt: row.get(7)?,
        rework_count: row.get(8)?,
        max_reworks: row.get(9)?,
        reject_to_node_id: row.get(10)?,
        require_confirm_after: row.get::<_, i64>(11)? != 0,
        report_mode: db_enum(row.get(12)?, WorkflowReportMode::from_db_str)?,
        team_member_id: row.get(13)?,
        member_name_snapshot: row.get(14)?,
        agent_type_snapshot: db_opt_enum(row.get(15)?, AgentType::from_db_str)?,
        session_id: row.get(16)?,
        gate_decision: db_opt_enum(row.get(17)?, WorkflowGateDecision::from_db_str)?,
        gate_reason: row.get(18)?,
        summary: row.get(19)?,
        gate_result: gate_result_json
            .as_deref()
            .map(decode_json_value)
            .transpose()?,
        skip_reason: row.get(21)?,
        waiting_reason: row.get(22)?,
        started_at: row.get(23)?,
        finished_at: row.get(24)?,
        updated_at: row.get(25)?,
    })
}

pub(super) fn event_from_row(row: &Row<'_>) -> rusqlite::Result<WorkflowRunEventRecord> {
    let payload_json: String = row.get(8)?;
    Ok(WorkflowRunEventRecord {
        seq: row.get(0)?,
        run_id: row.get(1)?,
        issue_id: row.get(2)?,
        project_id: row.get(3)?,
        node_id: row.get(4)?,
        event_type: db_enum(row.get(5)?, WorkflowRunEventType::from_db_str)?,
        attempt: row.get(6)?,
        rework_count: row.get(7)?,
        payload: decode_json_value(&payload_json)?,
        created_at: row.get(9)?,
    })
}
