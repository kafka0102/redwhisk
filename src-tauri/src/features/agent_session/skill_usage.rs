use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

use crate::agent::skill_prompt::{extract_resolved_skill_mentions, ResolvedSkillMention};
use crate::agent_skill::index::{AgentSkillIndex, DEFAULT_SKILL_CACHE_TTL};
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::db::skill_usage_repository::SkillUsageRepository;
use crate::types::skill_usage::SkillUsageScene;

pub(super) fn current_usage_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn resolve_issue_launch_skill_names(
    connection: &Connection,
    skill_ids: &[i64],
    workflow_skill_name: Option<&str>,
) -> Vec<String> {
    if !skill_ids.is_empty() {
        match SavedAgentSkillRepository::new(connection).find_skills_by_ids(skill_ids) {
            Ok(rows) => {
                let names: Vec<String> = rows
                    .into_iter()
                    .map(|row| row.name.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .collect();
                if !names.is_empty() {
                    return names;
                }
            }
            Err(error) => {
                crate::logging::error_kv(
                    "skill_usage",
                    "failed to resolve saved skill names for issue_launch",
                    &[("error", &error.to_string())],
                );
            }
        }
    }

    workflow_skill_name
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| vec![name.to_string()])
        .unwrap_or_default()
}

pub(super) fn record_issue_launch_skill_usage(
    connection: &Connection,
    skill_ids: &[i64],
    workflow_skill_name: Option<&str>,
    workflow_run_node_id: Option<&str>,
    used_at_ms: i64,
) -> bool {
    if workflow_run_node_id.is_some() {
        return false;
    }
    let names = resolve_issue_launch_skill_names(connection, skill_ids, workflow_skill_name);
    record_batch_best_effort(connection, SkillUsageScene::IssueLaunch, &names, used_at_ms)
}

pub(super) fn record_resolved_composer_skill_usage(
    connection: &Connection,
    resolved_skills: &[ResolvedSkillMention],
    used_at_ms: i64,
) -> bool {
    if resolved_skills.is_empty() {
        return false;
    }
    let names: Vec<String> = resolved_skills
        .iter()
        .map(|skill| skill.name.clone())
        .collect();
    record_batch_best_effort(
        connection,
        SkillUsageScene::SessionComposer,
        &names,
        used_at_ms,
    )
}

pub(super) fn record_standalone_tui_initial_prompt_skill_usage(
    connection: &Connection,
    agent_skills: &AgentSkillIndex,
    project_id: i64,
    session_id: i64,
    initial_prompt: Option<&str>,
    used_at_ms: i64,
) -> bool {
    let Some(prompt) = initial_prompt
        .map(str::trim)
        .filter(|text| text.contains('$'))
    else {
        return false;
    };
    let session = match AgentSessionRepository::new(connection).find_by_id(session_id) {
        Ok(Some(session)) => session,
        Ok(None) => return false,
        Err(error) => {
            crate::logging::error_kv(
                "skill_usage",
                "failed to load standalone session for skill usage tracking",
                &[("error", &error.to_string())],
            );
            return false;
        }
    };
    if session.display_mode != "tui" {
        return false;
    }
    let profile = match AgentProfileRepository::new(connection)
        .find_profile_by_id(session.agent_profile_id)
    {
        Ok(Some(profile)) => profile,
        Ok(None) => return false,
        Err(error) => {
            crate::logging::error_kv(
                "skill_usage",
                "failed to load agent profile for standalone skill usage tracking",
                &[("error", &error.to_string())],
            );
            return false;
        }
    };

    let (list_response, _) = agent_skills.list_for_workspace(
        Some(profile.agent_type),
        Some(project_id),
        Some(session.working_dir.as_str()),
        Instant::now(),
        DEFAULT_SKILL_CACHE_TTL,
    );
    let (_, resolved_skills) = extract_resolved_skill_mentions(prompt, &list_response.skills);
    record_resolved_composer_skill_usage(connection, &resolved_skills, used_at_ms)
}

fn record_batch_best_effort(
    connection: &Connection,
    scene: SkillUsageScene,
    names: &[String],
    used_at_ms: i64,
) -> bool {
    if names.is_empty() {
        return false;
    }
    match SkillUsageRepository::new(connection).record_usage_batch(scene, names, used_at_ms) {
        Ok(recorded) => recorded,
        Err(error) => {
            crate::logging::error_kv(
                "skill_usage",
                "failed to persist skill usage stats",
                &[("scene", scene.as_str()), ("error", &error.to_string())],
            );
            false
        }
    }
}
