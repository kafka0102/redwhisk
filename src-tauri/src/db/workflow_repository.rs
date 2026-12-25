use rusqlite::{params, Connection, OptionalExtension};

use super::agent_team_repository::AgentTeamRepository;
use super::agent_team_repository_helpers::{current_unix_timestamp, with_savepoint};
use super::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use super::workflow_ref_queries;
use super::workflow_snapshot_query::{find_workflow_team_id, load_execution_snapshot};
use crate::types::agent_team::WorkflowNodeMemberRef;
use crate::types::workflow::{
    WorkflowDefinitionRecord, WorkflowExecutionSnapshot, WorkflowNodeConfig,
};

pub struct WorkflowRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> WorkflowRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn list_workflows(&self) -> rusqlite::Result<Vec<WorkflowDefinitionRecord>> {
        let mut statement = self.connection.prepare(
            "SELECT id, name, default_team_id, template_key, is_default, nodes_json, created_at, updated_at
             FROM workflow_definitions
             WHERE del = 0
             ORDER BY is_default DESC, id ASC",
        )?;
        let rows = statement
            .query_map([], workflow_row_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let workflow_ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
        let mut projects_by_workflow = workflow_ref_queries::load_bound_projects_for_workflows(
            self.connection,
            &workflow_ids,
        )?;
        let mut run_stats_by_workflow =
            workflow_ref_queries::load_run_stats_for_workflows(self.connection, &workflow_ids)?;
        Ok(rows
            .into_iter()
            .map(|row| WorkflowDefinitionRecord {
                id: row.id,
                name: row.name,
                default_team_id: row.default_team_id,
                template_key: row.template_key,
                is_default: row.is_default,
                nodes: row.nodes,
                bound_project_names: projects_by_workflow.remove(&row.id).unwrap_or_default(),
                run_stats: Some(run_stats_by_workflow.remove(&row.id).unwrap_or_default()),
                created_at: row.created_at,
                updated_at: row.updated_at,
            })
            .collect())
    }

    pub fn find_workflow_by_id(
        &self,
        id: i64,
    ) -> rusqlite::Result<Option<WorkflowDefinitionRecord>> {
        let row = self
            .connection
            .query_row(
                "SELECT id, name, default_team_id, template_key, is_default, nodes_json, created_at, updated_at
                 FROM workflow_definitions
                 WHERE id = ?1 AND del = 0",
                params![id],
                workflow_row_from_row,
            )
            .optional()?;
        let Some(row) = row else {
            return Ok(None);
        };
        let bound_project_names = self.list_bound_project_names(row.id)?;
        let mut run_stats_by_workflow =
            workflow_ref_queries::load_run_stats_for_workflows(self.connection, &[row.id])?;
        Ok(Some(WorkflowDefinitionRecord {
            id: row.id,
            name: row.name,
            default_team_id: row.default_team_id,
            template_key: row.template_key,
            is_default: row.is_default,
            nodes: row.nodes,
            bound_project_names,
            run_stats: Some(run_stats_by_workflow.remove(&row.id).unwrap_or_default()),
            created_at: row.created_at,
            updated_at: row.updated_at,
        }))
    }

    pub fn find_default_workflow(&self) -> rusqlite::Result<Option<WorkflowDefinitionRecord>> {
        let id: Option<i64> = self
            .connection
            .query_row(
                "SELECT id FROM workflow_definitions WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match id {
            Some(workflow_id) => self.find_workflow_by_id(workflow_id),
            None => Ok(None),
        }
    }

