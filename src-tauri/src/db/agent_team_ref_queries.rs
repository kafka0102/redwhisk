use rusqlite::{params, Connection};

use super::agent_team_repository_helpers::current_unix_timestamp;
use crate::types::managed_skill::SavedAgentSkillTeamMemberRef;
use crate::types::studio_agent::AgentProfileTeamMemberRef;

pub(super) fn list_active_member_refs_for_agent_profile(
    connection: &Connection,
    profile_id: i64,
) -> rusqlite::Result<Vec<AgentProfileTeamMemberRef>> {
    let mut statement = connection.prepare(
        "SELECT t.id, t.name, m.id, m.name
         FROM team_members AS m
         INNER JOIN agent_teams AS t ON t.id = m.team_id
         WHERE m.del = 0 AND t.del = 0 AND m.agent_profile_id = ?1
         ORDER BY t.is_default DESC, t.id ASC, m.sort_order ASC, m.id ASC",
    )?;
    let rows = statement
        .query_map(params![profile_id], |row| {
            Ok(AgentProfileTeamMemberRef {
                team_id: row.get(0)?,
                team_name: row.get(1)?,
                member_id: row.get(2)?,
                member_name: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn clear_agent_profile_references(
    connection: &Connection,
    profile_id: i64,
) -> rusqlite::Result<usize> {
    let now = current_unix_timestamp(connection)?;
    connection.execute(
        "UPDATE team_members
         SET agent_profile_id = NULL, default_model = NULL, updated_at = ?1
         WHERE agent_profile_id = ?2 AND del = 0",
        params![now, profile_id],
    )
}

pub(super) fn list_active_member_refs_for_skill(
    connection: &Connection,
    skill_id: i64,
) -> rusqlite::Result<Vec<SavedAgentSkillTeamMemberRef>> {
    let mut statement = connection.prepare(
        "SELECT DISTINCT t.id, t.name, m.id, m.name
         FROM team_member_skills AS tms
         INNER JOIN team_members AS m ON m.id = tms.member_id
         INNER JOIN agent_teams AS t ON t.id = m.team_id
         WHERE tms.skill_id = ?1 AND m.del = 0 AND t.del = 0
         ORDER BY t.is_default DESC, t.id ASC, m.sort_order ASC, m.id ASC",
    )?;
    let rows = statement
        .query_map(params![skill_id], |row| {
            Ok(SavedAgentSkillTeamMemberRef {
                team_id: row.get(0)?,
                team_name: row.get(1)?,
                member_id: row.get(2)?,
                member_name: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn delete_skill_references(
    connection: &Connection,
    skill_id: i64,
) -> rusqlite::Result<usize> {
    connection.execute(
        "DELETE FROM team_member_skills WHERE skill_id = ?1",
        params![skill_id],
    )
}
