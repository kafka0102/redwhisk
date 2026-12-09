use std::time::{Duration, Instant};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRefreshStatus, AgentSkillScope};

use super::{
    test_skill as skill, trim_workspace_path, AgentSkillIndex, SkillRefreshKey,
    DEFAULT_SKILL_CACHE_TTL,
};

#[test]
fn trim_workspace_path_preserves_root_and_strips_trailing_slashes() {
    assert_eq!(trim_workspace_path("/"), Some("/"));
    assert_eq!(trim_workspace_path("///"), Some("/"));
    assert_eq!(trim_workspace_path("  /  "), Some("/"));
    assert_eq!(trim_workspace_path("  /wt///  "), Some("/wt"));
    assert_eq!(trim_workspace_path("   "), None);
}

#[test]
fn replace_returns_true_when_only_path_agent_type_or_scope_changes() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    let base = skill(
        "tdd",
        AgentType::Codex,
        AgentSkillScope::Global,
        None,
        "/global/tdd/SKILL.md",
    );
    assert!(index.replace_global_at(vec![base.clone()], t0));
    assert!(!index.replace_global_at(vec![base.clone()], t0 + Duration::from_secs(1)));

    let mut path_changed = base.clone();
    path_changed.path = "/global/tdd/ALT.md".to_string();
    assert!(index.replace_global_at(vec![path_changed.clone()], t0 + Duration::from_secs(2)));
    assert!(!index.replace_global_at(vec![path_changed.clone()], t0 + Duration::from_secs(3)));

    let mut agent_changed = path_changed.clone();
    agent_changed.agent_type = AgentType::Claude;
    assert!(index.replace_global_at(vec![agent_changed.clone()], t0 + Duration::from_secs(4)));
    assert!(!index.replace_global_at(vec![agent_changed.clone()], t0 + Duration::from_secs(5)));

    let mut scope_changed = agent_changed.clone();
    scope_changed.scope = AgentSkillScope::Project;
    assert!(index.replace_global_at(vec![scope_changed], t0 + Duration::from_secs(6)));

    let proj_base = skill(
        "local",
        AgentType::Codex,
        AgentSkillScope::Project,
        Some(7),
        "/repo/local/SKILL.md",
    );
    assert!(index.replace_project_at(7, vec![proj_base.clone()], t0));
    let mut proj_path_changed = proj_base.clone();
    proj_path_changed.path = "/repo/local/ALT.md".to_string();
    assert!(index.replace_project_at(
        7,
        vec![proj_path_changed.clone()],
        t0 + Duration::from_secs(1)
    ));

    let mut proj_agent_changed = proj_path_changed.clone();
    proj_agent_changed.agent_type = AgentType::Antigravity;
    assert!(index.replace_project_at(
        7,
        vec![proj_agent_changed.clone()],
        t0 + Duration::from_secs(2)
    ));

    let mut proj_scope_changed = proj_agent_changed.clone();
    proj_scope_changed.scope = AgentSkillScope::Global;
    assert!(index.replace_project_at(7, vec![proj_scope_changed], t0 + Duration::from_secs(3)));

    assert!(index.replace_worktree_at(7, "/wt", vec![proj_base.clone()], t0));
    let mut wt_path_changed = proj_base.clone();
    wt_path_changed.path = "/wt/local/ALT.md".to_string();
    assert!(index.replace_worktree_at(
        7,
        "/wt",
        vec![wt_path_changed.clone()],
        t0 + Duration::from_secs(1)
    ));

    let mut wt_agent_changed = wt_path_changed.clone();
    wt_agent_changed.agent_type = AgentType::OpenCode;
    assert!(index.replace_worktree_at(
        7,
        "/wt",
        vec![wt_agent_changed.clone()],
        t0 + Duration::from_secs(2)
    ));

    let mut wt_scope_changed = wt_agent_changed;
    wt_scope_changed.scope = AgentSkillScope::Global;
    assert!(index.replace_worktree_at(
        7,
        "/wt",
        vec![wt_scope_changed],
        t0 + Duration::from_secs(3)
    ));
}

#[test]
fn finish_refresh_releases_trailing_slash_worktree_alias_lock() {
    let index = AgentSkillIndex::default();
    let guard = index
        .try_begin_refresh(SkillRefreshKey::Worktree(7, "/wt".to_string()))
        .expect("initial acquire succeeds");
    // Prevent Drop from releasing the lock so only finish_refresh can clear it.
    std::mem::forget(guard);

    assert!(
        index
            .try_begin_refresh(SkillRefreshKey::Worktree(7, "/wt/".to_string()))
            .is_none(),
        "trailing slash alias must observe in-flight lock"
    );

    index.finish_refresh(&SkillRefreshKey::Worktree(7, "/wt/".to_string()));

    let reacquired = index.try_begin_refresh(SkillRefreshKey::Worktree(7, "/wt".to_string()));
    assert!(
        reacquired.is_some(),
        "finish_refresh must normalize key and release trailing slash alias lock"
    );
    let _ = DEFAULT_SKILL_CACHE_TTL;
}

#[test]
fn list_for_workspace_handles_project_only_ttl_and_ignores_workspace_without_project_id() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    index.replace_global_at(
        vec![skill(
            "global-skill",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/global/global-skill/SKILL.md",
        )],
        t0,
    );
    index.replace_worktree_at(
        7,
        "/wt",
        vec![skill(
            "wt-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/wt/wt-skill/SKILL.md",
        )],
        t0,
    );

    let (cold_resp, cold_plan) = index.list_for_workspace(
        None,
        Some(7),
        None,
        t0 + Duration::from_secs(1),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(cold_resp.project_status, AgentSkillRefreshStatus::Idle);
    assert_eq!(cold_resp.skills.len(), 1);
    assert_eq!(cold_resp.skills[0].name, "global-skill");
    assert_eq!(cold_plan.refresh_project, Some(7));
    assert_eq!(cold_plan.refresh_worktree, None);

    index.replace_project_at(
        7,
        vec![skill(
            "main-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo/main-skill/SKILL.md",
        )],
        t0,
    );

    let (fresh_resp, fresh_plan) = index.list_for_workspace(
        None,
        Some(7),
        None,
        t0 + Duration::from_secs(59),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(!fresh_plan.refresh_global);
    assert_eq!(fresh_plan.refresh_project, None);
    assert_eq!(fresh_plan.refresh_worktree, None);
    assert_eq!(fresh_resp.project_status, AgentSkillRefreshStatus::Ready);
    assert!(fresh_resp.skills.iter().any(|s| s.name == "main-skill"));
    assert!(!fresh_resp.skills.iter().any(|s| s.name == "wt-skill"));

    let (_, stale_plan) = index.list_for_workspace(
        None,
        Some(7),
        None,
        t0 + Duration::from_secs(60),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(stale_plan.refresh_global);
    assert_eq!(stale_plan.refresh_project, Some(7));
    assert_eq!(stale_plan.refresh_worktree, None);

    index.mark_global_failed("global err");
    index.mark_project_failed(7, "proj err");
    index.mark_worktree_failed(7, "/wt", "wt err");
    let (none_resp, none_plan) = index.list_for_workspace(
        None,
        None,
        Some("/wt"),
        t0 + Duration::from_secs(10),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(none_plan.refresh_project, None);
    assert_eq!(none_plan.refresh_worktree, None);
    assert_eq!(none_resp.project_status, AgentSkillRefreshStatus::Idle);
    assert_eq!(none_resp.last_error.as_deref(), Some("global err"));
    assert_eq!(none_resp.skills.len(), 1);
    assert_eq!(none_resp.skills[0].name, "global-skill");
}