    pub fn count_active_workflows(&self) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COUNT(*) FROM workflow_definitions WHERE del = 0",
            [],
            |row| row.get(0),
        )
    }

    pub fn save_workflow(
        &self,
        id: Option<i64>,
        name: &str,
        default_team_id: i64,
        template_key: Option<&str>,
        nodes: &[WorkflowNodeConfig],
    ) -> rusqlite::Result<WorkflowDefinitionRecord> {
        let nodes_json = encode_workflow_nodes(nodes)?;
        let now = current_unix_timestamp(self.connection)?;
        let workflow_id = match id {
            Some(existing_id) => {
                let affected = self.connection.execute(
                    "UPDATE workflow_definitions
                     SET name = ?1,
                         default_team_id = ?2,
                         template_key = ?3,
                         nodes_json = ?4,
                         updated_at = ?5
                     WHERE id = ?6 AND del = 0",
                    params![
                        name,
                        default_team_id,
                        template_key,
                        nodes_json,
                        now,
                        existing_id
                    ],
                )?;
                if affected == 0 {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                existing_id
            }
            None => {
                let is_default = i64::from(self.count_active_workflows()? == 0);
                self.connection.execute(
                    "INSERT INTO workflow_definitions (
                        name, default_team_id, template_key, is_default, nodes_json, del, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6)",
                    params![
                        name,
                        default_team_id,
                        template_key,
                        is_default,
                        nodes_json,
                        now
                    ],
                )?;
                self.connection.last_insert_rowid()
            }
        };
        self.find_workflow_by_id(workflow_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)
    }

    pub fn duplicate_workflow(
        &self,
        source_id: i64,
        new_name: &str,
    ) -> rusqlite::Result<Option<WorkflowDefinitionRecord>> {
        let Some(source) = self.find_workflow_by_id(source_id)? else {
            return Ok(None);
        };
        let duplicated = self.save_workflow(
            None,
            new_name,
            source.default_team_id,
            source.template_key.as_deref(),
            &source.nodes,
        )?;
        Ok(Some(duplicated))
    }

    pub fn set_default_workflow(&self, id: i64) -> rusqlite::Result<bool> {
        with_savepoint(self.connection, "set_default_workflow", || {
            let exists: Option<i64> = self
                .connection
                .query_row(
                    "SELECT id FROM workflow_definitions WHERE id = ?1 AND del = 0",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Ok(false);
            }
            let now = current_unix_timestamp(self.connection)?;
            self.connection.execute(
                "UPDATE workflow_definitions SET is_default = 0, updated_at = ?1 WHERE del = 0 AND is_default = 1",
                params![now],
            )?;
            self.connection.execute(
                "UPDATE workflow_definitions SET is_default = 1, updated_at = ?1 WHERE id = ?2 AND del = 0",
                params![now, id],
            )?;
            Ok(true)
        })
    }

    pub fn soft_delete_workflow(&self, id: i64) -> rusqlite::Result<bool> {
        with_savepoint(self.connection, "soft_delete_workflow", || {
            let was_default: Option<i64> = self
                .connection
                .query_row(
                    "SELECT is_default FROM workflow_definitions WHERE id = ?1 AND del = 0",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(was_default) = was_default else {
                return Ok(false);
            };
            let now = current_unix_timestamp(self.connection)?;
            self.connection.execute(
                "UPDATE workflow_definitions SET del = 1, is_default = 0, updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            self.connection.execute(
                "UPDATE projects SET default_workflow_id = NULL WHERE default_workflow_id = ?1",
                params![id],
            )?;
            self.connection.execute(
                "DELETE FROM label_workflows WHERE workflow_id = ?1",
                params![id],
            )?;
            if was_default == 1 {
                if let Some(next_id) = self
                    .connection
                    .query_row(
                        "SELECT id FROM workflow_definitions WHERE del = 0 ORDER BY id ASC LIMIT 1",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .optional()?
                {
                    self.connection.execute(
                        "UPDATE workflow_definitions SET is_default = 1, updated_at = ?1 WHERE id = ?2",
                        params![now, next_id],
                    )?;
                }
            }
            Ok(true)
        })
    }

    pub fn list_workflow_names_using_team(&self, team_id: i64) -> rusqlite::Result<Vec<String>> {
        workflow_ref_queries::list_workflow_names_using_team(self.connection, team_id)
    }

    pub fn reassign_team_workflows(
        &self,
        from_team_id: i64,
        to_team_id: i64,
    ) -> rusqlite::Result<usize> {
        workflow_ref_queries::reassign_team_workflows(self.connection, from_team_id, to_team_id)
    }

    pub fn list_workflow_refs_using_member(
        &self,
        team_id: i64,
        member_id: i64,
    ) -> rusqlite::Result<Vec<WorkflowNodeMemberRef>> {
        workflow_ref_queries::list_workflow_refs_using_member(self.connection, team_id, member_id)
    }

    pub fn clear_removed_member_references(
        &self,
        team_id: i64,
        active_member_ids: &[i64],
    ) -> rusqlite::Result<usize> {
        workflow_ref_queries::clear_removed_member_references(
            self.connection,
            team_id,
            active_member_ids,
        )
    }

    pub fn list_bound_project_names(&self, workflow_id: i64) -> rusqlite::Result<Vec<String>> {
        workflow_ref_queries::list_bound_project_names(self.connection, workflow_id)
    }

    pub fn list_bound_label_names(&self, workflow_id: i64) -> rusqlite::Result<Vec<String>> {
        workflow_ref_queries::list_bound_label_names(self.connection, workflow_id)
    }

    pub fn get_execution_snapshot(
        &self,
        workflow_id: Option<i64>,
    ) -> rusqlite::Result<Option<WorkflowExecutionSnapshot>> {
        let Some(team_id) = find_workflow_team_id(self.connection, workflow_id)? else {
            return Ok(None);
        };
        let team_repo = AgentTeamRepository::new(self.connection);
        let Some(team) = team_repo.find_team_by_id(team_id)? else {
            return Ok(None);
        };
        load_execution_snapshot(self.connection, self, team, workflow_id)
    }

    pub fn get_execution_snapshot_with_team(
        &self,
        workflow_id: Option<i64>,
        team: crate::types::agent_team::AgentTeamRecord,
    ) -> rusqlite::Result<Option<WorkflowExecutionSnapshot>> {
        load_execution_snapshot(self.connection, self, team, workflow_id)
    }
}

struct WorkflowRow {
    id: i64,
    name: String,
    default_team_id: i64,
    template_key: Option<String>,
    is_default: bool,
    nodes: Vec<WorkflowNodeConfig>,
    created_at: i64,
    updated_at: i64,
}

fn workflow_row_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkflowRow> {
    let nodes_json: String = row.get(5)?;
    let nodes = decode_workflow_nodes(&nodes_json)?;
    Ok(WorkflowRow {
        id: row.get(0)?,
        name: row.get(1)?,
        default_team_id: row.get(2)?,
        template_key: row.get(3)?,
        is_default: row.get::<_, i64>(4)? == 1,
        nodes,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

#[cfg(test)]
#[path = "workflow_repository_tests.rs"]
mod workflow_repository_tests;
