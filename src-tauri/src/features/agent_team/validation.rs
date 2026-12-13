use std::collections::HashSet;

use rusqlite::Connection;

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::types::agent_team::{SaveAgentTeamInput, SaveTeamMemberInput, ToolPermission};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

const DEFAULT_MEMBER_AVATAR_COLOR: &str = "#2563eb";

pub(super) struct ValidatedTeamMember {
    pub id: Option<i64>,
    pub name: String,
    pub abbr: String,
    pub avatar_color: String,
    pub summary: String,
    pub agent_profile_id: Option<i64>,
    pub default_model: Option<String>,
    pub tool_permission: ToolPermission,
    pub instructions: String,
    pub required_skill_ids: Vec<i64>,
    pub available_skill_ids: Vec<i64>,
}

pub(super) struct ValidatedSaveTeam {
    pub id: Option<i64>,
    pub name: String,
    pub description: String,
    pub enable_leader: bool,
    pub leader_member_index: Option<usize>,
    pub max_dispatch_rounds: i64,
    pub members: Vec<ValidatedTeamMember>,
}

pub(super) fn validate_and_prepare_save_team(
    connection: &Connection,
    input: SaveAgentTeamInput,
) -> Result<ValidatedSaveTeam, CommandError> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(validation_error(
            "Team name is required.",
            "teamNameRequired",
            "name",
        ));
    }

    if input.max_dispatch_rounds < 1 {
        return Err(validation_error(
            "Max dispatch rounds must be at least 1.",
            "teamMaxDispatchRoundsInvalid",
            "maxDispatchRounds",
        ));
    }

    let leader_member_index = resolve_leader_member_index(
        input.enable_leader,
        input.leader_member_id,
        input.leader_client_key.as_deref(),
        &input.members,
    )?;

    let mut validated_members = Vec::with_capacity(input.members.len());
    for member in input.members {
        validated_members.push(validate_member(connection, member)?);
    }

    Ok(ValidatedSaveTeam {
        id: input.id,
        name,
        description: input.description.trim().to_string(),
        enable_leader: input.enable_leader,
        leader_member_index,
        max_dispatch_rounds: input.max_dispatch_rounds,
        members: validated_members,
    })
}

pub(super) fn build_duplicate_team_name(
    connection: &Connection,
    source_name: &str,
) -> Result<String, rusqlite::Error> {
    let mut statement = connection.prepare("SELECT name FROM agent_teams WHERE del = 0")?;
    let existing_lower: HashSet<String> = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|name| name.to_lowercase())
        .collect();

    // Duplicate suffix required by agent-team spec.
    let base = format!("{}\u{0020}\u{526f}\u{672c}", source_name.trim());
    if !existing_lower.contains(&base.to_lowercase()) {
        return Ok(base);
    }

    let mut index = 2_usize;
    loop {
        let candidate = format!("{base} {index}");
        if !existing_lower.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
        index += 1;
    }
}

fn resolve_leader_member_index(
    enable_leader: bool,
    leader_member_id: Option<i64>,
    leader_client_key: Option<&str>,
    members: &[SaveTeamMemberInput],
) -> Result<Option<usize>, CommandError> {
    if !enable_leader {
        return Ok(None);
    }

    if let Some(client_key) = normalize_optional_string(leader_client_key) {
        let index = members
            .iter()
            .position(|member| {
                member
                    .client_key
                    .as_deref()
                    .and_then(|key| normalize_optional_string(Some(key)))
                    .as_deref()
                    == Some(client_key.as_str())
            })
            .ok_or_else(|| {
                validation_error(
                    "Leader member must belong to the current team's member list.",
                    "teamLeaderMemberInvalid",
                    "leaderMemberId",
                )
            })?;
        return Ok(Some(index));
    }

    if let Some(target_id) = leader_member_id {
        let index = members
            .iter()
            .position(|member| member.id == Some(target_id))
            .ok_or_else(|| {
                validation_error(
                    "Leader member must belong to the current team's member list.",
                    "teamLeaderMemberInvalid",
                    "leaderMemberId",
                )
            })?;
        return Ok(Some(index));
    }

    Ok(None)
}

