use std::collections::HashMap;

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

use super::issue_attachment_repository::issue_attachment_from_row;
use super::issue_external_ref_repository::IssueMirrorProjection;
use super::issue_session_query::{add_status_count, ISSUE_SELECT_SQL, ISSUE_SOURCE_VISIBILITY_SQL};
use super::project_label_links_repository::{LabelLinkIds, ProjectLabelLinksRepository};
use super::project_label_repository::{project_label_from_row, ProjectLabelRow};
use crate::types::agent_session::{AgentSessionAttention, AgentSessionStatus};
use crate::types::issue::{
    issue_status_from_str, issue_status_to_str, IssueAttachmentRecord, IssueRecord, IssueStatus,
    IssueStatusTotals,
};

pub(crate) const BATCH_ID_CHUNK_SIZE: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoardScopeState {
    Empty,
    Missing(i64),
    Active { has_mixed: bool },
}

#[derive(Debug, Clone)]
pub(crate) struct RawBoardIssueRow {
    pub issue: IssueRecord,
    pub projection: IssueMirrorProjection,
}

pub(crate) fn resolve_board_scope_state(
    connection: &Connection,
    project_id: Option<i64>,
) -> rusqlite::Result<BoardScopeState> {
    match project_id {
        Some(project_id) => {
            let mode: Option<String> = connection
                .query_row(
                    "SELECT issue_source_mode FROM projects WHERE id = ?1 AND removed_at IS NULL",
                    params![project_id],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(match mode {
                Some(mode) => BoardScopeState::Active {
                    has_mixed: mode == "mixed",
                },
                None => BoardScopeState::Missing(project_id),
            })
        }
        None => {
            let (active_count, mixed_count): (i64, i64) = connection.query_row(
                "SELECT COUNT(*),
                        COALESCE(SUM(CASE WHEN issue_source_mode = 'mixed' THEN 1 ELSE 0 END), 0)
                 FROM projects
                 WHERE removed_at IS NULL AND hidden_in_all = 0",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            if active_count == 0 {
                Ok(BoardScopeState::Empty)
            } else {
                Ok(BoardScopeState::Active {
                    has_mixed: mixed_count > 0,
                })
            }
        }
    }
}

pub(crate) fn query_board_rows(
    connection: &Connection,
    project_id: Option<i64>,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
    per_status_limit: Option<i64>,
) -> rusqlite::Result<Vec<RawBoardIssueRow>> {
    if let Some(cap) = per_status_limit {
        if cap <= 0 {
            return Ok(Vec::new());
        }
        return query_board_rows_per_status(connection, project_id, source_filter, cap);
    }
    if limit.is_some_and(|value| value <= 0) {
        return Ok(Vec::new());
    }
    query_board_rows_paged(connection, project_id, source_filter, status, limit, offset)
}

pub(crate) fn build_board_per_status_sql(
    project_id: Option<i64>,
    source_filter: Option<&str>,
    per_status_limit: i64,
) -> (String, Vec<Value>) {
    let mut sql = String::from(
        "WITH ranked AS MATERIALIZED (
            SELECT issues.id AS issue_id,
                   ROW_NUMBER() OVER (
                       PARTITION BY issues.status
                       ORDER BY issues.status_changed_at DESC,
                                issues.created_at DESC,
                                issues.project_id ASC,
                                issues.id DESC
                   ) AS lane_rank
            FROM projects
            CROSS JOIN issues ON issues.project_id = projects.id
            WHERE projects.removed_at IS NULL AND issues.del = 0",
    );
    let mut bindings = Vec::new();
    append_scope_where(&mut sql, &mut bindings, project_id, source_filter, None);
    let cap_idx = bindings.len() + 1;
    bindings.push(Value::Integer(per_status_limit));
    sql.push_str("\n        )\n        ");
    sql.push_str(&board_select_sql(
        " FROM ranked\n CROSS JOIN issues ON issues.id = ranked.issue_id",
        true,
    ));
    sql.push_str(&format!(
        "\n WHERE ranked.lane_rank <= ?{cap_idx}
         ORDER BY CASE issues.status
                    WHEN 'planning' THEN 0
                    WHEN 'backlog' THEN 1
                    WHEN 'running' THEN 2
                    WHEN 'review' THEN 3
                    WHEN 'blocked' THEN 4
                    WHEN 'completed' THEN 5
                    WHEN 'cancelled' THEN 6
                    ELSE 7
                  END ASC,
                  issues.status_changed_at DESC,
                  issues.created_at DESC,
                  issues.project_id ASC,
                  issues.id DESC"
    ));
    (sql, bindings)
}

fn query_board_rows_per_status(
    connection: &Connection,
    project_id: Option<i64>,
    source_filter: Option<&str>,
    per_status_limit: i64,
) -> rusqlite::Result<Vec<RawBoardIssueRow>> {
    let (sql, bindings) = build_board_per_status_sql(project_id, source_filter, per_status_limit);
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params_from_iter(bindings.iter()), raw_board_row_from_row)?;
    rows.collect()
}

