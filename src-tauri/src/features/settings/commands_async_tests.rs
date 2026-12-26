use std::sync::{Arc, RwLock};

use super::super::agent_skill_commands::{
    reconcile_global_saved_skills_blocking, reconcile_project_saved_skills_blocking,
    refresh_agent_skills_blocking,
};
use super::super::service::SettingsService;
use super::run_settings_blocking_in_data_dir;
use crate::agent_skill::index::AgentSkillIndex;
use crate::local_data_service::LocalDataService;
use crate::types::agent_profile::{AgentScope, ListAgentProfilesInput};
use crate::types::agent_skill::{AgentSkillRefreshStatus, AgentSkillScope};
use crate::types::errors::CommandErrorCode;
use crate::types::user_profile::UpdateUserProfileInput;

fn poisoned_local_data() -> Arc<RwLock<LocalDataService>> {
    let shared = Arc::new(RwLock::new(LocalDataService::new()));
    let cloned = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = cloned.write().expect("lock to poison");
        panic!("intentional poison");
    })
    .join();
    shared
}

#[test]
fn run_settings_blocking_initializes_shared_local_data_and_reuses_cache() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));

    let profiles = tauri::async_runtime::block_on(run_settings_blocking_in_data_dir(
        Arc::clone(&local_data),
        temp_dir.path().to_path_buf(),
        CommandErrorCode::SettingsPersistenceFailed,
        None,
        "Settings persistence failed.",
        move |data_dir| {
            SettingsService::list_agent_profiles_in_data_dir(
                data_dir,
                ListAgentProfilesInput {
                    scope: AgentScope::Global,
                    project_id: None,
                },
            )
        },
    ))
    .expect("list_agent_profiles should succeed");
    assert!(profiles.profiles.is_empty());
    assert!(local_data
        .read()
        .expect("lock")
        .is_initialized(temp_dir.path()));

    let updated = tauri::async_runtime::block_on(run_settings_blocking_in_data_dir(
        Arc::clone(&local_data),
        temp_dir.path().to_path_buf(),
        CommandErrorCode::SettingsPersistenceFailed,
        None,
        "Settings persistence failed.",
        move |data_dir| {
            super::super::user_profile::UserProfileService::update_profile_in_data_dir(
                data_dir,
                UpdateUserProfileInput {
                    name: Some("Alice".to_string()),
                    avatar_source_path: None,
                },
            )
        },
    ))
    .expect("update_user_profile should succeed");
    assert_eq!(updated.name, "Alice");
}

#[test]
fn run_settings_blocking_maps_poisoned_lock_and_join_panic() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let poisoned = poisoned_local_data();

    let lock_err = tauri::async_runtime::block_on(run_settings_blocking_in_data_dir(
        poisoned,
        temp_dir.path().to_path_buf(),
        CommandErrorCode::SettingsPersistenceFailed,
        None,
        "Settings persistence failed.",
        |_| Ok(()),
    ))
    .expect_err("poisoned lock should fail");
    assert_eq!(lock_err.code, CommandErrorCode::SettingsPersistenceFailed);
    assert_eq!(lock_err.message, "Settings persistence failed.");

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let join_err = tauri::async_runtime::block_on(run_settings_blocking_in_data_dir(
        local_data,
        temp_dir.path().to_path_buf(),
        CommandErrorCode::AgentCommandUnavailable,
        Some("agentCommandProbeFailed"),
        "Agent command probe failed.",
        |_| -> Result<(), _> { panic!("boom inside settings blocking") },
    ))
    .expect_err("blocking panic should map to JoinError");
    assert_eq!(join_err.code, CommandErrorCode::AgentCommandUnavailable);
    assert_eq!(join_err.reason.as_deref(), Some("agentCommandProbeFailed"));
    assert_eq!(join_err.message, "Agent command probe failed.");
}