fn validate_member(
    connection: &Connection,
    member: SaveTeamMemberInput,
) -> Result<ValidatedTeamMember, CommandError> {
    let name = member.name.trim().to_string();
    if name.is_empty() {
        return Err(validation_error(
            "Team member name is required.",
            "teamMemberNameRequired",
            "members",
        ));
    }

    let trimmed_abbr = member.abbr.trim();
    let abbr = if trimmed_abbr.is_empty() {
        name.chars()
            .next()
            .map(|ch| ch.to_string())
            .unwrap_or_default()
    } else {
        trimmed_abbr.to_string()
    };

    let avatar_color = validate_avatar_color(&member.avatar_color)?;

    if let Some(profile_id) = member.agent_profile_id {
        ensure_active_agent_profile(connection, profile_id)?;
    }

    let default_model = if member.agent_profile_id.is_some() {
        normalize_optional_string(member.default_model.as_deref())
    } else {
        None
    };

    let (required_skill_ids, available_skill_ids) = normalize_and_validate_skills(
        connection,
        &member.required_skill_ids,
        &member.available_skill_ids,
    )?;

    Ok(ValidatedTeamMember {
        id: member.id.filter(|id| *id > 0),
        name,
        abbr,
        avatar_color,
        summary: member.summary.trim().to_string(),
        agent_profile_id: member.agent_profile_id,
        default_model,
        tool_permission: member.tool_permission,
        instructions: member.instructions,
        required_skill_ids,
        available_skill_ids,
    })
}

fn validate_avatar_color(raw: &str) -> Result<String, CommandError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_MEMBER_AVATAR_COLOR.to_string());
    }

    let valid = trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed.chars().skip(1).all(|ch| ch.is_ascii_hexdigit());
    if !valid {
        return Err(validation_error(
            "Team member avatar color must be in #RRGGBB format.",
            "teamAvatarColorInvalid",
            "avatarColor",
        ));
    }

    Ok(trimmed.to_lowercase())
}

fn ensure_active_agent_profile(
    connection: &Connection,
    profile_id: i64,
) -> Result<(), CommandError> {
    let profile = AgentProfileRepository::new(connection)
        .find_profile_by_id(profile_id)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to query agent profile.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    match profile {
        Some(row) if row.del == 0 => Ok(()),
        _ => Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Bound agent profile was not found or has been deleted.",
        )
        .with_reason("agentProfileNotFound")
        .with_detail(ErrorDetail::new("AgentProfile").with_value("agentProfileId", profile_id))),
    }
}

fn normalize_and_validate_skills(
    connection: &Connection,
    raw_required: &[i64],
    raw_available: &[i64],
) -> Result<(Vec<i64>, Vec<i64>), CommandError> {
    let mut seen = HashSet::new();
    let mut required = Vec::with_capacity(raw_required.len());
    for skill_id in raw_required {
        if seen.insert(*skill_id) {
            required.push(*skill_id);
        }
    }

    let mut available = Vec::with_capacity(raw_available.len());
    for skill_id in raw_available {
        if seen.insert(*skill_id) {
            available.push(*skill_id);
        }
    }

    let all_ids: Vec<i64> = required.iter().chain(available.iter()).copied().collect();
    if !all_ids.is_empty() {
        let found = SavedAgentSkillRepository::new(connection)
            .find_skills_by_ids(&all_ids)
            .map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to query saved agent skills.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })?;
        let active_ids: HashSet<i64> = found.into_iter().map(|row| row.id).collect();
        for skill_id in all_ids {
            if !active_ids.contains(&skill_id) {
                return Err(CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Skill was not found or has been deleted.",
                )
                .with_reason("skillNotFound")
                .with_detail(ErrorDetail::new("SavedAgentSkill").with_value("skillId", skill_id)));
            }
        }
    }

    Ok((required, available))
}

fn normalize_optional_string(value: Option<&str>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn validation_error(message: &str, reason: &'static str, field: &str) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Field").with_value("name", field))
}
