use std::collections::HashSet;
use std::path::Path;

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRecord, AgentSkillScope};

pub fn trim_workspace_path(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == "/" {
        return Some("/");
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        Some("/")
    } else {
        Some(stripped)
    }
}

pub fn normalize_workspace_key(workspace_path: &str) -> String {
    let Some(trimmed) = trim_workspace_path(workspace_path) else {
        return String::new();
    };
    Path::new(trimmed)
        .canonicalize()
        .map(|canonical| canonical.to_string_lossy().into_owned())
        .unwrap_or_else(|_| trimmed.to_string())
}

pub fn filter_skills(
    skills: &[AgentSkillRecord],
    agent_type: Option<&AgentType>,
) -> Vec<AgentSkillRecord> {
    skills
        .iter()
        .filter(|skill| {
            agent_type
                .map(|agent_type| &skill.agent_type == agent_type)
                .unwrap_or(true)
        })
        .cloned()
        .collect()
}

/// 合并全局与项目 skill，并按 `(name.to_ascii_lowercase(), agent_type)` 去重。
///
/// 项目内与全局同名同类（忽略 ASCII 大小写）时，优先保留项目版本并将 `overrides_global`
/// 设为 `true`，丢弃全局重复项；项目独有与全局独有记录的 `overrides_global` 保持 `false`。
pub fn merge_global_with_project(
    global_skills: Vec<AgentSkillRecord>,
    project_skills: Vec<AgentSkillRecord>,
) -> Vec<AgentSkillRecord> {
    let global_keys: HashSet<(String, AgentType)> = global_skills
        .iter()
        .map(|skill| (skill.name.to_ascii_lowercase(), skill.agent_type.clone()))
        .collect();
    let project_keys: HashSet<(String, AgentType)> = project_skills
        .iter()
        .map(|skill| (skill.name.to_ascii_lowercase(), skill.agent_type.clone()))
        .collect();

    let mut skills: Vec<AgentSkillRecord> = global_skills
        .into_iter()
        .filter(|skill| {
            !project_keys.contains(&(skill.name.to_ascii_lowercase(), skill.agent_type.clone()))
        })
        .map(|mut skill| {
            skill.overrides_global = false;
            skill
        })
        .collect();
    skills.extend(project_skills.into_iter().map(|mut skill| {
        skill.overrides_global =
            global_keys.contains(&(skill.name.to_ascii_lowercase(), skill.agent_type.clone()));
        skill
    }));
    skills
}

pub fn skills_signature_changed(old: &[AgentSkillRecord], new: &[AgentSkillRecord]) -> bool {
    if old.len() != new.len() {
        return true;
    }
    normalized_skill_signatures(old) != normalized_skill_signatures(new)
}

type SkillSignatureKey<'a> = (
    u8,
    u8,
    Option<i64>,
    &'a str,
    &'a str,
    &'a str,
    Option<&'a str>,
    bool,
    bool,
    bool,
);

fn normalized_skill_signatures(skills: &[AgentSkillRecord]) -> Vec<SkillSignatureKey<'_>> {
    let mut keys: Vec<SkillSignatureKey<'_>> = skills
        .iter()
        .map(|skill| {
            (
                agent_type_rank(&skill.agent_type),
                scope_rank(&skill.scope),
                skill.project_id,
                skill.name.as_str(),
                skill.path.as_str(),
                skill.source_root.as_str(),
                skill.description.as_deref(),
                skill.user_invocable,
                skill.disable_model_invocation,
                skill.overrides_global,
            )
        })
        .collect();
    keys.sort_unstable();
    keys
}

fn agent_type_rank(agent_type: &AgentType) -> u8 {
    match agent_type {
        AgentType::Codex => 0,
        AgentType::Claude => 1,
        AgentType::OpenCode => 2,
        AgentType::Grok => 3,
        AgentType::DeepSeek => 4,
        AgentType::Antigravity => 5,
    }
}

fn scope_rank(scope: &AgentSkillScope) -> u8 {
    match scope {
        AgentSkillScope::Project => 0,
        AgentSkillScope::Global => 1,
    }
}
