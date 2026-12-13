use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

use crate::types::agent_profile::AgentType;
use crate::types::agent_team::{AgentTeamRecord, TeamMemberRecord};
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::workflow::{
    WorkflowExecutionSnapshot, WorkflowSnapshotAgentProfile, WorkflowSnapshotMember,
    WorkflowSnapshotSkill,
};

use super::workflow_repository::WorkflowRepository;

pub(super) fn load_execution_snapshot(
    connection: &Connection,
    workflow_repo: &WorkflowRepository<'_>,
    team: AgentTeamRecord,
    workflow_id: Option<i64>,
) -> rusqlite::Result<Option<WorkflowExecutionSnapshot>> {
    let workflow = match workflow_id {
        Some(id) => workflow_repo.find_workflow_by_id(id)?,
        None => workflow_repo.find_default_workflow()?,
    };
    let Some(workflow) = workflow else {
        return Ok(None);
    };

    let profile_ids: Vec<i64> = team
        .members
        .iter()
        .filter_map(|m| m.agent_profile_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let profiles = load_snapshot_profiles(connection, &profile_ids)?;

    let skill_ids: Vec<i64> = team
        .members
        .iter()
        .flat_map(|m| {
            m.required_skill_ids
                .iter()
                .chain(m.available_skill_ids.iter())
                .copied()
        })
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let skills = load_snapshot_skills(connection, &skill_ids)?;

    let members = team
        .members
        .iter()
        .map(|member| build_snapshot_member(member, &profiles, &skills))
        .collect();

    Ok(Some(WorkflowExecutionSnapshot {
        workflow,
        team,
        members,
    }))
}

fn build_snapshot_member(
    member: &TeamMemberRecord,
    profiles: &HashMap<i64, WorkflowSnapshotAgentProfile>,
    skills: &HashMap<i64, WorkflowSnapshotSkill>,
) -> WorkflowSnapshotMember {
    let agent_profile = member
        .agent_profile_id
        .and_then(|id| profiles.get(&id).cloned());
    let required_skills = member
        .required_skill_ids
        .iter()
        .filter_map(|id| skills.get(id).cloned())
        .collect();
    let available_skills = member
        .available_skill_ids
        .iter()
        .filter_map(|id| skills.get(id).cloned())
        .collect();
    WorkflowSnapshotMember {
        member: member.clone(),
        agent_profile,
        required_skills,
        available_skills,
    }
}

fn load_snapshot_profiles(
    connection: &Connection,
    profile_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, WorkflowSnapshotAgentProfile>> {
    let mut map = HashMap::new();
    if profile_ids.is_empty() {
        return Ok(map);
    }
    let placeholders = vec!["?"; profile_ids.len()].join(", ");
    let sql = format!(
        "SELECT id, name, agent_type, command, mode, dangerous, enabled
         FROM agent_profiles
         WHERE del = 0 AND id IN ({placeholders})"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(profile_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let agent_type_str: String = row.get(2)?;
        let agent_type =
            AgentType::from_db_str(&agent_type_str).ok_or(rusqlite::Error::InvalidQuery)?;
        map.insert(
            id,
            WorkflowSnapshotAgentProfile {
                id,
                name: row.get(1)?,
                agent_type,
                command: row.get(3)?,
                mode: row.get(4)?,
                dangerous: row.get::<_, i64>(5)? != 0,
                enabled: row.get::<_, i64>(6)? != 0,
            },
        );
    }
    Ok(map)
}

fn load_snapshot_skills(
    connection: &Connection,
    skill_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, WorkflowSnapshotSkill>> {
    let mut map = HashMap::new();
    if skill_ids.is_empty() {
        return Ok(map);
    }
    let placeholders = vec!["?"; skill_ids.len()].join(", ");
    let sql = format!(
        "SELECT id, name, source_kind, summary, managed_path
         FROM saved_agent_skills
         WHERE del = 0 AND id IN ({placeholders})"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(skill_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let source_kind_str: String = row.get(2)?;
        let source_kind =
            SkillSourceKind::from_db_str(&source_kind_str).ok_or(rusqlite::Error::InvalidQuery)?;
        map.insert(
            id,
            WorkflowSnapshotSkill {
                id,
                name: row.get(1)?,
                source_kind,
                summary: row.get(3)?,
                managed_path: row.get(4)?,
            },
        );
    }
    Ok(map)
}

pub(super) fn find_workflow_team_id(
    connection: &Connection,
    workflow_id: Option<i64>,
) -> rusqlite::Result<Option<i64>> {
    match workflow_id {
        Some(id) => connection
            .query_row(
                "SELECT default_team_id FROM workflow_definitions WHERE id = ?1 AND del = 0",
                params![id],
                |row| row.get(0),
            )
            .optional(),
        None => connection
            .query_row(
                "SELECT default_team_id FROM workflow_definitions WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional(),
    }
}
