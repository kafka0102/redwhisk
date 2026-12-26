use rusqlite::{params, Connection};

use super::agent_session_repository::{
    agent_session_list_row_from_row, agent_session_status_to_str, AgentSessionListRow,
};
use super::issue_session_query::AGENT_SESSION_LIST_SELECT_SQL;
use crate::types::agent_session::AgentSessionStatus;

pub(crate) struct CrossProjectSessionListRow {
    pub project_name: String,
    pub project_repo_path: String,
    pub row: AgentSessionListRow,
}

fn cross_project_select_sql() -> String {
    let base = AGENT_SESSION_LIST_SELECT_SQL.replacen(
        " FROM agent_sessions",
        ",\n    projects.name AS project_name,\n    projects.repo_path AS project_repo_path\n FROM agent_sessions",
        1,
    );
    format!("{base}\n INNER JOIN projects ON projects.id = agent_sessions.project_id")
}

fn cross_project_row_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<CrossProjectSessionListRow> {
    let session_row = agent_session_list_row_from_row(row)?;
    let project_name: String = row.get(45)?;
    let project_repo_path: String = row.get(46)?;
    Ok(CrossProjectSessionListRow {
        project_name,
        project_repo_path,
        row: session_row,
    })
}

/// Read-only global query for all non-removed projects (keeps `hidden_in_all = 1`).
pub(crate) fn list_active_project_sessions_with_status(
    conn: &Connection,
    status: Option<&AgentSessionStatus>,
) -> rusqlite::Result<Vec<CrossProjectSessionListRow>> {
    let select = cross_project_select_sql();
    let status_clause = if status.is_some() {
        "AND agent_sessions.status = ?1"
    } else {
        ""
    };
    let sql = format!(
        "{select}
         WHERE projects.removed_at IS NULL
           AND agent_sessions.del = 0
           {status_clause}
         ORDER BY COALESCE(agent_sessions.list_inserted_at, agent_sessions.started_at) DESC,
                  agent_sessions.id DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = match status {
        Some(status) => stmt.query_map(
            params![agent_session_status_to_str(status)],
            cross_project_row_from_row,
        )?,
        None => stmt.query_map([], cross_project_row_from_row)?,
    };
    rows.collect()
}

/// Read-only global query for session monitor:
/// 1. Returns all active `running` sessions ordered by `last_active_at DESC, id DESC`.
/// 2. Only when no running session exists, returns up to `recent_limit` most recent sessions.
pub(crate) fn list_monitored_agent_sessions_global(
    conn: &Connection,
    recent_limit: usize,
) -> rusqlite::Result<Vec<CrossProjectSessionListRow>> {
    let select = cross_project_select_sql();
    let running_sql = format!(
        "{select}
         WHERE projects.removed_at IS NULL
           AND agent_sessions.del = 0
           AND agent_sessions.status = 'running'
         ORDER BY agent_sessions.last_active_at DESC, agent_sessions.id DESC"
    );
    let mut running_stmt = conn.prepare(&running_sql)?;
    let running = running_stmt
        .query_map([], cross_project_row_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !running.is_empty() {
        return Ok(running);
    }

    let recent_sql = format!(
        "{select}
         WHERE projects.removed_at IS NULL
           AND agent_sessions.del = 0
         ORDER BY agent_sessions.last_active_at DESC, agent_sessions.id DESC
         LIMIT ?1"
    );
    let mut recent_stmt = conn.prepare(&recent_sql)?;
    let recent = recent_stmt
        .query_map(params![recent_limit as i64], cross_project_row_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(recent)
}
