use rusqlite::{
    params, params_from_iter, types::Value, Connection, OptionalExtension, Transaction,
};

use crate::types::agent_session::WorktreeOwner;
use crate::types::agent_session_multi::ManagedWorktreeStatus;

const MANAGED_WORKTREE_COLUMNS: &str = "id, project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at, cleaned_at";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedWorktreeRecord {
    pub id: i64,
    pub project_id: i64,
    pub issue_id: Option<i64>,
    pub workspace_path: String,
    pub workspace_branch: Option<String>,
    pub target_branch: Option<String>,
    pub worktree_owner: WorktreeOwner,
    pub ref_count: i64,
    pub status: ManagedWorktreeStatus,
    pub created_at: i64,
    pub updated_at: i64,
    pub cleaned_at: Option<i64>,
}

pub struct RegisterWorktreeLeaseInput<'a> {
    pub project_id: i64,
    pub issue_id: Option<i64>,
    pub workspace_path: &'a str,
    pub workspace_branch: Option<&'a str>,
    pub target_branch: Option<&'a str>,
    pub worktree_owner: WorktreeOwner,
    pub session_id: i64,
    pub now_ms: i64,
}

pub struct WorktreeRefcountRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> WorktreeRefcountRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn register_and_acquire_in_transaction(
        transaction: &Transaction<'_>,
        input: RegisterWorktreeLeaseInput<'_>,
    ) -> rusqlite::Result<ManagedWorktreeRecord> {
        transaction.execute(
            "INSERT INTO managed_worktrees (
               project_id,
               issue_id,
               workspace_path,
               workspace_branch,
               target_branch,
               worktree_owner,
               ref_count,
               status,
               created_at,
               updated_at,
               cleaned_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 'active', ?7, ?7, NULL)
             ON CONFLICT(workspace_path) DO UPDATE SET
               project_id = excluded.project_id,
               issue_id = COALESCE(excluded.issue_id, managed_worktrees.issue_id),
               workspace_branch = COALESCE(excluded.workspace_branch, managed_worktrees.workspace_branch),
               target_branch = COALESCE(excluded.target_branch, managed_worktrees.target_branch),
               worktree_owner = excluded.worktree_owner,
               status = 'active',
               updated_at = MAX(managed_worktrees.updated_at + 1, excluded.updated_at),
               cleaned_at = NULL",
            params![
                input.project_id,
                input.issue_id,
                input.workspace_path,
                input.workspace_branch,
                input.target_branch,
                input.worktree_owner.as_str(),
                input.now_ms,
            ],
        )?;

        let worktree_id: i64 = transaction.query_row(
            "SELECT id FROM managed_worktrees WHERE workspace_path = ?1",
            params![input.workspace_path],
            |row| row.get(0),
        )?;

        insert_lease_and_recompute(transaction, worktree_id, input.session_id, input.now_ms)
    }

    pub fn acquire_lease_by_path_in_transaction(
        transaction: &Transaction<'_>,
        workspace_path: &str,
        session_id: i64,
        now_ms: i64,
    ) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
        let Some(worktree_id) = transaction
            .query_row(
                "SELECT id FROM managed_worktrees WHERE workspace_path = ?1",
                params![workspace_path],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
        else {
            return Ok(None);
        };

        let record = insert_lease_and_recompute(transaction, worktree_id, session_id, now_ms)?;
        Ok(Some(record))
    }

    pub fn release_lease_for_session_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        now_ms: i64,
    ) -> rusqlite::Result<Vec<ManagedWorktreeRecord>> {
        Self::release_leases_for_sessions_in_transaction(transaction, &[session_id], now_ms)
    }

    pub fn release_leases_for_sessions_in_transaction(
        transaction: &Transaction<'_>,
        session_ids: &[i64],
        now_ms: i64,
    ) -> rusqlite::Result<Vec<ManagedWorktreeRecord>> {
        if session_ids.is_empty() {
            return Ok(Vec::new());
        }

        let placeholders = placeholders_for(session_ids.len(), 1);
        let bindings: Vec<Value> = session_ids.iter().copied().map(Value::Integer).collect();

        let select_sql = format!(
            "SELECT DISTINCT worktree_id
             FROM worktree_session_refs
             WHERE session_id IN ({placeholders})
             ORDER BY worktree_id ASC"
        );
        let mut select_stmt = transaction.prepare(&select_sql)?;
        let affected_ids = select_stmt
            .query_map(params_from_iter(bindings.iter()), |row| {
                row.get::<_, i64>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        if affected_ids.is_empty() {
            return Ok(Vec::new());
        }

        let delete_sql =
            format!("DELETE FROM worktree_session_refs WHERE session_id IN ({placeholders})");
        transaction.execute(&delete_sql, params_from_iter(bindings.iter()))?;

        let mut updated = Vec::with_capacity(affected_ids.len());
        for worktree_id in affected_ids {
            recompute_worktree_state(transaction, worktree_id, now_ms, true)?;
            if let Some(record) = find_by_id_on_connection(transaction, worktree_id)? {
                updated.push(record);
            }
        }
        Ok(updated)
    }

    pub fn find_by_workspace_path(
        &self,
        workspace_path: &str,
    ) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
        find_by_workspace_path_on_connection(self.connection, workspace_path)
    }

    pub fn find_latest_by_issue_id(
        &self,
        project_id: i64,
        issue_id: i64,
    ) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
        let sql = format!(
            "SELECT {MANAGED_WORKTREE_COLUMNS}
             FROM managed_worktrees
             WHERE project_id = ?1 AND issue_id = ?2
             ORDER BY updated_at DESC, id DESC
             LIMIT 1"
        );
        self.connection
            .query_row(
                &sql,
                params![project_id, issue_id],
                managed_worktree_from_row,
            )
            .optional()
    }

    pub fn find_latest_reusable_by_issue_id(
        &self,
        project_id: i64,
        issue_id: i64,
    ) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
        let sql = format!(
            "SELECT {MANAGED_WORKTREE_COLUMNS}
             FROM managed_worktrees
             WHERE project_id = ?1
               AND issue_id = ?2
               AND worktree_owner = 'redwhisk'
               AND status != 'cleaned'
             ORDER BY updated_at DESC, id DESC
             LIMIT 1"
        );
        self.connection
            .query_row(
                &sql,
                params![project_id, issue_id],
                managed_worktree_from_row,
            )
            .optional()
    }

    pub fn count_active_refs_by_workspace_path(
        &self,
        workspace_path: &str,
    ) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COUNT(*)
             FROM worktree_session_refs AS r
             INNER JOIN managed_worktrees AS m ON m.id = r.worktree_id
             WHERE m.workspace_path = ?1",
            params![workspace_path],
            |row| row.get(0),
        )
    }

    pub fn count_other_active_refs_by_workspace_path(
        &self,
        workspace_path: &str,
        excluded_session_ids: &[i64],
    ) -> rusqlite::Result<i64> {
        if excluded_session_ids.is_empty() {
            return self.count_active_refs_by_workspace_path(workspace_path);
        }

        let placeholders = placeholders_for(excluded_session_ids.len(), 2);
        let sql = format!(
            "SELECT COUNT(*)
             FROM worktree_session_refs AS r
             INNER JOIN managed_worktrees AS m ON m.id = r.worktree_id
             WHERE m.workspace_path = ?1
               AND r.session_id NOT IN ({placeholders})"
        );
        let mut bindings = Vec::with_capacity(1 + excluded_session_ids.len());
        bindings.push(Value::Text(workspace_path.to_string()));
        bindings.extend(excluded_session_ids.iter().copied().map(Value::Integer));

        self.connection
            .query_row(&sql, params_from_iter(bindings.iter()), |row| row.get(0))
    }

    pub fn list_active_session_ids(&self, worktree_id: i64) -> rusqlite::Result<Vec<i64>> {
        let mut stmt = self.connection.prepare(
            "SELECT session_id
             FROM worktree_session_refs
             WHERE worktree_id = ?1
             ORDER BY session_id ASC",
        )?;
        let ids = stmt
            .query_map(params![worktree_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ids)
    }

    pub fn mark_cleaned_by_workspace_path_in_transaction(
        transaction: &Transaction<'_>,
        workspace_path: &str,
        now_ms: i64,
    ) -> rusqlite::Result<bool> {
        let changed = transaction.execute(
            "UPDATE managed_worktrees
             SET status = 'cleaned',
                 cleaned_at = ?2,
                 updated_at = MAX(updated_at + 1, ?2)
             WHERE workspace_path = ?1
               AND ref_count = 0
               AND NOT EXISTS (
                 SELECT 1
                 FROM worktree_session_refs
                 WHERE worktree_id = managed_worktrees.id
               )",
            params![workspace_path, now_ms],
        )?;
        Ok(changed > 0)
    }
}

