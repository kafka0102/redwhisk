use rusqlite::{params, Connection, OptionalExtension};

use super::agent_team_ref_queries;
use super::agent_team_repository_helpers::{
    current_unix_timestamp, load_members_for_teams, sync_members, team_row_from_row, with_savepoint,
};
use crate::types::agent_team::{AgentTeamRecord, ToolPermission};
use crate::types::managed_skill::SavedAgentSkillTeamMemberRef;
use crate::types::studio_agent::AgentProfileTeamMemberRef;

pub struct SaveAgentTeamDbMember<'a> {
    pub id: Option<i64>,
    pub name: &'a str,
    pub abbr: &'a str,
    pub avatar_color: &'a str,
    pub summary: &'a str,
    pub agent_profile_id: Option<i64>,
    pub default_model: Option<&'a str>,
    pub tool_permission: ToolPermission,
    pub instructions: &'a str,
    pub required_skill_ids: &'a [i64],
    pub available_skill_ids: &'a [i64],
}

pub struct SaveAgentTeamDbInput<'a> {
    pub id: Option<i64>,
    pub name: &'a str,
    pub description: &'a str,
    pub enable_leader: bool,
    pub leader_member_index: Option<usize>,
    pub max_dispatch_rounds: i64,
    pub members: &'a [SaveAgentTeamDbMember<'a>],
}

pub struct AgentTeamRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AgentTeamRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn list_teams(&self) -> rusqlite::Result<Vec<AgentTeamRecord>> {
        let mut statement = self.connection.prepare(
            "SELECT id, name, description, is_default, enable_leader, leader_member_id, max_dispatch_rounds, created_at, updated_at
             FROM agent_teams
             WHERE del = 0
             ORDER BY is_default DESC, id ASC",
        )?;
        let rows = statement
            .query_map([], team_row_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let team_ids: Vec<i64> = rows.iter().map(|row| row.id).collect();
        let mut members_by_team = load_members_for_teams(self.connection, &team_ids)?;
        let run_counts =
            agent_team_ref_queries::load_run_counts_for_teams(self.connection, &team_ids)?;
        Ok(rows
            .into_iter()
            .map(|row| AgentTeamRecord {
                id: row.id,
                name: row.name,
                description: row.description,
                is_default: row.is_default,
                enable_leader: row.enable_leader,
                leader_member_id: row.leader_member_id,
                max_dispatch_rounds: row.max_dispatch_rounds,
                members: members_by_team.remove(&row.id).unwrap_or_default(),
                run_count: Some(run_counts.get(&row.id).copied().unwrap_or(0)),
                created_at: row.created_at,
                updated_at: row.updated_at,
            })
            .collect())
    }

    pub fn find_team_by_id(&self, id: i64) -> rusqlite::Result<Option<AgentTeamRecord>> {
        let row = self
            .connection
            .query_row(
                "SELECT id, name, description, is_default, enable_leader, leader_member_id, max_dispatch_rounds, created_at, updated_at
                 FROM agent_teams
                 WHERE id = ?1 AND del = 0",
                params![id],
                team_row_from_row,
            )
            .optional()?;
        let Some(row) = row else {
            return Ok(None);
        };
        let mut members_by_team = load_members_for_teams(self.connection, &[row.id])?;
        let run_counts =
            agent_team_ref_queries::load_run_counts_for_teams(self.connection, &[row.id])?;
        Ok(Some(AgentTeamRecord {
            id: row.id,
            name: row.name,
            description: row.description,
            is_default: row.is_default,
            enable_leader: row.enable_leader,
            leader_member_id: row.leader_member_id,
            max_dispatch_rounds: row.max_dispatch_rounds,
            members: members_by_team.remove(&row.id).unwrap_or_default(),
            run_count: Some(run_counts.get(&row.id).copied().unwrap_or(0)),
            created_at: row.created_at,
            updated_at: row.updated_at,
        }))
    }

    pub fn find_default_team(&self) -> rusqlite::Result<Option<AgentTeamRecord>> {
        let id: Option<i64> = self
            .connection
            .query_row(
                "SELECT id FROM agent_teams WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match id {
            Some(team_id) => self.find_team_by_id(team_id),
            None => Ok(None),
        }
    }

    pub fn count_active_teams(&self) -> rusqlite::Result<i64> {
        self.connection.query_row(
            "SELECT COUNT(*) FROM agent_teams WHERE del = 0",
            [],
            |row| row.get(0),
        )
    }

    pub fn save_team(&self, input: &SaveAgentTeamDbInput<'_>) -> rusqlite::Result<AgentTeamRecord> {
        with_savepoint(self.connection, "save_agent_team", || {
            let now = current_unix_timestamp(self.connection)?;
            let team_id = match input.id {
                Some(existing_id) => {
                    let affected = self.connection.execute(
                        "UPDATE agent_teams
                         SET name = ?1,
                             description = ?2,
                             enable_leader = ?3,
                             max_dispatch_rounds = ?4,
                             updated_at = ?5
                         WHERE id = ?6 AND del = 0",
                        params![
                            input.name,
                            input.description,
                            i64::from(input.enable_leader),
                            input.max_dispatch_rounds,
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
                    let is_default = i64::from(self.count_active_teams()? == 0);
                    self.connection.execute(
                        "INSERT INTO agent_teams (
                            name, description, is_default, enable_leader, leader_member_id,
                            max_dispatch_rounds, del, created_at, updated_at
                         ) VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, ?6, ?6)",
                        params![
                            input.name,
                            input.description,
                            is_default,
                            i64::from(input.enable_leader),
                            input.max_dispatch_rounds,
                            now
                        ],
                    )?;
                    self.connection.last_insert_rowid()
                }
            };

            let saved_member_ids = sync_members(self.connection, team_id, input.members, now)?;
            let leader_member_id = if input.enable_leader {
                input
                    .leader_member_index
                    .and_then(|idx| saved_member_ids.get(idx).copied())
            } else {
                None
            };
            self.connection.execute(
                "UPDATE agent_teams SET leader_member_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![leader_member_id, now, team_id],
            )?;
            self.find_team_by_id(team_id)?
                .ok_or(rusqlite::Error::QueryReturnedNoRows)
        })
    }

