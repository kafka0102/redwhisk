use std::time::{Duration, Instant};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRefreshStatus, AgentSkillScope};

use super::{
    normalize_workspace_key, test_skill as skill, AgentSkillIndex, SkillRefreshKey,
    DEFAULT_SKILL_CACHE_TTL,
};

#[test]
fn list_for_workspace_isolates_worktrees_and_falls_back_to_project_when_uncached() {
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

    let (fallback_resp, fallback_plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0,
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(fallback_resp.skills.iter().any(|s| s.name == "main-skill"));
    assert!(fallback_resp
        .skills
        .iter()
        .any(|s| s.name == "global-skill"));
    assert!(!fallback_plan.refresh_global);
    assert_eq!(fallback_plan.refresh_project, None);
    assert_eq!(
        fallback_plan.refresh_worktree,
        Some((7, "/repo-wt-a".to_string()))
    );

    index.replace_worktree_at(
        7,
        "/repo-wt-a",
        vec![skill(
            "wt-a-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo-wt-a/wt-a-skill/SKILL.md",
        )],
        t0,
    );
    index.replace_worktree_at(
        7,
        "/repo-wt-b",
        vec![skill(
            "wt-b-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo-wt-b/wt-b-skill/SKILL.md",
        )],
        t0,
    );

    let (wt_a_resp, wt_a_plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0 + Duration::from_secs(10),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(wt_a_resp.skills.iter().any(|s| s.name == "wt-a-skill"));
    assert!(!wt_a_resp.skills.iter().any(|s| s.name == "wt-b-skill"));
    assert!(!wt_a_resp.skills.iter().any(|s| s.name == "main-skill"));
    assert_eq!(wt_a_plan.refresh_worktree, None);

    let (wt_b_resp, _) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-b"),
        t0 + Duration::from_secs(10),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(wt_b_resp.skills.iter().any(|s| s.name == "wt-b-skill"));
    assert!(!wt_b_resp.skills.iter().any(|s| s.name == "wt-a-skill"));
}

#[test]
fn list_for_workspace_treats_blank_workspace_path_as_project_scope() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    index.replace_global_at(vec![], t0);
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

    let (response, plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("   "),
        t0,
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(response.skills.len(), 1);
    assert_eq!(response.skills[0].name, "main-skill");
    assert_eq!(plan.refresh_project, None);
    assert_eq!(plan.refresh_worktree, None);
}

#[test]
fn workspace_key_normalization_deduplicates_trailing_slash_and_canonical_paths() {
    let temp = tempfile::tempdir().expect("temp");
    let raw = temp.path().to_string_lossy().to_string();
    let with_slash = format!("{raw}/");
    let canonical = temp
        .path()
        .canonicalize()
        .expect("canonical")
        .to_string_lossy()
        .to_string();

    assert_eq!(normalize_workspace_key(&raw), canonical);
    assert_eq!(normalize_workspace_key(&with_slash), canonical);

    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    index.replace_global_at(vec![], t0);
    index.replace_worktree_at(
        7,
        &with_slash,
        vec![skill(
            "wt-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/wt/wt-skill/SKILL.md",
        )],
        t0,
    );

    let (response, plan) = index.list_for_workspace(
        None,
        Some(7),
        Some(&canonical),
        t0 + Duration::from_secs(1),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(response.skills.len(), 1);
    assert_eq!(response.skills[0].name, "wt-skill");
    assert_eq!(plan.refresh_worktree, None);
}

#[test]
fn ttl_checks_59s_fresh_vs_60s_stale_for_global_project_and_worktree() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();

    assert!(index.is_global_stale(t0, DEFAULT_SKILL_CACHE_TTL));
    assert!(index.is_project_stale(7, t0, DEFAULT_SKILL_CACHE_TTL));
    assert!(index.is_worktree_stale(7, "/wt", t0, DEFAULT_SKILL_CACHE_TTL));

    index.replace_global_at(vec![], t0);
    index.replace_project_at(7, vec![], t0);
    index.replace_worktree_at(7, "/wt", vec![], t0);

    let at_59s = t0 + Duration::from_secs(59);
    assert!(!index.is_global_stale(at_59s, DEFAULT_SKILL_CACHE_TTL));
    assert!(!index.is_project_stale(7, at_59s, DEFAULT_SKILL_CACHE_TTL));
    assert!(!index.is_worktree_stale(7, "/wt", at_59s, DEFAULT_SKILL_CACHE_TTL));

    let (_, plan_59s) =
        index.list_for_workspace(None, Some(7), Some("/wt"), at_59s, DEFAULT_SKILL_CACHE_TTL);
    assert!(!plan_59s.refresh_global);
    assert_eq!(plan_59s.refresh_project, None);
    assert_eq!(plan_59s.refresh_worktree, None);

    let at_60s = t0 + Duration::from_secs(60);
    assert!(index.is_global_stale(at_60s, DEFAULT_SKILL_CACHE_TTL));
    assert!(index.is_project_stale(7, at_60s, DEFAULT_SKILL_CACHE_TTL));
    assert!(index.is_worktree_stale(7, "/wt", at_60s, DEFAULT_SKILL_CACHE_TTL));

    let (_, plan_60s) =
        index.list_for_workspace(None, Some(7), Some("/wt"), at_60s, DEFAULT_SKILL_CACHE_TTL);
    assert!(plan_60s.refresh_global);
    assert_eq!(plan_60s.refresh_worktree, Some((7, "/wt".to_string())));
}

#[test]
fn singleflight_prevents_concurrent_duplicate_refresh_and_releases_on_drop_and_panic() {
    let index = AgentSkillIndex::default();
    let key = SkillRefreshKey::worktree(7, "/wt/");

    let guard = index
        .try_begin_refresh(key.clone())
        .expect("first acquire succeeds");
    assert!(
        index
            .try_begin_refresh(SkillRefreshKey::Worktree(7, "/wt".to_string()))
            .is_none(),
        "second acquire while active must fail"
    );
    assert!(
        index
            .try_begin_refresh(SkillRefreshKey::Project(7))
            .is_some(),
        "different key can acquire concurrently"
    );

    drop(guard);
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _panic_guard = index
            .try_begin_refresh(key.clone())
            .expect("re-acquire after drop");
        panic!("simulated worker panic");
    }));

    assert!(
        index.try_begin_refresh(key).is_some(),
        "guard must release on unwind after panic"
    );
}