pub(crate) fn build_board_paged_sql(
    project_id: Option<i64>,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> (String, Vec<Value>) {
    let mut sql = board_select_sql(
        " FROM projects\n CROSS JOIN issues ON issues.project_id = projects.id",
        false,
    );
    sql.push_str(" WHERE projects.removed_at IS NULL AND issues.del = 0");
    let mut bindings = Vec::new();
    let status_str = status.as_ref().map(issue_status_to_str);
    append_scope_where(
        &mut sql,
        &mut bindings,
        project_id,
        source_filter,
        status_str,
    );
    if project_id.is_some() {
        sql.push_str(
            " ORDER BY issues.status_changed_at DESC,
                       issues.created_at DESC,
                       issues.id DESC",
        );
    } else {
        sql.push_str(
            " ORDER BY issues.status_changed_at DESC,
                       issues.created_at DESC,
                       issues.project_id ASC,
                       issues.id DESC",
        );
    }
    append_page_clause(&mut sql, &mut bindings, limit, offset);
    (sql, bindings)
}

fn query_board_rows_paged(
    connection: &Connection,
    project_id: Option<i64>,
    source_filter: Option<&str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> rusqlite::Result<Vec<RawBoardIssueRow>> {
    let (sql, bindings) = build_board_paged_sql(project_id, source_filter, status, limit, offset);
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params_from_iter(bindings.iter()), raw_board_row_from_row)?;
    rows.collect()
}

pub(crate) fn build_board_totals_sql(
    project_id: Option<i64>,
    source_filter: Option<&str>,
) -> (String, Vec<Value>) {
    let mut sql = String::from(
        "SELECT issues.status, COUNT(*) AS count
         FROM projects
         CROSS JOIN issues ON issues.project_id = projects.id
         WHERE projects.removed_at IS NULL AND issues.del = 0",
    );
    let mut bindings = Vec::new();
    append_scope_where(&mut sql, &mut bindings, project_id, source_filter, None);
    sql.push_str(" GROUP BY issues.status");
    (sql, bindings)
}

pub(crate) fn count_board_status_totals(
    connection: &Connection,
    project_id: Option<i64>,
    source_filter: Option<&str>,
) -> rusqlite::Result<IssueStatusTotals> {
    let (sql, bindings) = build_board_totals_sql(project_id, source_filter);
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params_from_iter(bindings.iter()), |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut totals = IssueStatusTotals::default();
    for row in rows {
        let (status, count) = row?;
        add_status_count(&mut totals, &status, count)?;
    }
    Ok(totals)
}

pub(crate) fn list_attachments_by_issue_ids(
    connection: &Connection,
    issue_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, Vec<IssueAttachmentRecord>>> {
    let mut grouped: HashMap<i64, Vec<IssueAttachmentRecord>> = HashMap::new();
    if issue_ids.is_empty() {
        return Ok(grouped);
    }
    for chunk in issue_ids.chunks(BATCH_ID_CHUNK_SIZE) {
        let placeholders = indexed_placeholders(chunk.len(), 1);
        let sql = format!(
            "SELECT id, issue_id, display_name, stored_name, relative_path, absolute_path,
                    mime_type, file_size, kind, is_previewable, created_at
             FROM issue_attachments
             WHERE issue_id IN ({placeholders})
             ORDER BY issue_id ASC, created_at ASC, id ASC"
        );
        let bindings = chunk.iter().copied().map(Value::Integer);
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(bindings), issue_attachment_from_row)?;
        for row in rows {
            let attachment = row?;
            grouped
                .entry(attachment.issue_id)
                .or_default()
                .push(attachment);
        }
    }
    Ok(grouped)
}

pub(crate) fn list_latest_pull_request_urls_by_issue_ids(
    connection: &Connection,
    issue_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, String>> {
    let mut urls = HashMap::new();
    if issue_ids.is_empty() {
        return Ok(urls);
    }
    for chunk in issue_ids.chunks(BATCH_ID_CHUNK_SIZE) {
        let placeholders = indexed_placeholders(chunk.len(), 1);
        let sql = format!(
            "SELECT issue_id, url
             FROM issue_pull_requests
             WHERE issue_id IN ({placeholders})
             ORDER BY created_at DESC"
        );
        let bindings = chunk.iter().copied().map(Value::Integer);
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(bindings), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (issue_id, url) = row?;
            urls.entry(issue_id).or_insert(url);
        }
    }
    Ok(urls)
}

pub(crate) fn list_labels_by_ids(
    connection: &Connection,
    label_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, ProjectLabelRow>> {
    let mut labels = HashMap::new();
    if label_ids.is_empty() {
        return Ok(labels);
    }
    for chunk in label_ids.chunks(BATCH_ID_CHUNK_SIZE) {
        let placeholders = indexed_placeholders(chunk.len(), 1);
        let sql = format!(
            "SELECT id, name, scope, project_id, color, workflow_skill, del
             FROM project_labels
             WHERE id IN ({placeholders})"
        );
        let bindings = chunk.iter().copied().map(Value::Integer);
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(bindings), project_label_from_row)?;
        for row in rows {
            let label = row?;
            labels.insert(label.id, label);
        }
    }
    Ok(labels)
}

pub(crate) fn list_label_links_by_ids(
    connection: &Connection,
    label_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, LabelLinkIds>> {
    let mut links = HashMap::new();
    if label_ids.is_empty() {
        return Ok(links);
    }
    let repository = ProjectLabelLinksRepository::new(connection);
    for chunk in label_ids.chunks(BATCH_ID_CHUNK_SIZE) {
        links.extend(repository.get_links_for_labels(chunk)?);
    }
    Ok(links)
}

fn board_select_sql(from_clause: &str, include_projects_join: bool) -> String {
    let extra_columns = ",\n    issues.source,\n    refs.provider,\n    refs.external_number,\n    refs.remote_state,\n    refs.remote_labels_json,\n    refs.sync_status,\n    refs.remote_closed_while_running,\n    refs.remote_reopened,\n    refs.remote_assignees_json\n";
    let mut sql =
        ISSUE_SELECT_SQL.replacen(" FROM issues", &format!("{extra_columns}{from_clause}"), 1);
    if !include_projects_join {
        sql = sql.replacen(
            "\n INNER JOIN projects\n   ON projects.id = issues.project_id",
            "",
            1,
        );
    }
    format!("{sql}\n LEFT JOIN issue_external_refs AS refs\n   ON refs.issue_id = issues.id")
}

fn append_scope_where(
    sql: &mut String,
    bindings: &mut Vec<Value>,
    project_id: Option<i64>,
    source_filter: Option<&str>,
    status: Option<&str>,
) {
    match project_id {
        Some(project_id) => {
            let idx = bindings.len() + 1;
            sql.push_str(&format!(" AND issues.project_id = ?{idx}"));
            bindings.push(Value::Integer(project_id));
        }
        None => {
            sql.push_str(" AND projects.hidden_in_all = 0");
        }
    }
    sql.push_str(ISSUE_SOURCE_VISIBILITY_SQL);
    if let Some(source) = source_filter {
        let idx = bindings.len() + 1;
        sql.push_str(&format!(
            " AND (projects.issue_source_mode != 'mixed' OR issues.source = ?{idx})"
        ));
        bindings.push(Value::Text(source.to_string()));
    }
    if let Some(status) = status {
        let idx = bindings.len() + 1;
        sql.push_str(&format!(" AND issues.status = ?{idx}"));
        bindings.push(Value::Text(status.to_string()));
    }
}

fn append_page_clause(
    sql: &mut String,
    bindings: &mut Vec<Value>,
    limit: Option<i64>,
    offset: Option<i64>,
) {
    match (limit, offset) {
        (Some(limit), offset) => {
            let idx = bindings.len() + 1;
            sql.push_str(&format!(" LIMIT ?{idx}"));
            bindings.push(Value::Integer(limit.max(0)));
            if let Some(offset) = offset {
                let offset_idx = bindings.len() + 1;
                sql.push_str(&format!(" OFFSET ?{offset_idx}"));
                bindings.push(Value::Integer(offset.max(0)));
            }
        }
        (None, Some(offset)) => {
            let offset_idx = bindings.len() + 1;
            sql.push_str(&format!(" LIMIT -1 OFFSET ?{offset_idx}"));
            bindings.push(Value::Integer(offset.max(0)));
        }
        (None, None) => {}
    }
}

fn indexed_placeholders(count: usize, start_index: usize) -> String {
    (0..count)
        .map(|offset| format!("?{}", start_index + offset))
        .collect::<Vec<_>>()
        .join(", ")
}

fn raw_board_row_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RawBoardIssueRow> {
    let issue = IssueRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        attachments: Vec::new(),
        labels: Vec::new(),
        label_ids: parse_label_ids_json(&row.get::<_, String>(14)?)?,
        status: issue_status_from_str(&row.get::<_, String>(4)?)?,
        linked_session_id: row.get(5)?,
        linked_session_status: row
            .get::<_, Option<String>>(6)?
            .map(|value| agent_session_status_from_str(&value))
            .transpose()?,
        linked_session_attention: row
            .get::<_, Option<String>>(7)?
            .map(|value| agent_session_attention_from_str(&value))
            .transpose()?,
        linked_session_log_path: row.get(8)?,
        linked_session_latest_output: row.get(9)?,
        linked_session_agent_profile_id: row.get(10)?,
        linked_session_display_mode: row.get(11)?,
        linked_session_provider_session_id: row.get(12)?,
        linked_session_agent_type: row.get(13)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        number: row.get(17)?,
        status_changed_at: row.get(18)?,
        parent_issue_id: row.get(19)?,
        stage: row.get(20)?,
    };
    let projection = IssueMirrorProjection {
        source: row.get(21)?,
        provider: row.get(22)?,
        external_number: row.get(23)?,
        remote_state: row.get(24)?,
        remote_labels_json: row.get(25)?,
        sync_status: row.get(26)?,
        remote_closed_while_running: row.get::<_, Option<i64>>(27)?.unwrap_or(0) != 0,
        remote_reopened: row.get::<_, Option<i64>>(28)?.unwrap_or(0) != 0,
        remote_assignees_json: row.get(29)?,
    };
    Ok(RawBoardIssueRow { issue, projection })
}

fn parse_label_ids_json(value: &str) -> rusqlite::Result<Vec<i64>> {
    serde_json::from_str::<Vec<i64>>(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(14, rusqlite::types::Type::Text, Box::new(error))
    })
}

fn agent_session_status_from_str(value: &str) -> rusqlite::Result<AgentSessionStatus> {
    match value {
        "running" => Ok(AgentSessionStatus::Running),
        "closed" => Ok(AgentSessionStatus::Closed),
        "crashed" => Ok(AgentSessionStatus::Crashed),
        "stopped" => Ok(AgentSessionStatus::Stopped),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

fn agent_session_attention_from_str(value: &str) -> rusqlite::Result<AgentSessionAttention> {
    match value {
        "none" => Ok(AgentSessionAttention::None),
        "requested" => Ok(AgentSessionAttention::Requested),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}