    pub fn duplicate_team(
        &self,
        source_id: i64,
        new_name: &str,
    ) -> rusqlite::Result<Option<AgentTeamRecord>> {
        let Some(source) = self.find_team_by_id(source_id)? else {
            return Ok(None);
        };
        let leader_member_index = source.leader_member_id.and_then(|leader_id| {
            source
                .members
                .iter()
                .position(|member| member.id == leader_id)
        });
        let member_inputs: Vec<SaveAgentTeamDbMember<'_>> = source
            .members
            .iter()
            .map(|member| SaveAgentTeamDbMember {
                id: None,
                name: &member.name,
                abbr: &member.abbr,
                avatar_color: &member.avatar_color,
                summary: &member.summary,
                agent_profile_id: member.agent_profile_id,
                default_model: member.default_model.as_deref(),
                tool_permission: member.tool_permission,
                instructions: &member.instructions,
                required_skill_ids: &member.required_skill_ids,
                available_skill_ids: &member.available_skill_ids,
            })
            .collect();
        let duplicated = self.save_team(&SaveAgentTeamDbInput {
            id: None,
            name: new_name,
            description: &source.description,
            enable_leader: source.enable_leader,
            leader_member_index,
            max_dispatch_rounds: source.max_dispatch_rounds,
            members: &member_inputs,
        })?;
        Ok(Some(duplicated))
    }

    pub fn set_default_team(&self, id: i64) -> rusqlite::Result<bool> {
        with_savepoint(self.connection, "set_default_team", || {
            let exists: Option<i64> = self
                .connection
                .query_row(
                    "SELECT id FROM agent_teams WHERE id = ?1 AND del = 0",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Ok(false);
            }
            let now = current_unix_timestamp(self.connection)?;
            self.connection.execute(
                "UPDATE agent_teams SET is_default = 0, updated_at = ?1 WHERE del = 0 AND is_default = 1",
                params![now],
            )?;
            self.connection.execute(
                "UPDATE agent_teams SET is_default = 1, updated_at = ?1 WHERE id = ?2 AND del = 0",
                params![now, id],
            )?;
            Ok(true)
        })
    }

    pub fn soft_delete_team(&self, id: i64) -> rusqlite::Result<Option<i64>> {
        with_savepoint(self.connection, "soft_delete_team", || {
            let was_default: Option<i64> = self
                .connection
                .query_row(
                    "SELECT is_default FROM agent_teams WHERE id = ?1 AND del = 0",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(was_default) = was_default else {
                return Ok(None);
            };
            let now = current_unix_timestamp(self.connection)?;
            self.connection.execute(
                "UPDATE agent_teams SET del = 1, is_default = 0, updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            self.connection.execute(
                "UPDATE team_members SET del = 1, updated_at = ?1 WHERE team_id = ?2 AND del = 0",
                params![now, id],
            )?;

            let next_default: Option<i64> = if was_default == 1 {
                let candidate: Option<i64> = self
                    .connection
                    .query_row(
                        "SELECT id FROM agent_teams WHERE del = 0 ORDER BY id ASC LIMIT 1",
                        [],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(candidate_id) = candidate {
                    self.connection.execute(
                        "UPDATE agent_teams SET is_default = 1, updated_at = ?1 WHERE id = ?2",
                        params![now, candidate_id],
                    )?;
                }
                candidate
            } else {
                self.connection
                    .query_row(
                        "SELECT id FROM agent_teams WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1",
                        [],
                        |row| row.get(0),
                    )
                    .optional()?
            };
            Ok(next_default)
        })
    }

    pub fn list_active_member_refs_for_agent_profile(
        &self,
        profile_id: i64,
    ) -> rusqlite::Result<Vec<AgentProfileTeamMemberRef>> {
        agent_team_ref_queries::list_active_member_refs_for_agent_profile(
            self.connection,
            profile_id,
        )
    }

    pub fn clear_agent_profile_references(&self, profile_id: i64) -> rusqlite::Result<usize> {
        agent_team_ref_queries::clear_agent_profile_references(self.connection, profile_id)
    }

    pub fn list_active_member_refs_for_skill(
        &self,
        skill_id: i64,
    ) -> rusqlite::Result<Vec<SavedAgentSkillTeamMemberRef>> {
        agent_team_ref_queries::list_active_member_refs_for_skill(self.connection, skill_id)
    }

    pub fn delete_skill_references(&self, skill_id: i64) -> rusqlite::Result<usize> {
        agent_team_ref_queries::delete_skill_references(self.connection, skill_id)
    }
}

#[cfg(test)]
#[path = "agent_team_repository_tests.rs"]
mod agent_team_repository_tests;
