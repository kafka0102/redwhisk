use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};

use super::agent_team_repository_helpers::with_savepoint;
use super::workflow_run_codec::{encode_json_value, encode_snapshot_payload};
pub use super::workflow_run_queries::format_initial_issue_prompt;
use super::workflow_run_queries::{
    event_from_row, insert_event_row, insert_node_row, load_issue_prompts_for_runs,
    load_nodes_for_runs, load_pending_plan_revision_counts_for_runs, node_from_row, run_from_row,
    EVENT_COLUMNS, NODE_COLUMNS, RUN_COLUMNS,
};
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, NewWorkflowRunEventRecord, NewWorkflowRunNodeRecord,
    WorkflowGateDecision, WorkflowRunDetail, WorkflowRunEventRecord, WorkflowRunListFilter,
    WorkflowRunNodeRecord, WorkflowRunNodeUpdate, WorkflowRunRecord, WorkflowRunStatus,
};

pub struct WorkflowRunRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> WorkflowRunRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn create_run(
        &self,
        run: CreateWorkflowRunRecord,
        nodes: &[NewWorkflowRunNodeRecord],
        initial_events: &[NewWorkflowRunEventRecord],
    ) -> rusqlite::Result<WorkflowRunDetail> {
        let snapshot_json = encode_snapshot_payload(&run.snapshot)?;
        let r = &run;
        let run_id = with_savepoint(self.connection, "create_workflow_run", || {
            self.connection.execute(
                "INSERT INTO workflow_runs (project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, parent_run_id, parent_node_id, nesting_depth, started_at, finished_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
                params![
                    r.project_id,
                    r.issue_id,
                    r.workflow_definition_id,
                    r.team_id,
                    r.workflow_name_snapshot,
                    r.team_name_snapshot,
                    snapshot_json,
                    r.status.as_db_str(),
                    r.revision,
                    r.active_node_id,
                    r.anchor_session_id,
                    r.source_session_id,
                    r.workspace_mode.as_db_str(),
                    r.workspace_path,
                    r.target_branch,
                    r.parent_run_id,
                    r.parent_node_id,
                    r.nesting_depth,
                    r.started_at,
                    r.finished_at,
                    r.updated_at,
                ],
            )?;
            let run_id = self.connection.last_insert_rowid();
            for node in nodes {
                insert_node_row(self.connection, run_id, node)?;
            }
            for event in initial_events {
                insert_event_row(self.connection, run_id, event)?;
            }
            Ok(run_id)
        })?;
        self.get_run_detail(run_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn get_run_detail(&self, run_id: i64) -> rusqlite::Result<Option<WorkflowRunDetail>> {
        let Some(run) = self.find_run_by_id(run_id)? else {
            return Ok(None);
        };
        let mut nodes_by_run = load_nodes_for_runs(self.connection, &[run_id])?;
        let mut prompts_by_run =
            load_issue_prompts_for_runs(self.connection, std::slice::from_ref(&run))?;
        let mut pending_counts =
            load_pending_plan_revision_counts_for_runs(self.connection, &[run_id])?;
        Ok(Some(WorkflowRunDetail {
            initial_prompt: prompts_by_run.remove(&run.id),
            run,
            nodes: nodes_by_run.remove(&run_id).unwrap_or_default(),
            pending_plan_revision_count: pending_counts.remove(&run_id).unwrap_or(0),
        }))
    }

    pub fn list_runs(
        &self,
        filter: &WorkflowRunListFilter,
    ) -> rusqlite::Result<Vec<WorkflowRunRecord>> {
        let mut clauses: Vec<String> = Vec::new();
        let mut args: Vec<Value> = Vec::new();
        if let Some(project_id) = filter.project_id {
            clauses.push("project_id = ?".to_string());
            args.push(Value::Integer(project_id));
        }
        if let Some(issue_id) = filter.issue_id {
            clauses.push("issue_id = ?".to_string());
            args.push(Value::Integer(issue_id));
        }
        if let Some(statuses) = &filter.statuses {
            if statuses.is_empty() {
                return Ok(Vec::new());
            }
            let placeholders = vec!["?"; statuses.len()].join(", ");
            clauses.push(format!("status IN ({placeholders})"));
            args.extend(
                statuses
                    .iter()
                    .map(|s| Value::Text(s.as_db_str().to_string())),
            );
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT {RUN_COLUMNS} FROM workflow_runs {where_sql} ORDER BY updated_at DESC, id DESC"
        );
        let mut stmt = self.connection.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(args), run_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn update_node(
        &self,
        u: &WorkflowRunNodeUpdate,
    ) -> rusqlite::Result<WorkflowRunNodeRecord> {
        let gate_result_json = u.gate_result.as_ref().map(encode_json_value).transpose()?;
        let affected = self.connection.execute(
            "UPDATE workflow_run_nodes
             SET status = ?1, attempt = ?2, rework_count = ?3, session_id = ?4, gate_decision = ?5,
                 gate_reason = ?6, summary = ?7, gate_result_json = ?8, skip_reason = ?9,
                 waiting_reason = ?10, started_at = ?11, finished_at = ?12, updated_at = ?13
             WHERE run_id = ?14 AND node_id = ?15",
            params![
                u.status.as_db_str(),
                u.attempt,
                u.rework_count,
                u.session_id,
                u.gate_decision.map(WorkflowGateDecision::as_db_str),
                u.gate_reason,
                u.summary,
                gate_result_json,
                u.skip_reason,
                u.waiting_reason,
                u.started_at,
                u.finished_at,
                u.updated_at,
                u.run_id,
                u.node_id,
            ],
        )?;
        if affected == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        let sql = format!(
            "SELECT {NODE_COLUMNS} FROM workflow_run_nodes WHERE run_id = ?1 AND node_id = ?2"
        );
        self.connection
            .query_row(&sql, params![u.run_id, u.node_id], node_from_row)
    }

    pub fn update_run_state(
        &self,
        run_id: i64,
        status: WorkflowRunStatus,
        active_node_id: Option<&str>,
        revision: i64,
        finished_at: Option<i64>,
        updated_at: i64,
    ) -> rusqlite::Result<WorkflowRunRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_runs SET status = ?1, active_node_id = ?2, revision = ?3, finished_at = ?4, updated_at = ?5 WHERE id = ?6",
            params![status.as_db_str(), active_node_id, revision, finished_at, updated_at, run_id],
        )?;
        self.fetch_updated_run(run_id, affected)
    }

    pub fn update_anchor_session_id(
        &self,
        run_id: i64,
        anchor_session_id: Option<i64>,
        updated_at: i64,
    ) -> rusqlite::Result<WorkflowRunRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_runs SET anchor_session_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![anchor_session_id, updated_at, run_id],
        )?;
        self.fetch_updated_run(run_id, affected)
    }

    pub fn update_workspace_path(
        &self,
        run_id: i64,
        workspace_path: Option<&str>,
        updated_at: i64,
    ) -> rusqlite::Result<WorkflowRunRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_runs SET workspace_path = ?1, updated_at = ?2 WHERE id = ?3",
            params![workspace_path, updated_at, run_id],
        )?;
        self.fetch_updated_run(run_id, affected)
    }

    pub fn update_directive_counters(
        &self,
        run_id: i64,
        directive_rounds_used: i64,
        last_directive_pair: Option<&str>,
        consecutive_pair_rounds: i64,
        updated_at: i64,
    ) -> rusqlite::Result<WorkflowRunRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_runs
             SET directive_rounds_used = ?1, last_directive_pair = ?2, consecutive_pair_rounds = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                directive_rounds_used,
                last_directive_pair,
                consecutive_pair_rounds,
                updated_at,
                run_id
            ],
        )?;
        self.fetch_updated_run(run_id, affected)
    }

    pub fn append_event(
        &self,
        event: &NewWorkflowRunEventRecord,
    ) -> rusqlite::Result<WorkflowRunEventRecord> {
        let seq = insert_event_row(self.connection, event.run_id, event)?;
        let sql = format!("SELECT {EVENT_COLUMNS} FROM workflow_run_events WHERE seq = ?1");
        self.connection
            .query_row(&sql, params![seq], event_from_row)
    }

    pub fn list_events(
        &self,
        run_id: i64,
        after_seq: Option<i64>,
        limit: Option<usize>,
    ) -> rusqlite::Result<Vec<WorkflowRunEventRecord>> {
        if limit == Some(0) {
            return Ok(Vec::new());
        }
        let mut args: Vec<Value> = vec![Value::Integer(run_id)];
        let seq_clause = if let Some(seq) = after_seq {
            args.push(Value::Integer(seq));
            "AND seq > ?"
        } else {
            ""
        };
        let limit_clause = if let Some(max_rows) = limit {
            args.push(Value::Integer(i64::try_from(max_rows).unwrap_or(i64::MAX)));
            "LIMIT ?"
        } else {
            ""
        };
        let sql = format!("SELECT {EVENT_COLUMNS} FROM workflow_run_events WHERE run_id = ? {seq_clause} ORDER BY seq ASC {limit_clause}");
        let mut stmt = self.connection.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(args), event_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn list_run_details(
        &self,
        filter: &WorkflowRunListFilter,
    ) -> rusqlite::Result<Vec<WorkflowRunDetail>> {
        let runs = self.list_runs(filter)?;
        let run_ids: Vec<i64> = runs.iter().map(|r| r.id).collect();
        let mut nodes_by_run = load_nodes_for_runs(self.connection, &run_ids)?;
        let mut prompts_by_run = load_issue_prompts_for_runs(self.connection, &runs)?;
        let mut pending_counts =
            load_pending_plan_revision_counts_for_runs(self.connection, &run_ids)?;
        Ok(runs
            .into_iter()
            .map(|run| {
                let nodes = nodes_by_run.remove(&run.id).unwrap_or_default();
                let initial_prompt = prompts_by_run.remove(&run.id);
                let pending_plan_revision_count = pending_counts.remove(&run.id).unwrap_or(0);
                WorkflowRunDetail {
                    run,
                    nodes,
                    initial_prompt,
                    pending_plan_revision_count,
                }
            })
            .collect())
    }

    pub fn find_active_runs_for_recovery(&self) -> rusqlite::Result<Vec<WorkflowRunDetail>> {
        self.list_run_details(&WorkflowRunListFilter {
            statuses: Some(vec![
                WorkflowRunStatus::Running,
                WorkflowRunStatus::WaitingApproval,
                WorkflowRunStatus::Failed,
            ]),
            ..Default::default()
        })
    }

    pub fn find_run_by_node_session_id(
        &self,
        session_id: i64,
    ) -> rusqlite::Result<Option<WorkflowRunDetail>> {
        let run_id: Option<i64> = self
            .connection
            .query_row(
                "SELECT run_id FROM workflow_run_nodes WHERE session_id = ?1 ORDER BY updated_at DESC, id DESC LIMIT 1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()?;
        run_id
            .map(|id| self.get_run_detail(id))
            .transpose()
            .map(|opt| opt.flatten())
    }

    pub fn list_active_child_runs(
        &self,
        parent_run_id: i64,
    ) -> rusqlite::Result<Vec<WorkflowRunRecord>> {
        let sql = format!(
            "SELECT {RUN_COLUMNS} FROM workflow_runs WHERE parent_run_id = ?1 AND status IN ('running', 'waiting_approval', 'failed') ORDER BY id ASC"
        );
        let mut stmt = self.connection.prepare(&sql)?;
        let rows = stmt
            .query_map(params![parent_run_id], run_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn find_active_child_barrier_run_for_parent_issue(
        &self,
        parent_issue_id: i64,
    ) -> rusqlite::Result<Option<WorkflowRunDetail>> {
        let run_id: Option<i64> = self
            .connection
            .query_row(
                "SELECT r.id
                 FROM workflow_runs r
                 INNER JOIN workflow_run_nodes n ON n.run_id = r.id
                 WHERE r.issue_id = ?1
                   AND r.status = 'running'
                   AND n.node_type = 'child_issues'
                   AND n.status = 'waiting_children'
                 ORDER BY r.id DESC
                 LIMIT 1",
                params![parent_issue_id],
                |row| row.get(0),
            )
            .optional()?;
        run_id
            .map(|id| self.get_run_detail(id))
            .transpose()
            .map(|opt| opt.flatten())
    }

    fn find_run_by_id(&self, run_id: i64) -> rusqlite::Result<Option<WorkflowRunRecord>> {
        let sql = format!("SELECT {RUN_COLUMNS} FROM workflow_runs WHERE id = ?1");
        self.connection
            .query_row(&sql, params![run_id], run_from_row)
            .optional()
    }

    fn fetch_updated_run(
        &self,
        run_id: i64,
        affected: usize,
    ) -> rusqlite::Result<WorkflowRunRecord> {
        if affected == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        self.find_run_by_id(run_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }
}

#[cfg(test)]
#[path = "workflow_run_repository_test_fixtures.rs"]
mod workflow_run_repository_test_fixtures;

#[cfg(test)]
#[path = "workflow_run_repository_tests.rs"]
mod workflow_run_repository_tests;

#[cfg(test)]
#[path = "workflow_run_repository_event_tests.rs"]
mod workflow_run_repository_event_tests;
