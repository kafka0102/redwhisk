use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use crate::agent_skill::index::{AgentSkillIndex, SkillRefreshKey, DEFAULT_SKILL_CACHE_TTL};
use crate::agent_skill::service::AgentSkillService;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillScope, AgentSkillsUpdatedEvent, ListAgentSkillsInput};
use crate::types::saved_agent_skill::SavedAgentSkillPath;

use super::super::agent_skill_swr::{
    swr_refresh_global_blocking, swr_refresh_project_blocking, swr_refresh_worktree_blocking,
};
use super::{
    list_agent_skills_from_index, list_agent_skills_with_plan,
    refresh_and_reconcile_with_events_blocking,
};

#[test]
fn swr_refresh_emits_events_only_when_skill_signature_changes() {
    let home_dir = tempfile::tempdir().expect("home");
    let project_dir = tempfile::tempdir().expect("project");
    let worktree_dir = tempfile::tempdir().expect("worktree");
    write_skill(
        &home_dir.path().join(".agents/skills/g-skill"),
        "---\ndescription: Global v1\n---\n",
    );
    write_skill(
        &project_dir.path().join(".claude/skills/p-skill"),
        "---\ndescription: Project v1\n---\n",
    );
    write_skill(
        &worktree_dir.path().join(".gemini/skills/w-skill"),
        "---\ndescription: Worktree v1\n---\n",
    );

    let index = AgentSkillIndex::default();

    let g_first = swr_refresh_global_blocking(&index, None, Some(home_dir.path()));
    assert_eq!(
        g_first,
        Some(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Global,
            project_id: None,
            workspace_path: None,
        })
    );
    assert_eq!(
        swr_refresh_global_blocking(&index, None, Some(home_dir.path())),
        None
    );

    let p_first = swr_refresh_project_blocking(&index, 7, project_dir.path());
    assert_eq!(
        p_first,
        Some(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Project,
            project_id: Some(7),
            workspace_path: None,
        })
    );
    assert_eq!(
        swr_refresh_project_blocking(&index, 7, project_dir.path()),
        None
    );

    let wt_str = worktree_dir.path().to_string_lossy().to_string();
    let w_first = swr_refresh_worktree_blocking(&index, 7, worktree_dir.path(), &wt_str);
    assert_eq!(
        w_first,
        Some(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Project,
            project_id: Some(7),
            workspace_path: Some(wt_str.clone()),
        })
    );
    assert_eq!(
        swr_refresh_worktree_blocking(&index, 7, worktree_dir.path(), &wt_str),
        None
    );

    write_skill(
        &worktree_dir.path().join(".gemini/skills/w-skill"),
        "---\ndescription: Worktree v2\n---\n",
    );
    assert_eq!(
        swr_refresh_worktree_blocking(&index, 7, worktree_dir.path(), &wt_str),
        Some(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Project,
            project_id: Some(7),
            workspace_path: Some(wt_str),
        })
    );
}

#[test]
fn refresh_with_workspace_path_updates_worktree_bucket_without_overwriting_saved_skills() {
    let home_dir = tempfile::tempdir().expect("home");
    let project_dir = tempfile::tempdir().expect("project");
    let worktree_dir = tempfile::tempdir().expect("worktree");
    let data_dir = tempfile::tempdir().expect("data");

    write_skill(
        &project_dir.path().join(".claude/skills/shared"),
        "---\ndescription: Main project version\n---\n",
    );
    write_skill(
        &worktree_dir.path().join(".claude/skills/shared"),
        "---\ndescription: Worktree version\n---\n",
    );
    write_skill(
        &worktree_dir.path().join(".gemini/skills/wt-only"),
        "---\ndescription: Worktree only\n---\n",
    );

    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    let repository = SavedAgentSkillRepository::new(&database.connection);
    repository
        .save_skill(
            None,
            "shared",
            &AgentSkillScope::Project,
            Some(42),
            &[SavedAgentSkillPath {
                agent_type: AgentType::Claude,
                path: "/stale".to_string(),
            }],
        )
        .expect("save project skill");
    drop(repository);
    drop(database);

    let index = AgentSkillIndex::default();
    let wt_str = worktree_dir.path().to_string_lossy().to_string();
    let (changed, events) = refresh_and_reconcile_with_events_blocking(
        &index,
        data_dir.path(),
        Some((42, project_dir.path())),
        Some(&wt_str),
        Some(home_dir.path()),
    )
    .expect("refresh and reconcile");

    assert_eq!(changed, 1);
    assert_eq!(
        events,
        vec![
            AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Global,
                project_id: None,
                workspace_path: None,
            },
            AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Project,
                project_id: Some(42),
                workspace_path: None,
            },
            AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Project,
                project_id: Some(42),
                workspace_path: Some(wt_str.clone()),
            },
        ]
    );

    let main_expected = project_dir
        .path()
        .join(".claude/skills/shared/SKILL.md")
        .canonicalize()
        .expect("canonical main")
        .to_string_lossy()
        .to_string();
    let wt_expected = worktree_dir
        .path()
        .join(".claude/skills/shared/SKILL.md")
        .canonicalize()
        .expect("canonical wt")
        .to_string_lossy()
        .to_string();

    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    let repository = SavedAgentSkillRepository::new(&database.connection);
    let saved = repository
        .list_skills(Some(&AgentSkillScope::Project), Some(42))
        .expect("list saved");
    assert_eq!(saved[0].skill_paths[0].path, main_expected);

    let wt_response = list_agent_skills_from_index(
        &index,
        ListAgentSkillsInput {
            agent_type: Some(AgentType::Claude),
            project_id: Some(42),
            workspace_path: Some(wt_str.clone()),
        },
    );
    assert_eq!(wt_response.skills.len(), 1);
    assert_eq!(wt_response.skills[0].path, wt_expected);

    let wt_agy = list_agent_skills_from_index(
        &index,
        ListAgentSkillsInput {
            agent_type: Some(AgentType::Antigravity),
            project_id: Some(42),
            workspace_path: Some(wt_str),
        },
    );
    assert!(wt_agy.skills.iter().any(|s| s.name == "wt-only"));
}

