use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRefreshStatus, AgentSkillScope};

use super::{merge_global_with_project, test_skill as skill, AgentSkillIndex};

#[test]
fn list_returns_global_and_matching_project_skills_for_agent_type() {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![
        skill(
            "onespec",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/tmp/global/codex/onespec/SKILL.md",
        ),
        skill(
            "web-access",
            AgentType::Claude,
            AgentSkillScope::Global,
            None,
            "/tmp/global/claude/web-access/SKILL.md",
        ),
    ]);
    index.replace_project(
        7,
        vec![skill(
            "project-codex",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/tmp/repo/.agents/skills/project-codex/SKILL.md",
        )],
    );

    let response = index.list(Some(AgentType::Codex), Some(7));

    assert_eq!(response.skills.len(), 2);
    assert!(response
        .skills
        .iter()
        .all(|skill| skill.agent_type == AgentType::Codex));
    assert!(response
        .skills
        .iter()
        .any(|skill| skill.scope == AgentSkillScope::Global));
    assert!(response
        .skills
        .iter()
        .any(|skill| skill.scope == AgentSkillScope::Project));
}

#[test]
fn list_keeps_global_skill_for_other_agent_type_when_project_has_same_name() {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![skill(
        "review",
        AgentType::Claude,
        AgentSkillScope::Global,
        None,
        "/home/u/.claude/skills/review/SKILL.md",
    )]);
    index.replace_project(
        7,
        vec![skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo/.agents/skills/review/SKILL.md",
        )],
    );

    let response = index.list(None, Some(7));

    // 项目内 Codex 与全局 Claude 属于不同 agent_type 的同名 skill，互为独立记录，均保留。
    assert_eq!(response.skills.len(), 2);
    assert!(response.skills.iter().any(
        |skill| skill.agent_type == AgentType::Claude && skill.scope == AgentSkillScope::Global
    ));
    assert!(response.skills.iter().any(
        |skill| skill.agent_type == AgentType::Codex && skill.scope == AgentSkillScope::Project
    ));
}

#[test]
fn list_dedupes_global_skill_when_project_has_same_name_and_agent_type() {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![skill(
        "review",
        AgentType::Codex,
        AgentSkillScope::Global,
        None,
        "/home/u/.agents/skills/review/SKILL.md",
    )]);
    index.replace_project(
        7,
        vec![skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo/.agents/skills/review/SKILL.md",
        )],
    );

    let response = index.list(None, Some(7));

    // 项目与全局存在同名同类（Codex）skill，视为同一条记录，优先保留项目路径。
    assert_eq!(response.skills.len(), 1);
    assert_eq!(response.skills[0].scope, AgentSkillScope::Project);
    assert_eq!(
        response.skills[0].path,
        "/repo/.agents/skills/review/SKILL.md"
    );
}

#[test]
fn list_global_scope_keeps_duplicate_names_across_source_roots() {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![
        skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/home/u/.agents/skills/review/SKILL.md",
        ),
        skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/home/u/.codex/skills/review/SKILL.md",
        ),
    ]);

    let response = index.list(None, None);

    // 全局范围内同名同类但路径不同的 skill 仍为独立记录。
    assert_eq!(response.skills.len(), 2);
    assert_ne!(response.skills[0].path, response.skills[1].path);
}

#[test]
fn list_preserves_duplicate_names_with_distinct_paths() {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![
        skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/tmp/a/review/SKILL.md",
        ),
        skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/tmp/b/review/SKILL.md",
        ),
    ]);

    let response = index.list(Some(AgentType::Codex), None);

    assert_eq!(response.skills.len(), 2);
    assert_ne!(response.skills[0].path, response.skills[1].path);
}

#[test]
fn project_failed_does_not_override_global_error() {
    let index = AgentSkillIndex::default();
    index.mark_global_failed("global failed");
    index.mark_project_failed(7, "project failed");

    let global_response = index.list(None, None);
    let project_response = index.list(None, Some(7));

    assert_eq!(
        global_response.global_status,
        AgentSkillRefreshStatus::Failed
    );
    assert_eq!(
        global_response.project_status,
        AgentSkillRefreshStatus::Idle
    );
    assert_eq!(global_response.last_error.as_deref(), Some("global failed"));
    assert_eq!(
        project_response.global_status,
        AgentSkillRefreshStatus::Failed
    );
    assert_eq!(
        project_response.project_status,
        AgentSkillRefreshStatus::Failed
    );
    assert_eq!(
        project_response.last_error.as_deref(),
        Some("project failed")
    );
}

#[test]
fn global_replace_does_not_clear_project_error() {
    let index = AgentSkillIndex::default();
    index.mark_project_failed(7, "project failed");

    index.replace_global(vec![skill(
        "onespec",
        AgentType::Codex,
        AgentSkillScope::Global,
        None,
        "/tmp/global/codex/onespec/SKILL.md",
    )]);

    let response = index.list(None, Some(7));

    assert_eq!(response.global_status, AgentSkillRefreshStatus::Ready);
    assert_eq!(response.project_status, AgentSkillRefreshStatus::Failed);
    assert_eq!(response.last_error.as_deref(), Some("project failed"));
}

#[test]
fn list_returns_idle_status_for_unknown_project() {
    let index = AgentSkillIndex::default();
    index.mark_project_failed(7, "project failed");

    let response = index.list(None, Some(8));

    assert_eq!(response.project_status, AgentSkillRefreshStatus::Idle);
    assert_eq!(response.last_error, None);
}

#[test]
fn merge_global_with_project_matches_case_insensitively_and_sets_overrides_global() {
    let global = vec![
        skill(
            "Review",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/global/codex/Review/SKILL.md",
        ),
        skill(
            "global-only",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/global/codex/global-only/SKILL.md",
        ),
        skill(
            "Review",
            AgentType::Claude,
            AgentSkillScope::Global,
            None,
            "/global/claude/Review/SKILL.md",
        ),
    ];
    let project = vec![
        skill(
            "review",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/project/codex/review/SKILL.md",
        ),
        skill(
            "local-only",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/project/codex/local-only/SKILL.md",
        ),
    ];

    let merged = merge_global_with_project(global, project);

    let codex_review = merged
        .iter()
        .find(|s| s.name == "review" && s.agent_type == AgentType::Codex)
        .expect("project codex review");
    assert_eq!(codex_review.scope, AgentSkillScope::Project);
    assert!(codex_review.overrides_global);

    let claude_review = merged
        .iter()
        .find(|s| s.name == "Review" && s.agent_type == AgentType::Claude)
        .expect("global claude review");
    assert_eq!(claude_review.scope, AgentSkillScope::Global);
    assert!(!claude_review.overrides_global);

    let local_only = merged
        .iter()
        .find(|s| s.name == "local-only")
        .expect("local only");
    assert!(!local_only.overrides_global);

    let global_only = merged
        .iter()
        .find(|s| s.name == "global-only")
        .expect("global only");
    assert!(!global_only.overrides_global);
    assert_eq!(merged.len(), 4);
}