#[test]
fn agent_skill_blocking_initializes_local_data_and_rejects_missing_project() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let home_dir = tempfile::tempdir().expect("home dir");
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let index = AgentSkillIndex::default();

    let missing_refresh = refresh_agent_skills_blocking(
        &local_data,
        &index,
        temp_dir.path(),
        Some(999_999),
        None,
        Some(home_dir.path()),
    )
    .expect_err("missing project_id must fail");
    assert_eq!(missing_refresh.code, CommandErrorCode::ProjectNotFound);
    assert!(local_data
        .read()
        .expect("lock")
        .is_initialized(temp_dir.path()));

    let missing_reconcile =
        reconcile_project_saved_skills_blocking(&local_data, &index, temp_dir.path(), 999_999)
            .expect_err("missing project_id on reconcile must fail");
    assert_eq!(missing_reconcile.code, CommandErrorCode::ProjectNotFound);

    index.replace_global(vec![]);
    let global_changed =
        reconcile_global_saved_skills_blocking(&local_data, &index, temp_dir.path())
            .expect("global reconcile should succeed");
    assert_eq!(global_changed, 0);

    let repo_dir = tempfile::tempdir().expect("repo dir");
    let db = crate::db::connection::DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("open db");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (7, 'proj', ?1, 1, 1)",
            [repo_dir.path().to_string_lossy().as_ref()],
        )
        .expect("insert project");
    drop(db);

    let (changed, events) = refresh_agent_skills_blocking(
        &local_data,
        &index,
        temp_dir.path(),
        Some(7),
        Some(repo_dir.path().to_string_lossy().as_ref()),
        Some(home_dir.path()),
    )
    .expect("refresh with existing project should succeed");
    assert_eq!(changed, 0);
    assert_eq!(events.len(), 3);

    let project_changed =
        reconcile_project_saved_skills_blocking(&local_data, &index, temp_dir.path(), 7)
            .expect("reconcile with existing project should succeed");
    assert_eq!(project_changed, 0);

    let poisoned = poisoned_local_data();
    let refresh_poison = refresh_agent_skills_blocking(
        &poisoned,
        &index,
        temp_dir.path(),
        None,
        None,
        Some(home_dir.path()),
    )
    .expect_err("poisoned lock on refresh must fail");
    assert_eq!(
        refresh_poison.code,
        CommandErrorCode::ProjectPersistenceFailed
    );
    assert_eq!(refresh_poison.reason.as_deref(), Some("loadFailed"));

    let reconcile_poison =
        reconcile_project_saved_skills_blocking(&poisoned, &index, temp_dir.path(), 1)
            .expect_err("poisoned lock on reconcile must fail");
    assert_eq!(
        reconcile_poison.code,
        CommandErrorCode::ProjectPersistenceFailed
    );
    assert_eq!(reconcile_poison.reason.as_deref(), Some("loadFailed"));
}

#[test]
fn reconcile_global_saved_skills_blocking_initializes_local_data_and_rejects_poisoned_lock() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let index = AgentSkillIndex::default();
    index.replace_global(vec![]);

    let changed = reconcile_global_saved_skills_blocking(&local_data, &index, temp_dir.path())
        .expect("global reconcile should initialize local data and succeed");
    assert_eq!(changed, 0);
    assert!(local_data
        .read()
        .expect("lock")
        .is_initialized(temp_dir.path()));

    let poisoned = poisoned_local_data();
    let err = reconcile_global_saved_skills_blocking(&poisoned, &index, temp_dir.path())
        .expect_err("poisoned lock on global reconcile must fail");
    assert_eq!(err.code, CommandErrorCode::ProjectPersistenceFailed);
    assert_eq!(err.reason.as_deref(), Some("loadFailed"));
}

#[test]
fn refresh_agent_skills_blocking_without_project_ignores_workspace_path() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let home_dir = tempfile::tempdir().expect("home dir");
    let unused_ws = tempfile::tempdir().expect("unused workspace dir");

    let global_skill_dir = home_dir.path().join(".agents/skills/global-skill");
    std::fs::create_dir_all(&global_skill_dir).expect("create global skill dir");
    std::fs::write(global_skill_dir.join("SKILL.md"), "global skill").expect("write global skill");

    let unused_ws_skill_dir = unused_ws.path().join(".agents/skills/unused-ws-skill");
    std::fs::create_dir_all(&unused_ws_skill_dir).expect("create unused ws skill dir");
    std::fs::write(unused_ws_skill_dir.join("SKILL.md"), "unused ws skill")
        .expect("write unused ws skill");

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    local_data
        .write()
        .expect("lock")
        .initialize(temp_dir.path())
        .expect("initialize local data");
    let index = AgentSkillIndex::default();

    let unused_ws_str = unused_ws.path().to_string_lossy().into_owned();
    let (changed, events) = refresh_agent_skills_blocking(
        &local_data,
        &index,
        temp_dir.path(),
        None,
        Some(unused_ws_str.as_str()),
        Some(home_dir.path()),
    )
    .expect("refresh without project should succeed");

    assert_eq!(changed, 0);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].scope, AgentSkillScope::Global);
    assert!(events[0].project_id.is_none());
    assert!(events[0].workspace_path.is_none());

    assert_eq!(index.global_status(), AgentSkillRefreshStatus::Ready);
    let global_skills = index.snapshot_global();
    assert!(global_skills
        .iter()
        .any(|skill| skill.name == "global-skill"));
    assert!(!global_skills
        .iter()
        .any(|skill| skill.name == "unused-ws-skill"));
    assert_eq!(
        index.worktree_status(0, &unused_ws_str),
        AgentSkillRefreshStatus::Idle
    );
    assert!(index.snapshot_worktree(0, &unused_ws_str).is_empty());
}
