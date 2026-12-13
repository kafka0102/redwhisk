use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::helpers::{
    agent_team_not_found, open_agent_team_database, team_database_error, team_member_not_found,
    with_savepoint,
};
use super::validation::{build_duplicate_team_name, validate_and_prepare_save_team};
use crate::db::agent_team_repository::{
    AgentTeamRepository, SaveAgentTeamDbInput, SaveAgentTeamDbMember,
};
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::agent_team::{
    AgentTeamDeleteImpact, AgentTeamListResponse, AgentTeamRecord, DeleteAgentTeamInput,
    DuplicateAgentTeamInput, GetAgentTeamDeleteImpactInput, GetAgentTeamInput,
    GetTeamMemberDeleteImpactInput, SaveAgentTeamInput, SetDefaultAgentTeamInput,
    TeamMemberDeleteImpact,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub fn list_agent_teams_in_connection(
    connection: &Connection,
) -> Result<AgentTeamListResponse, CommandError> {
    let teams = AgentTeamRepository::new(connection)
        .list_teams()
        .map_err(team_database_error)?;
    Ok(AgentTeamListResponse { teams })
}

pub fn list_agent_teams_in_data_dir(
    data_dir: impl AsRef<Path>,
) -> Result<AgentTeamListResponse, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    list_agent_teams_in_connection(&database.connection)
}

pub fn get_agent_team_in_connection(
    connection: &Connection,
    input: GetAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    AgentTeamRepository::new(connection)
        .find_team_by_id(input.id)
        .map_err(team_database_error)?
        .ok_or_else(|| agent_team_not_found(input.id))
}

pub fn get_agent_team_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    get_agent_team_in_connection(&database.connection, input)
}

pub fn save_agent_team_in_connection(
    connection: &Connection,
    input: SaveAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let team_repo = AgentTeamRepository::new(connection);
    if let Some(existing_id) = input.id {
        if team_repo
            .find_team_by_id(existing_id)
            .map_err(team_database_error)?
            .is_none()
        {
            return Err(agent_team_not_found(existing_id));
        }
    }

    let validated = validate_and_prepare_save_team(connection, input)?;
    let is_update = validated.id.is_some();

    with_savepoint(connection, "save_agent_team_service", || {
        let db_members: Vec<SaveAgentTeamDbMember<'_>> = validated
            .members
            .iter()
            .map(|member| SaveAgentTeamDbMember {
                id: member.id,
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

        let saved = team_repo
            .save_team(&SaveAgentTeamDbInput {
                id: validated.id,
                name: &validated.name,
                description: &validated.description,
                enable_leader: validated.enable_leader,
                leader_member_index: validated.leader_member_index,
                max_dispatch_rounds: validated.max_dispatch_rounds,
                members: &db_members,
            })
            .map_err(team_database_error)?;

        if is_update {
            let active_member_ids: Vec<i64> = saved.members.iter().map(|m| m.id).collect();
            WorkflowRepository::new(connection)
                .clear_removed_member_references(saved.id, &active_member_ids)
                .map_err(team_database_error)?;
        }

        Ok(saved)
    })
}

pub fn save_agent_team_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: SaveAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    save_agent_team_in_connection(&database.connection, input)
}

pub fn duplicate_agent_team_in_connection(
    connection: &Connection,
    input: DuplicateAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let team_repo = AgentTeamRepository::new(connection);
    let source = team_repo
        .find_team_by_id(input.id)
        .map_err(team_database_error)?
        .ok_or_else(|| agent_team_not_found(input.id))?;
    let copy_name =
        build_duplicate_team_name(connection, &source.name).map_err(team_database_error)?;
    team_repo
        .duplicate_team(input.id, &copy_name)
        .map_err(team_database_error)?
        .ok_or_else(|| agent_team_not_found(input.id))
}

pub fn duplicate_agent_team_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: DuplicateAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    duplicate_agent_team_in_connection(&database.connection, input)
}

pub fn set_default_agent_team_in_connection(
    connection: &Connection,
    input: SetDefaultAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let team_repo = AgentTeamRepository::new(connection);
    let updated = team_repo
        .set_default_team(input.id)
        .map_err(team_database_error)?;
    if !updated {
        return Err(agent_team_not_found(input.id));
    }
    team_repo
        .find_team_by_id(input.id)
        .map_err(team_database_error)?
        .ok_or_else(|| agent_team_not_found(input.id))
}

