use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::db::agent_session_repository::{agent_session_from_row, AGENT_SESSION_RECORD_COLUMNS};
use crate::db::issue_session_query::PRIMARY_SESSION_ORDER_SQL;
use crate::types::agent_session::{
    workspace_mode_to_str, AgentSessionRecord, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_multi::AgentSessionKind;

pub struct IssueSessionWithMetaInsert<'a> {
    pub project_id: i64,
    pub issue_id: i64,
    pub agent_profile_id: i64,
    pub workflow_skill_name: Option<&'a str>,
    pub working_dir: &'a str,
    pub command_snapshot: &'a str,
    pub prompt_snapshot: &'a str,
    pub workspace_mode: &'a WorkspaceMode,
    pub target_branch: Option<&'a str>,
    pub workspace_branch: Option<&'a str>,
    pub workspace_path: Option<&'a str>,
    pub origin_branch: Option<&'a str>,
    pub worktree_owner: WorktreeOwner,
    pub worktree_root_path: Option<&'a str>,
    pub worktree_setup_command: Option<&'a str>,
    pub log_path: &'a str,
    pub display_mode: &'a str,
    pub started_at: i64,
    pub session_kind: AgentSessionKind,
    pub parent_session_id: Option<i64>,
    pub workflow_run_node_id: Option<&'a str>,
}

pub struct AgentSessionMultiRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AgentSessionMultiRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn insert_issue_session_with_meta_in_transaction(
        transaction: &Transaction<'_>,
        input: IssueSessionWithMetaInsert<'_>,
    ) -> rusqlite::Result<AgentSessionRecord> {
        let number: i64 = transaction.query_row(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = ?1",
            params![input.project_id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "INSERT INTO agent_sessions (
               project_id,
               number,
               issue_id,
               agent_profile_id,
               workflow_skill_name,
               status,
               attention,
               working_dir,
               command_snapshot,
               prompt_snapshot,
               workspace_mode,
               target_branch,
               workspace_branch,
               workspace_path,
               origin_branch,
               worktree_owner,
               worktree_root_path,
               worktree_setup_command,
               log_path,
               display_mode,
               session_kind,
               parent_session_id,
               workflow_run_node_id,
               list_inserted_at,
               last_active_at,
               started_at
             ) VALUES (
               ?1, ?2, ?3, ?4, ?5, 'running', 'none', ?6, ?7, ?8,
               ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
               ?19, ?20, ?21, ?22, ?22, ?22
             )",
            params![
                input.project_id,
                number,
                input.issue_id,
                input.agent_profile_id,
                input.workflow_skill_name,
                input.working_dir,
                input.command_snapshot,
                input.prompt_snapshot,
                workspace_mode_to_str(input.workspace_mode),
                input.target_branch,
                input.workspace_branch,
                input.workspace_path,
                input.origin_branch,
                input.worktree_owner.as_str(),
                input.worktree_root_path,
                input.worktree_setup_command,
                input.log_path,
                input.display_mode,
                input.session_kind.as_str(),
                input.parent_session_id,
                input.workflow_run_node_id,
                input.started_at,
            ],
        )?;

        let id = transaction.last_insert_rowid();
        let sql = format!(
            "SELECT {AGENT_SESSION_RECORD_COLUMNS} FROM agent_sessions WHERE id = ?1 AND del = 0"
        );
        transaction
            .query_row(&sql, params![id], agent_session_from_row)?
            .pipe(Ok)
    }

    pub fn list_non_deleted_by_issue_id_in_transaction(
        transaction: &Transaction<'_>,
        issue_id: i64,
    ) -> rusqlite::Result<Vec<AgentSessionRecord>> {
        list_non_deleted_by_issue_on_connection(transaction, issue_id)
    }

    pub fn list_non_deleted_by_issue_id(
        &self,
        issue_id: i64,
    ) -> rusqlite::Result<Vec<AgentSessionRecord>> {
        list_non_deleted_by_issue_on_connection(self.connection, issue_id)
    }

    pub fn find_active_by_workflow_run_node_id(
        &self,
        issue_id: i64,
        workflow_run_node_id: &str,
    ) -> rusqlite::Result<Option<AgentSessionRecord>> {
        let sql = format!(
            "SELECT {AGENT_SESSION_RECORD_COLUMNS}
             FROM agent_sessions
             WHERE issue_id = ?1
               AND workflow_run_node_id = ?2
               AND del = 0
               AND status != 'closed'
             ORDER BY id DESC
             LIMIT 1"
        );
        self.connection
            .query_row(
                &sql,
                params![issue_id, workflow_run_node_id],
                agent_session_from_row,
            )
            .optional()
    }

    pub fn count_non_deleted_by_issue_id(&self, issue_id: i64) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE issue_id = ?1 AND del = 0",
            params![issue_id],
            |row| row.get(0),
        )
    }

    pub fn count_sibling_non_deleted_by_issue_id(
        &self,
        issue_id: i64,
        excluded_session_id: i64,
    ) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE issue_id = ?1 AND id != ?2 AND del = 0",
            params![issue_id, excluded_session_id],
            |row| row.get(0),
        )
    }
}

fn list_non_deleted_by_issue_on_connection(
    connection: &Connection,
    issue_id: i64,
) -> rusqlite::Result<Vec<AgentSessionRecord>> {
    let sql = format!(
        "SELECT {AGENT_SESSION_RECORD_COLUMNS}
         FROM agent_sessions
         WHERE issue_id = ?1 AND del = 0
         ORDER BY {PRIMARY_SESSION_ORDER_SQL}"
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement
        .query_map(params![issue_id], agent_session_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

trait PipeExt: Sized {
    fn pipe<T>(self, f: impl FnOnce(Self) -> T) -> T {
        f(self)
    }
}

impl<T> PipeExt for T {}

#[cfg(test)]
#[path = "agent_session_multi_repository_tests.rs"]
mod tests;