#[test]
fn refresh_without_project_id_ignores_workspace_path_and_skips_worktree_event() {
    let home_dir = tempfile::tempdir().expect("home");
    let data_dir = tempfile::tempdir().expect("data");
    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    drop(database);

    let index = AgentSkillIndex::default();
    let (_changed, events) = refresh_and_reconcile_with_events_blocking(
        &index,
        data_dir.path(),
        None,
        Some("/some/worktree"),
        Some(home_dir.path()),
    )
    .expect("global only refresh");

    assert_eq!(
        events,
        vec![AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Global,
            project_id: None,
            workspace_path: None,
        }]
    );
}

#[test]
fn list_agent_skills_with_plan_coordinates_ttl_and_singleflight_key() {
    let project_dir = tempfile::tempdir().expect("project");
    let worktree_dir = tempfile::tempdir().expect("worktree");
    write_skill(
        &project_dir.path().join(".claude/skills/main-only"),
        "---\ndescription: Main\n---\n",
    );

    let index = AgentSkillIndex::default();
    let t0 = Instant::now();
    index.replace_global_at(vec![], t0);
    AgentSkillService::refresh_project(&index, 7, project_dir.path());

    let wt_str = worktree_dir.path().to_string_lossy().to_string();
    let (resp, plan) = list_agent_skills_with_plan(
        &index,
        ListAgentSkillsInput {
            agent_type: Some(AgentType::Claude),
            project_id: Some(7),
            workspace_path: Some(wt_str.clone()),
        },
        t0 + Duration::from_secs(5),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert_eq!(resp.skills.len(), 1);
    assert_eq!(resp.skills[0].name, "main-only");
    assert_eq!(plan.refresh_worktree, Some((7, wt_str.clone())));

    let guard = index
        .try_begin_refresh(SkillRefreshKey::worktree(7, &wt_str))
        .expect("acquire singleflight");
    assert!(index
        .try_begin_refresh(SkillRefreshKey::worktree(7, &wt_str))
        .is_none());
    drop(guard);
    assert!(index
        .try_begin_refresh(SkillRefreshKey::worktree(7, &wt_str))
        .is_some());
}

#[test]
fn swr_refresh_global_blocking_reconciles_saved_skills_when_data_dir_is_present() {
    let home_dir = tempfile::tempdir().expect("home");
    let data_dir = tempfile::tempdir().expect("data");
    let skill_dir = home_dir.path().join(".codex/skills/g-swr-reconcile");
    write_skill(&skill_dir, "---\ndescription: Global reconcile v1\n---\n");

    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    let repository = SavedAgentSkillRepository::new(&database.connection);
    repository
        .save_skill(
            None,
            "g-swr-reconcile",
            &AgentSkillScope::Global,
            None,
            &[SavedAgentSkillPath {
                agent_type: AgentType::Codex,
                path: "/stale-global-path".to_string(),
            }],
        )
        .expect("save global");
    repository
        .save_skill(
            None,
            "g-swr-reconcile",
            &AgentSkillScope::Project,
            Some(9),
            &[SavedAgentSkillPath {
                agent_type: AgentType::Codex,
                path: "/keep-project-path".to_string(),
            }],
        )
        .expect("save project");
    drop(repository);
    drop(database);

    let index = AgentSkillIndex::default();
    let first_event =
        swr_refresh_global_blocking(&index, Some(data_dir.path()), Some(home_dir.path()));
    assert_eq!(
        first_event,
        Some(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Global,
            project_id: None,
            workspace_path: None,
        })
    );

    let expected_path = skill_dir
        .join("SKILL.md")
        .canonicalize()
        .expect("canonical")
        .to_string_lossy()
        .to_string();
    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    let repository = SavedAgentSkillRepository::new(&database.connection);
    let global_saved = repository
        .list_skills(Some(&AgentSkillScope::Global), None)
        .expect("list global saved");
    assert_eq!(
        global_saved[0].skill_paths,
        vec![SavedAgentSkillPath {
            agent_type: AgentType::Codex,
            path: expected_path,
        }]
    );
    let project_saved = repository
        .list_skills(Some(&AgentSkillScope::Project), Some(9))
        .expect("list project saved");
    assert_eq!(project_saved[0].skill_paths[0].path, "/keep-project-path");
    drop(repository);
    drop(database);

    assert_eq!(
        swr_refresh_global_blocking(&index, Some(data_dir.path()), Some(home_dir.path())),
        None
    );

    fs::remove_dir_all(&skill_dir).expect("remove global skill");
    let removal_event =
        swr_refresh_global_blocking(&index, Some(data_dir.path()), Some(home_dir.path()));
    assert!(removal_event.is_some());
    let database = DatabaseConfig::new(data_dir.path()).open().expect("db");
    let repository = SavedAgentSkillRepository::new(&database.connection);
    let after_removal = repository
        .list_skills(Some(&AgentSkillScope::Global), None)
        .expect("list after removal");
    assert!(after_removal[0].skill_paths.is_empty());
}

fn write_skill(skill_dir: &Path, contents: &str) {
    fs::create_dir_all(skill_dir).expect("skill dir");
    fs::write(skill_dir.join("SKILL.md"), contents).expect("skill file");
}