pub fn set_default_agent_team_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: SetDefaultAgentTeamInput,
) -> Result<AgentTeamRecord, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    set_default_agent_team_in_connection(&database.connection, input)
}

pub fn get_agent_team_delete_impact_in_connection(
    connection: &Connection,
    input: GetAgentTeamDeleteImpactInput,
) -> Result<AgentTeamDeleteImpact, CommandError> {
    let team_repo = AgentTeamRepository::new(connection);
    let team = team_repo
        .find_team_by_id(input.id)
        .map_err(team_database_error)?
        .ok_or_else(|| agent_team_not_found(input.id))?;
    let active_count = team_repo
        .count_active_teams()
        .map_err(team_database_error)?;
    let bound_workflow_names = WorkflowRepository::new(connection)
        .list_workflow_names_using_team(input.id)
        .map_err(team_database_error)?;

    Ok(AgentTeamDeleteImpact {
        team_id: team.id,
        is_last_team: active_count <= 1,
        is_default: team.is_default,
        bound_workflow_names,
    })
}

pub fn get_agent_team_delete_impact_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetAgentTeamDeleteImpactInput,
) -> Result<AgentTeamDeleteImpact, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    get_agent_team_delete_impact_in_connection(&database.connection, input)
}

pub fn delete_agent_team_in_connection(
    connection: &Connection,
    input: DeleteAgentTeamInput,
) -> Result<(), CommandError> {
    let team_repo = AgentTeamRepository::new(connection);
    if team_repo
        .find_team_by_id(input.id)
        .map_err(team_database_error)?
        .is_none()
    {
        return Err(agent_team_not_found(input.id));
    }

    let active_count = team_repo
        .count_active_teams()
        .map_err(team_database_error)?;
    if active_count <= 1 {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "At least one agent team must remain; the last team cannot be deleted.",
        )
        .with_reason("lastAgentTeamCannotDelete")
        .with_detail(ErrorDetail::new("AgentTeam").with_value("teamId", input.id)));
    }

    with_savepoint(connection, "delete_agent_team_service", || {
        let next_default_team_id = team_repo
            .soft_delete_team(input.id)
            .map_err(team_database_error)?;
        if let Some(fallback_team_id) = next_default_team_id {
            WorkflowRepository::new(connection)
                .reassign_team_workflows(input.id, fallback_team_id)
                .map_err(team_database_error)?;
        }
        Ok(())
    })
}

pub fn delete_agent_team_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: DeleteAgentTeamInput,
) -> Result<(), CommandError> {
    let database = open_agent_team_database(data_dir)?;
    delete_agent_team_in_connection(&database.connection, input)
}

pub fn get_team_member_delete_impact_in_connection(
    connection: &Connection,
    input: GetTeamMemberDeleteImpactInput,
) -> Result<TeamMemberDeleteImpact, CommandError> {
    let member_row: Option<(i64, bool, Option<i64>)> = connection
        .query_row(
            "SELECT t.id, t.enable_leader, t.leader_member_id
             FROM team_members AS m
             INNER JOIN agent_teams AS t ON t.id = m.team_id
             WHERE m.id = ?1 AND m.del = 0 AND t.del = 0",
            params![input.member_id],
            |row| Ok((row.get(0)?, row.get::<_, i64>(1)? == 1, row.get(2)?)),
        )
        .optional()
        .map_err(team_database_error)?;

    let Some((actual_team_id, enable_leader, leader_member_id)) = member_row else {
        return Err(team_member_not_found(input.member_id));
    };

    if let Some(expected_team_id) = input.team_id {
        if expected_team_id != actual_team_id {
            return Err(team_member_not_found(input.member_id));
        }
    }

    let workflow_node_refs = WorkflowRepository::new(connection)
        .list_workflow_refs_using_member(actual_team_id, input.member_id)
        .map_err(team_database_error)?;

    Ok(TeamMemberDeleteImpact {
        team_id: actual_team_id,
        member_id: input.member_id,
        is_leader: enable_leader && leader_member_id == Some(input.member_id),
        workflow_node_refs,
    })
}

pub fn get_team_member_delete_impact_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetTeamMemberDeleteImpactInput,
) -> Result<TeamMemberDeleteImpact, CommandError> {
    let database = open_agent_team_database(data_dir)?;
    get_team_member_delete_impact_in_connection(&database.connection, input)
}
