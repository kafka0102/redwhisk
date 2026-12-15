use rusqlite::{params, Connection, OptionalExtension, Row};

use super::workflow_run_codec::encode_snapshot_payload;
use super::workflow_run_queries::insert_node_row;
use crate::types::workflow_directive::{
    PlanRevisionOperation, PlanRevisionStatus, WorkflowPlanRevisionRecord,
};
use crate::types::workflow_run::{
    NewWorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowSnapshotPayload,
};

const PLAN_REVISION_COLUMNS: &str = "id, run_id, base_revision, applied_revision, proposed_by_member_id, proposed_by_name, reason, operations_json, status, decision_reason, created_at, decided_at";

pub struct NewPlanRevisionInput<'a> {
    pub run_id: i64,
    pub base_revision: i64,
    pub proposed_by_member_id: Option<i64>,
    pub proposed_by_name: &'a str,
    pub reason: &'a str,
    pub operations: &'a [PlanRevisionOperation],
    pub created_at: i64,
}

pub struct WorkflowPlanRevisionRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> WorkflowPlanRevisionRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn create_revision(
        &self,
        input: &NewPlanRevisionInput<'_>,
    ) -> rusqlite::Result<WorkflowPlanRevisionRecord> {
        let operations_json = serde_json::to_string(input.operations).map_err(|err| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                err,
            )))
        })?;
        self.connection.execute(
            "INSERT INTO workflow_plan_revisions (
                run_id, base_revision, applied_revision, proposed_by_member_id,
                proposed_by_name, reason, operations_json, status, decision_reason,
                created_at, decided_at
             ) VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, 'pending_approval', NULL, ?7, NULL)",
            params![
                input.run_id,
                input.base_revision,
                input.proposed_by_member_id,
                input.proposed_by_name,
                input.reason,
                operations_json,
                input.created_at,
            ],
        )?;
        let id = self.connection.last_insert_rowid();
        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn find_by_id(&self, id: i64) -> rusqlite::Result<Option<WorkflowPlanRevisionRecord>> {
        let sql =
            format!("SELECT {PLAN_REVISION_COLUMNS} FROM workflow_plan_revisions WHERE id = ?1");
        self.connection
            .query_row(&sql, params![id], row_to_revision)
            .optional()
    }

    pub fn list_by_run_id(&self, run_id: i64) -> rusqlite::Result<Vec<WorkflowPlanRevisionRecord>> {
        let sql = format!(
            "SELECT {PLAN_REVISION_COLUMNS} FROM workflow_plan_revisions WHERE run_id = ?1 ORDER BY id DESC"
        );
        let mut stmt = self.connection.prepare(&sql)?;
        let rows = stmt
            .query_map(params![run_id], row_to_revision)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn mark_applied(
        &self,
        id: i64,
        applied_revision: i64,
        decision_reason: Option<&str>,
        decided_at: i64,
    ) -> rusqlite::Result<WorkflowPlanRevisionRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_plan_revisions
             SET status = 'applied', applied_revision = ?1, decision_reason = ?2, decided_at = ?3
             WHERE id = ?4 AND status = 'pending_approval'",
            params![applied_revision, decision_reason, decided_at, id],
        )?;
        if affected == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn mark_rejected(
        &self,
        id: i64,
        decision_reason: Option<&str>,
        decided_at: i64,
    ) -> rusqlite::Result<WorkflowPlanRevisionRecord> {
        let affected = self.connection.execute(
            "UPDATE workflow_plan_revisions
             SET status = 'rejected', decision_reason = ?1, decided_at = ?2
             WHERE id = ?3 AND status = 'pending_approval'",
            params![decision_reason, decided_at, id],
        )?;
        if affected == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        self.find_by_id(id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn update_run_snapshot_and_revision(
        &self,
        run_id: i64,
        next_revision: i64,
        snapshot: &WorkflowSnapshotPayload,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        let snapshot_json = encode_snapshot_payload(snapshot)?;
        let affected = self.connection.execute(
            "UPDATE workflow_runs SET revision = ?1, snapshot_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![next_revision, snapshot_json, updated_at, run_id],
        )?;
        if affected == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    }

    pub fn insert_run_node(
        &self,
        run_id: i64,
        node: &NewWorkflowRunNodeRecord,
    ) -> rusqlite::Result<()> {
        insert_node_row(self.connection, run_id, node)
    }

    pub fn update_node_order(
        &self,
        run_id: i64,
        node_id: &str,
        order: i64,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE workflow_run_nodes SET node_order = ?1 WHERE run_id = ?2 AND node_id = ?3",
            params![order, run_id, node_id],
        )?;
        Ok(())
    }

    pub fn mark_node_skipped(
        &self,
        run_id: i64,
        node_id: &str,
        skip_reason: &str,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE workflow_run_nodes
             SET status = ?1, skip_reason = ?2, updated_at = ?3
             WHERE run_id = ?4 AND node_id = ?5",
            params![
                WorkflowRunNodeStatus::Skipped.as_db_str(),
                skip_reason,
                updated_at,
                run_id,
                node_id
            ],
        )?;
        Ok(())
    }

    pub fn rebind_node_member(
        &self,
        run_id: i64,
        node_id: &str,
        team_member_id: i64,
        member_name_snapshot: Option<&str>,
        agent_type_snapshot: Option<&str>,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE workflow_run_nodes
             SET team_member_id = ?1, member_name_snapshot = ?2, agent_type_snapshot = ?3, updated_at = ?4
             WHERE run_id = ?5 AND node_id = ?6",
            params![
                team_member_id,
                member_name_snapshot,
                agent_type_snapshot,
                updated_at,
                run_id,
                node_id
            ],
        )?;
        Ok(())
    }
}

fn row_to_revision(row: &Row<'_>) -> rusqlite::Result<WorkflowPlanRevisionRecord> {
    let ops_json: String = row.get(7)?;
    let operations: Vec<PlanRevisionOperation> =
        serde_json::from_str(&ops_json).map_err(|err| {
            rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(err))
        })?;
    let status_raw: String = row.get(8)?;
    let status =
        PlanRevisionStatus::from_db_str(&status_raw).ok_or(rusqlite::Error::InvalidQuery)?;
    Ok(WorkflowPlanRevisionRecord {
        id: row.get(0)?,
        run_id: row.get(1)?,
        base_revision: row.get(2)?,
        applied_revision: row.get(3)?,
        proposed_by_member_id: row.get(4)?,
        proposed_by_name: row.get(5)?,
        reason: row.get(6)?,
        operations,
        status,
        decision_reason: row.get(9)?,
        created_at: row.get(10)?,
        decided_at: row.get(11)?,
    })
}
