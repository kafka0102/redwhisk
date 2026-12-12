use rusqlite::{params, Transaction};

use super::agent_session_repository::AgentSessionRepository;
use super::issue_repository::IssueRepository;
use crate::types::agent_session::AgentSessionRecord;
use crate::types::issue::{issue_status_to_str, IssueRecord, IssueStatus};

pub struct IssueStageRepository;

impl IssueStageRepository {
    /// 在事务内插入远端同步的镜像 Issue，直接写入指定状态、`source = 'remote'` 与导入时间戳。
    pub fn insert_remote_mirror_in_transaction(
        transaction: &Transaction<'_>,
        project_id: i64,
        title: &str,
        description: &str,
        status: IssueStatus,
        imported_at_ms: i64,
    ) -> rusqlite::Result<i64> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO issues (
                project_id, number, title, description, label_ids, status, source,
                created_at, updated_at, status_changed_at
             ) VALUES (?1, ?2, ?3, ?4, '[]', ?5, 'remote', ?6, ?6, ?6)",
            params![
                project_id,
                number,
                title,
                description,
                issue_status_to_str(&status),
                imported_at_ms,
            ],
        )?;
        Ok(transaction.last_insert_rowid())
    }

    /// 在事务内插入指定初始阶段（`planning` 或 `backlog`）的新建 Issue。
    pub fn insert_issue_with_status_in_transaction(
        transaction: &Transaction<'_>,
        project_id: i64,
        title: &str,
        description: &str,
        label_ids_json: &str,
        status: IssueStatus,
    ) -> rusqlite::Result<IssueRecord> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO issues (
                project_id, number, title, description, label_ids, status,
                created_at, updated_at, status_changed_at
             ) VALUES (
                ?1,
                ?2,
                ?3,
                ?4,
                ?5,
                ?6,
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
             )",
            params![
                project_id,
                number,
                title,
                description,
                label_ids_json,
                issue_status_to_str(&status),
            ],
        )?;
        let id = transaction.last_insert_rowid();
        IssueRepository::find_by_id_in_transaction(transaction, id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    /// 将任意未关闭且未软删的关联 Session（包含已有 `closed_at` 的 `stopped` / `crashed`）统一收敛为 `closed`。
    pub fn close_non_closed_session_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        closed_at: i64,
    ) -> rusqlite::Result<Option<AgentSessionRecord>> {
        let changed = transaction.execute(
            "UPDATE agent_sessions
             SET status = 'closed',
                 is_turn_running = 0,
                 turn_ended_at = NULL,
                 turn_started_at = NULL,
                 last_active_at = MAX(last_active_at + 1, ?2),
                 closed_at = COALESCE(closed_at, ?2)
             WHERE id = ?1 AND status != 'closed' AND del = 0",
            params![session_id, closed_at],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        AgentSessionRepository::find_by_id_in_transaction(transaction, session_id)
    }
}
