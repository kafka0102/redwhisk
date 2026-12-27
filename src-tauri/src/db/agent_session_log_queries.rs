use rusqlite::{params, Connection};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionLogReferenceRow {
    pub id: i64,
    pub status: String,
    pub log_path: String,
    pub runtime_log_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlainArchiveLogRow {
    pub id: i64,
    pub log_path: String,
}

pub fn list_active_session_log_references(
    connection: &Connection,
) -> rusqlite::Result<Vec<SessionLogReferenceRow>> {
    let mut stmt = connection.prepare(
        "SELECT id, status, log_path, runtime_log_path
         FROM agent_sessions
         WHERE del = 0",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(SessionLogReferenceRow {
            id: row.get(0)?,
            status: row.get(1)?,
            log_path: row.get(2)?,
            runtime_log_path: row.get(3)?,
        })
    })?;
    rows.collect()
}

pub fn list_plain_archive_jsonl_sessions(
    connection: &Connection,
) -> rusqlite::Result<Vec<PlainArchiveLogRow>> {
    let mut stmt = connection.prepare(
        "SELECT id, log_path
         FROM agent_sessions
         WHERE del = 0
           AND (log_path LIKE '%/session-logs/archive/%' OR log_path LIKE '%\\session-logs\\archive\\%')
           AND LOWER(log_path) LIKE '%.jsonl'",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(PlainArchiveLogRow {
            id: row.get(0)?,
            log_path: row.get(1)?,
        })
    })?;
    rows.collect()
}

pub fn update_archive_log_path_if_matches(
    connection: &Connection,
    session_id: i64,
    old_path: &str,
    new_path: &str,
) -> rusqlite::Result<bool> {
    let changed = connection.execute(
        "UPDATE agent_sessions
         SET log_path = ?1
         WHERE id = ?2 AND del = 0 AND log_path = ?3",
        params![new_path, session_id, old_path],
    )?;
    Ok(changed == 1)
}
