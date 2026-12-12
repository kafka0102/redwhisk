use rusqlite::{params, Transaction};

use crate::types::issue::{issue_status_to_str, IssueStatus};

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
}