#[test]
fn replace_returns_false_when_signature_unchanged_and_true_when_metadata_changes() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    let mut s1 = skill(
        "tdd",
        AgentType::Codex,
        AgentSkillScope::Global,
        None,
        "/global/tdd/SKILL.md",
    );
    s1.description = Some("Original".to_string());
    let s2 = skill(
        "review",
        AgentType::Claude,
        AgentSkillScope::Global,
        None,
        "/global/review/SKILL.md",
    );

    assert!(index.replace_global_at(vec![s1.clone(), s2.clone()], t0));
    assert!(
        !index.replace_global_at(vec![s2.clone(), s1.clone()], t0 + Duration::from_secs(5)),
        "order-independent unchanged signature must return false"
    );

    let mut s1_desc_changed = s1.clone();
    s1_desc_changed.description = Some("Updated".to_string());
    assert!(index.replace_global_at(vec![s1_desc_changed, s2], t0 + Duration::from_secs(10)));

    let mut proj = skill(
        "local",
        AgentType::Claude,
        AgentSkillScope::Project,
        Some(7),
        "/repo/local/SKILL.md",
    );
    assert!(index.replace_project_at(7, vec![proj.clone()], t0));
    assert!(!index.replace_project_at(7, vec![proj.clone()], t0 + Duration::from_secs(1)));

    proj.user_invocable = false;
    assert!(index.replace_project_at(7, vec![proj.clone()], t0 + Duration::from_secs(2)));

    assert!(index.replace_worktree_at(7, "/wt", vec![proj.clone()], t0));
    assert!(!index.replace_worktree_at(7, "/wt", vec![proj.clone()], t0 + Duration::from_secs(1)));
    proj.disable_model_invocation = true;
    assert!(index.replace_worktree_at(7, "/wt", vec![proj], t0 + Duration::from_secs(2)));
}

