use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, types::Value, Connection};

use crate::types::agent_team::{SkillRequirementKind, TeamMemberRecord, ToolPermission};

use super::agent_team_repository::SaveAgentTeamDbMember;

pub(super) struct TeamRow {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub is_default: bool,
    pub enable_leader: bool,
    pub leader_member_id: Option<i64>,
    pub max_dispatch_rounds: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

pub(super) fn team_row_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TeamRow> {
    Ok(TeamRow {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        is_default: row.get::<_, i64>(3)? == 1,
        enable_leader: row.get::<_, i64>(4)? == 1,
        leader_member_id: row.get(5)?,
        max_dispatch_rounds: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub(super) fn current_unix_timestamp(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row("SELECT CAST(strftime('%s', 'now') AS INTEGER)", [], |row| {
        row.get(0)
    })
}

pub(super) fn with_savepoint<T, F>(
    connection: &Connection,
    name: &str,
    action: F,
) -> rusqlite::Result<T>
where
    F: FnOnce() -> rusqlite::Result<T>,
{
    connection.execute_batch(&format!("SAVEPOINT {name};"))?;
    match action() {
        Ok(value) => {
            connection.execute_batch(&format!("RELEASE SAVEPOINT {name};"))?;
            Ok(value)
        }
        Err(error) => {
            let _ = connection.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};"
            ));
            Err(error)
        }
    }
}

pub(super) fn load_members_for_teams(
    connection: &Connection,
    team_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, Vec<TeamMemberRecord>>> {
    let mut grouped: HashMap<i64, Vec<TeamMemberRecord>> = HashMap::new();
    if team_ids.is_empty() {
        return Ok(grouped);
    }

    let placeholders = vec!["?"; team_ids.len()].join(", ");
    let sql = format!(
        "SELECT id, team_id, name, abbr, avatar_color, summary, agent_profile_id,
                default_model, tool_permission, instructions, sort_order, created_at, updated_at
         FROM team_members
         WHERE del = 0 AND team_id IN ({placeholders})
         ORDER BY team_id ASC, sort_order ASC, id ASC"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut members = statement
        .query_map(params_from_iter(team_ids.iter().copied()), member_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let member_ids: Vec<i64> = members.iter().map(|m| m.id).collect();
    let mut skills_by_member = load_skills_for_members(connection, &member_ids)?;
    for member in &mut members {
        if let Some((required, available)) = skills_by_member.remove(&member.id) {
            member.required_skill_ids = required;
            member.available_skill_ids = available;
        }
    }

    for member in members {
        grouped.entry(member.team_id).or_default().push(member);
    }
    Ok(grouped)
}

pub(super) fn sync_members(
    connection: &Connection,
    team_id: i64,
    members: &[SaveAgentTeamDbMember<'_>],
    now: i64,
) -> rusqlite::Result<Vec<i64>> {
    let mut saved_ids = Vec::with_capacity(members.len());
    for (index, member) in members.iter().enumerate() {
        let sort_order = index as i64;
        let member_id = match member.id.filter(|id| *id > 0) {
            Some(existing_id) => {
                let updated = connection.execute(
                    "UPDATE team_members
                     SET name = ?1, abbr = ?2, avatar_color = ?3, summary = ?4,
                         agent_profile_id = ?5, default_model = ?6, tool_permission = ?7,
                         instructions = ?8, sort_order = ?9, updated_at = ?10
                     WHERE id = ?11 AND team_id = ?12 AND del = 0",
                    params![
                        member.name,
                        member.abbr,
                        member.avatar_color,
                        member.summary,
                        member.agent_profile_id,
                        member.default_model,
                        member.tool_permission.as_db_str(),
                        member.instructions,
                        sort_order,
                        now,
                        existing_id,
                        team_id
                    ],
                )?;
                if updated > 0 {
                    existing_id
                } else {
                    insert_member(connection, team_id, member, sort_order, now)?
                }
            }
            None => insert_member(connection, team_id, member, sort_order, now)?,
        };
        replace_member_skills(
            connection,
            member_id,
            member.required_skill_ids,
            member.available_skill_ids,
        )?;
        saved_ids.push(member_id);
    }

    soft_delete_removed_members(connection, team_id, &saved_ids, now)?;
    Ok(saved_ids)
}

fn insert_member(
    connection: &Connection,
    team_id: i64,
    member: &SaveAgentTeamDbMember<'_>,
    sort_order: i64,
    now: i64,
) -> rusqlite::Result<i64> {
    connection.execute(
        "INSERT INTO team_members (
            team_id, name, abbr, avatar_color, summary, agent_profile_id,
            default_model, tool_permission, instructions, sort_order, del, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?11)",
        params![
            team_id,
            member.name,
            member.abbr,
            member.avatar_color,
            member.summary,
            member.agent_profile_id,
            member.default_model,
            member.tool_permission.as_db_str(),
            member.instructions,
            sort_order,
            now
        ],
    )?;
    Ok(connection.last_insert_rowid())
}

fn replace_member_skills(
    connection: &Connection,
    member_id: i64,
    required_skill_ids: &[i64],
    available_skill_ids: &[i64],
) -> rusqlite::Result<()> {
    connection.execute(
        "DELETE FROM team_member_skills WHERE member_id = ?1",
        params![member_id],
    )?;

    let mut seen = HashSet::new();
    let mut order = 0_i64;
    for skill_id in required_skill_ids {
        if seen.insert(*skill_id) {
            connection.execute(
                "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    member_id,
                    skill_id,
                    SkillRequirementKind::Required.as_db_str(),
                    order
                ],
            )?;
            order += 1;
        }
    }

    for skill_id in available_skill_ids {
        if seen.insert(*skill_id) {
            connection.execute(
                "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    member_id,
                    skill_id,
                    SkillRequirementKind::Available.as_db_str(),
                    order
                ],
            )?;
            order += 1;
        }
    }
    Ok(())
}

fn soft_delete_removed_members(
    connection: &Connection,
    team_id: i64,
    kept_member_ids: &[i64],
    now: i64,
) -> rusqlite::Result<()> {
    if kept_member_ids.is_empty() {
        connection.execute(
            "UPDATE team_members SET del = 1, updated_at = ?1 WHERE team_id = ?2 AND del = 0",
            params![now, team_id],
        )?;
        return Ok(());
    }

    let placeholders = vec!["?"; kept_member_ids.len()].join(", ");
    let sql = format!(
        "UPDATE team_members
         SET del = 1, updated_at = ?1
         WHERE team_id = ?2 AND del = 0 AND id NOT IN ({placeholders})"
    );
    let mut values: Vec<Value> = Vec::with_capacity(kept_member_ids.len() + 2);
    values.push(Value::Integer(now));
    values.push(Value::Integer(team_id));
    for id in kept_member_ids {
        values.push(Value::Integer(*id));
    }
    connection.execute(&sql, params_from_iter(values))?;
    Ok(())
}

fn load_skills_for_members(
    connection: &Connection,
    member_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, (Vec<i64>, Vec<i64>)>> {
    let mut map: HashMap<i64, (Vec<i64>, Vec<i64>)> = HashMap::new();
    if member_ids.is_empty() {
        return Ok(map);
    }

    let placeholders = vec!["?"; member_ids.len()].join(", ");
    let sql = format!(
        "SELECT tms.member_id, tms.skill_id, tms.requirement_kind
         FROM team_member_skills AS tms
         INNER JOIN saved_agent_skills AS s ON s.id = tms.skill_id
         WHERE s.del = 0 AND tms.member_id IN ({placeholders})
         ORDER BY tms.member_id ASC, tms.sort_order ASC, tms.skill_id ASC"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(member_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let member_id: i64 = row.get(0)?;
        let skill_id: i64 = row.get(1)?;
        let kind_str: String = row.get(2)?;
        let kind =
            SkillRequirementKind::from_db_str(&kind_str).ok_or(rusqlite::Error::InvalidQuery)?;
        let entry = map.entry(member_id).or_default();
        match kind {
            SkillRequirementKind::Required => entry.0.push(skill_id),
            SkillRequirementKind::Available => entry.1.push(skill_id),
        }
    }
    Ok(map)
}

fn member_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TeamMemberRecord> {
    let permission_str: String = row.get(8)?;
    let tool_permission =
        ToolPermission::from_db_str(&permission_str).ok_or(rusqlite::Error::InvalidQuery)?;
    Ok(TeamMemberRecord {
        id: row.get(0)?,
        team_id: row.get(1)?,
        name: row.get(2)?,
        abbr: row.get(3)?,
        avatar_color: row.get(4)?,
        summary: row.get(5)?,
        agent_profile_id: row.get(6)?,
        default_model: row.get(7)?,
        tool_permission,
        instructions: row.get(9)?,
        sort_order: row.get(10)?,
        required_skill_ids: Vec::new(),
        available_skill_ids: Vec::new(),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}
