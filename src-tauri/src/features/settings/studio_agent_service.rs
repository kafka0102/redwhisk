use std::collections::HashSet;
use std::path::Path;

use rusqlite::Connection;

use super::agent_command_check::map_agent_command_verify_error;
use super::builtin_agents::{
    builtin_agent_display_name, builtin_seed_command_name, BUILTIN_AGENT_SEED_ORDER,
};
use super::service::open_settings_database;
use crate::agent::command_detector::{AgentCommandDetector, ShellAgentCommandDetector};
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::types::agent_profile::AgentType;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::studio_agent::{
    AgentProfileDeleteImpact, AgentProfileProbeStatus, DiscoverLocalAgentClisResponse,
    DiscoveredLocalAgentCli, GetAgentProfileDeleteImpactInput,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalAgentCliProbeOutput {
    pub command: String,
    pub version: Option<String>,
}

/// 探测全部活跃且可见的智能体配置状态，并发现本机尚未添加的内置 CLI（纯只读，不写 DB）。
pub fn discover_local_agent_clis_with_prober<F>(
    connection: &Connection,
    mut prober: F,
) -> Result<DiscoverLocalAgentClisResponse, CommandError>
where
    F: FnMut(&AgentType, &str) -> Result<LocalAgentCliProbeOutput, String>,
{
    let repository = AgentProfileRepository::new(connection);
    let active_profiles = repository
        .list_active_profiles()
        .map_err(studio_agent_database_error)?;

    let configured_types: HashSet<AgentType> = active_profiles
        .iter()
        .map(|row| row.agent_type.clone())
        .collect();

    let mut profile_statuses = Vec::new();
    for profile in active_profiles {
        if profile.agent_type == AgentType::DeepSeek {
            continue;
        }
        let status = match prober(&profile.agent_type, &profile.command) {
            Ok(probe) => AgentProfileProbeStatus {
                profile_id: profile.id,
                available: true,
                version: probe.version,
                error_message: None,
            },
            Err(error_message) => AgentProfileProbeStatus {
                profile_id: profile.id,
                available: false,
                version: None,
                error_message: Some(error_message),
            },
        };
        profile_statuses.push(status);
    }

    let mut unconfigured_clis = Vec::new();
    for agent_type in BUILTIN_AGENT_SEED_ORDER {
        if configured_types.contains(&agent_type) {
            continue;
        }
        let command_name = builtin_seed_command_name(&agent_type);
        if let Ok(probe) = prober(&agent_type, command_name) {
            unconfigured_clis.push(DiscoveredLocalAgentCli {
                display_name: builtin_agent_display_name(&agent_type).to_string(),
                agent_type,
                command: probe.command,
                version: probe.version,
            });
        }
    }

    Ok(DiscoverLocalAgentClisResponse {
        profile_statuses,
        unconfigured_clis,
    })
}

pub fn discover_local_agent_clis_in_data_dir(
    data_dir: impl AsRef<Path>,
) -> Result<DiscoverLocalAgentClisResponse, CommandError> {
    let database = open_settings_database(data_dir)?;
    let detector = ShellAgentCommandDetector::new();
    discover_local_agent_clis_with_prober(&database.connection, |agent_type, command| {
        probe_local_agent_cli(&detector, agent_type, command)
    })
}

pub fn get_agent_profile_delete_impact_in_connection(
    connection: &Connection,
    input: GetAgentProfileDeleteImpactInput,
) -> Result<AgentProfileDeleteImpact, CommandError> {
    let profile_repository = AgentProfileRepository::new(connection);
    let profile = profile_repository
        .find_profile_by_id(input.id)
        .map_err(studio_agent_database_error)?;
    match profile {
        Some(row) if row.del == 0 => {}
        _ => {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Agent profile was not found.",
            )
            .with_reason("profileNotFound")
            .with_detail(ErrorDetail::new("AgentProfile").with_value("agentProfileId", input.id)));
        }
    }

    let visible_active_count = profile_repository
        .list_active_profiles()
        .map_err(studio_agent_database_error)?
        .into_iter()
        .filter(|row| row.agent_type != AgentType::DeepSeek)
        .count();
    let is_last_profile = visible_active_count <= 1;

    let active_session_count = AgentSessionRepository::new(connection)
        .count_running_sessions_by_profile_id(input.id)
        .map_err(studio_agent_database_error)?;
    let team_member_refs = AgentTeamRepository::new(connection)
        .list_active_member_refs_for_agent_profile(input.id)
        .map_err(studio_agent_database_error)?;

    Ok(AgentProfileDeleteImpact {
        profile_id: input.id,
        is_last_profile,
        active_session_count,
        team_member_refs,
    })
}

pub(crate) fn delete_agent_profile_and_clear_team_refs(
    connection: &Connection,
    profile_id: i64,
) -> Result<bool, rusqlite::Error> {
    connection.execute_batch("SAVEPOINT delete_agent_profile_and_clear_team_refs;")?;
    let result = (|| {
        let deleted = AgentProfileRepository::new(connection).soft_delete_profile(profile_id)?;
        if deleted {
            AgentTeamRepository::new(connection).clear_agent_profile_references(profile_id)?;
        }
        Ok(deleted)
    })();
    match result {
        Ok(deleted) => {
            connection
                .execute_batch("RELEASE SAVEPOINT delete_agent_profile_and_clear_team_refs;")?;
            Ok(deleted)
        }
        Err(error) => {
            let _ = connection.execute_batch(
                "ROLLBACK TO SAVEPOINT delete_agent_profile_and_clear_team_refs; RELEASE SAVEPOINT delete_agent_profile_and_clear_team_refs;",
            );
            Err(error)
        }
    }
}

pub fn get_agent_profile_delete_impact_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetAgentProfileDeleteImpactInput,
) -> Result<AgentProfileDeleteImpact, CommandError> {
    let database = open_settings_database(data_dir)?;
    get_agent_profile_delete_impact_in_connection(&database.connection, input)
}

fn probe_local_agent_cli(
    detector: &ShellAgentCommandDetector,
    agent_type: &AgentType,
    raw_command: &str,
) -> Result<LocalAgentCliProbeOutput, String> {
    detector
        .verify_agent_command(agent_type, raw_command)
        .map(|verified| LocalAgentCliProbeOutput {
            command: verified.command,
            version: verified.version_output,
        })
        .map_err(|error| map_agent_command_verify_error(error).message)
}

fn studio_agent_database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to query studio agent settings.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