fn insert_lease_and_recompute(
    transaction: &Transaction<'_>,
    worktree_id: i64,
    session_id: i64,
    now_ms: i64,
) -> rusqlite::Result<ManagedWorktreeRecord> {
    transaction.execute(
        "INSERT OR IGNORE INTO worktree_session_refs (worktree_id, session_id, created_at)
         VALUES (?1, ?2, ?3)",
        params![worktree_id, session_id, now_ms],
    )?;
    recompute_worktree_state(transaction, worktree_id, now_ms, false)?;
    find_by_id_on_connection(transaction, worktree_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

fn recompute_worktree_state(
    transaction: &Transaction<'_>,
    worktree_id: i64,
    now_ms: i64,
    preserve_cleaned: bool,
) -> rusqlite::Result<()> {
    let ref_count: i64 = transaction.query_row(
        "SELECT COUNT(*) FROM worktree_session_refs WHERE worktree_id = ?1",
        params![worktree_id],
        |row| row.get(0),
    )?;
    let status_expr = if ref_count > 0 {
        "'active'"
    } else if preserve_cleaned {
        "CASE WHEN status = 'cleaned' THEN 'cleaned' ELSE 'released' END"
    } else {
        "'released'"
    };
    let cleaned_expr = if ref_count > 0 { "NULL" } else { "cleaned_at" };
    let sql = format!(
        "UPDATE managed_worktrees
         SET ref_count = ?2,
             status = {status_expr},
             cleaned_at = {cleaned_expr},
             updated_at = MAX(updated_at + 1, ?3)
         WHERE id = ?1"
    );
    transaction.execute(&sql, params![worktree_id, ref_count, now_ms])?;
    Ok(())
}

fn find_by_id_on_connection(
    connection: &Connection,
    id: i64,
) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
    let sql = format!("SELECT {MANAGED_WORKTREE_COLUMNS} FROM managed_worktrees WHERE id = ?1");
    connection
        .query_row(&sql, params![id], managed_worktree_from_row)
        .optional()
}

fn find_by_workspace_path_on_connection(
    connection: &Connection,
    workspace_path: &str,
) -> rusqlite::Result<Option<ManagedWorktreeRecord>> {
    let sql = format!(
        "SELECT {MANAGED_WORKTREE_COLUMNS} FROM managed_worktrees WHERE workspace_path = ?1"
    );
    connection
        .query_row(&sql, params![workspace_path], managed_worktree_from_row)
        .optional()
}

fn managed_worktree_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ManagedWorktreeRecord> {
    let owner_str: String = row.get(6)?;
    let status_str: String = row.get(8)?;
    let worktree_owner = match owner_str.as_str() {
        "redwhisk" => WorktreeOwner::Redwhisk,
        "external" => WorktreeOwner::External,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let status =
        ManagedWorktreeStatus::from_db_str(&status_str).ok_or(rusqlite::Error::InvalidQuery)?;
    Ok(ManagedWorktreeRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        issue_id: row.get(2)?,
        workspace_path: row.get(3)?,
        workspace_branch: row.get(4)?,
        target_branch: row.get(5)?,
        worktree_owner,
        ref_count: row.get(7)?,
        status,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        cleaned_at: row.get(11)?,
    })
}

fn placeholders_for(count: usize, start_index: usize) -> String {
    (start_index..start_index + count)
        .map(|idx| format!("?{idx}"))
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
#[path = "worktree_refcount_repository_tests.rs"]
mod worktree_refcount_repository_tests;