#[test]
fn cold_worktree_falls_back_to_project_while_prioritizing_worktree_status_and_error() {
    let t0 = Instant::now();
    let index = AgentSkillIndex::default();
    index.replace_global_with_error_at(
        vec![skill(
            "global-skill",
            AgentType::Codex,
            AgentSkillScope::Global,
            None,
            "/global/global-skill/SKILL.md",
        )],
        "global err",
        t0,
    );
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

    index.set_worktree_loading(7, "/repo-wt-a");
    assert_eq!(
        index.worktree_status(7, "/repo-wt-a"),
        AgentSkillRefreshStatus::Loading
    );
    assert!(index.snapshot_worktree(7, "/repo-wt-a").is_empty());

    let (loading_ready_proj_resp, loading_ready_proj_plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0 + Duration::from_secs(1),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(loading_ready_proj_resp.skills.len(), 2);
    assert!(loading_ready_proj_resp
        .skills
        .iter()
        .any(|s| s.name == "main-skill"));
    assert!(loading_ready_proj_resp
        .skills
        .iter()
        .any(|s| s.name == "global-skill"));
    assert_eq!(
        loading_ready_proj_resp.project_status,
        AgentSkillRefreshStatus::Loading
    );
    assert_eq!(
        loading_ready_proj_resp.last_error.as_deref(),
        Some("global err")
    );
    assert_eq!(
        loading_ready_proj_plan.refresh_worktree,
        Some((7, "/repo-wt-a".to_string()))
    );

    index.mark_project_failed(7, "project err");
    let (loading_failed_proj_resp, _) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0 + Duration::from_secs(1),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(
        loading_failed_proj_resp.project_status,
        AgentSkillRefreshStatus::Loading
    );
    assert_eq!(
        loading_failed_proj_resp.last_error.as_deref(),
        Some("project err")
    );

    index.mark_worktree_failed(7, "/repo-wt-a", "worktree err");
    assert_eq!(
        index.worktree_status(7, "/repo-wt-a"),
        AgentSkillRefreshStatus::Failed
    );
    assert!(index.snapshot_worktree(7, "/repo-wt-a").is_empty());

    let (failed_wt_resp, failed_wt_plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0 + Duration::from_secs(2),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(failed_wt_resp.skills.len(), 2);
    assert!(failed_wt_resp.skills.iter().any(|s| s.name == "main-skill"));
    assert!(failed_wt_resp
        .skills
        .iter()
        .any(|s| s.name == "global-skill"));
    assert_eq!(
        failed_wt_resp.project_status,
        AgentSkillRefreshStatus::Failed
    );
    assert_eq!(failed_wt_resp.last_error.as_deref(), Some("worktree err"));
    assert_eq!(
        failed_wt_plan.refresh_worktree,
        Some((7, "/repo-wt-a".to_string()))
    );

    index.replace_worktree_at(
        7,
        "/repo-wt-a/",
        vec![skill(
            "wt-skill",
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(7),
            "/repo-wt-a/wt-skill/SKILL.md",
        )],
        t0 + Duration::from_secs(3),
    );
    let snapshot = index.snapshot_worktree(7, "/repo-wt-a");
    assert_eq!(snapshot.len(), 1);
    assert_eq!(snapshot[0].name, "wt-skill");

    let (warm_wt_resp, warm_wt_plan) = index.list_for_workspace(
        Some(AgentType::Codex),
        Some(7),
        Some("/repo-wt-a"),
        t0 + Duration::from_secs(4),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(warm_wt_resp.skills.iter().any(|s| s.name == "wt-skill"));
    assert!(!warm_wt_resp.skills.iter().any(|s| s.name == "main-skill"));
    assert_eq!(warm_wt_resp.project_status, AgentSkillRefreshStatus::Ready);
    assert_eq!(warm_wt_resp.last_error.as_deref(), Some("global err"));
    assert_eq!(warm_wt_plan.refresh_worktree, None);
}
