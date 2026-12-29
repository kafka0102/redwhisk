use std::path::Path;
use std::sync::Arc;

use rusqlite::params;
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::opencode_streaming::session::{OpenCodeSessionConfig, OpenCodeSessionHandle};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::cross_project_list::filter_sessions_by_status;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionStatus,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

fn open_migrated_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

fn seed_project_and_profile(
    connection: &rusqlite::Connection,
    project_id: i64,
    project_name: &str,
    repo_path: &str,
    profile_id: i64,
) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, 1, 1)",
            params![project_id, project_name, repo_path],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![profile_id, project_id],
        )
        .expect("insert profile");
}

#[allow(clippy::too_many_arguments)]
fn insert_session(
    connection: &rusqlite::Connection,
    session_id: i64,
    project_id: i64,
    number: i64,
    profile_id: i64,
    status: &str,
    list_inserted_at: i64,
    del: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               ?1, ?2, ?3, NULL, ?4, 'user', ?5,
               ?6, 'none', '/tmp/repo', 'codex', '',
               '/tmp/session.jsonl', 'json', ?7, ?7, ?7, ?8
             )",
            params![
                session_id,
                project_id,
                number,
                format!("Session {session_id}"),
                profile_id,
                status,
                list_inserted_at,
                del,
            ],
        )
        .expect("insert session");
}

#[test]
fn list_agent_sessions_for_scope_none_aggregates_active_projects_excludes_removed_and_sorts() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;

    seed_project_and_profile(conn, 1, "Alpha", "/tmp/alpha", 101);
    seed_project_and_profile(conn, 2, "Beta", "/tmp/beta", 102);
    seed_project_and_profile(conn, 3, "Removed Project", "/tmp/removed", 103);

    // 软移除项目 3，验证跨项目聚合自动排除它。
    ProjectRepository::new(conn)
        .mark_removed(3)
        .expect("mark project 3 removed");

    // 同一 list_inserted_at = 200 时应按 session_id DESC 排序（22 排在 12 前面）。
    insert_session(conn, 11, 1, 1, 101, "closed", 100, 0);
    insert_session(conn, 12, 1, 2, 101, "running", 200, 0);
    insert_session(conn, 21, 2, 1, 102, "running", 300, 0);
    insert_session(conn, 22, 2, 2, 102, "stopped", 200, 0);
    insert_session(conn, 31, 3, 1, 103, "running", 999, 0);
    // 已软删除的运行态句柄应在聚合结果中进入 pruned_runtime_session_ids。
    insert_session(conn, 19, 1, 3, 101, "closed", 50, 1);

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    registry.register(
        1,
        12,
        Arc::new(RecordingStubHandle::new()) as Arc<dyn AgentSessionHandle>,
    );
    registry.register(
        2,
        21,
        Arc::new(RecordingStubHandle::new()) as Arc<dyn AgentSessionHandle>,
    );
    registry.register(
        1,
        19,
        Arc::new(RecordingStubHandle::new()) as Arc<dyn AgentSessionHandle>,
    );

    let result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
    )
    .expect("cross-project list");

    let ids: Vec<i64> = result
        .response
        .sessions
        .iter()
        .map(|item| item.session_id)
        .collect();
    assert_eq!(ids, vec![21, 22, 12, 11]);
    assert!(
        result
            .response
            .sessions
            .iter()
            .all(|item| item.project_id != 3),
        "removed project sessions must be excluded"
    );

    let names: Vec<(&str, i64)> = result
        .response
        .sessions
        .iter()
        .map(|item| (item.project_name.as_str(), item.project_id))
        .collect();
    assert_eq!(
        names,
        vec![("Beta", 2), ("Beta", 2), ("Alpha", 1), ("Alpha", 1)]
    );
    assert!(
        result.pruned_runtime_session_ids.is_empty(),
        "read-only list_agent_sessions must not return runtime cleanup ids"
    );

    let running_only =
        filter_sessions_by_status(result.response, Some(AgentSessionStatus::Running));
    let running_ids: Vec<i64> = running_only
        .sessions
        .iter()
        .map(|item| item.session_id)
        .collect();
    assert_eq!(running_ids, vec![21, 12]);
}

#[test]
fn list_agent_sessions_for_scope_some_returns_single_project_only_with_project_name() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;

    seed_project_and_profile(conn, 1, "Alpha", "/tmp/alpha", 101);
    seed_project_and_profile(conn, 2, "Beta", "/tmp/beta", 102);

    insert_session(conn, 11, 1, 1, 101, "running", 100, 0);
    insert_session(conn, 12, 1, 2, 101, "closed", 200, 0);
    insert_session(conn, 21, 2, 1, 102, "running", 300, 0);

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    registry.register(
        1,
        11,
        Arc::new(RecordingStubHandle::new()) as Arc<dyn AgentSessionHandle>,
    );

    let result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        Some(1),
        &pty,
        &registry,
    )
    .expect("single-project list");

    let ids: Vec<i64> = result
        .response
        .sessions
        .iter()
        .map(|item| item.session_id)
        .collect();
    assert_eq!(ids, vec![12, 11]);
    assert!(result
        .response
        .sessions
        .iter()
        .all(|item| item.project_id == 1 && item.project_name == "Alpha"));

    let running = filter_sessions_by_status(result.response, Some(AgentSessionStatus::Running));
    assert_eq!(running.sessions.len(), 1);
    assert_eq!(running.sessions[0].session_id, 11);
}

#[test]
fn list_agent_sessions_for_scope_rejects_missing_project() {
    let temp = tempdir().expect("tempdir");
    let _database = open_migrated_db(temp.path());
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();

    let error = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        Some(999),
        &pty,
        &registry,
    )
    .expect_err("missing project_id must fail");
    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn list_agent_sessions_for_scope_none_returns_empty_when_no_projects() {
    let temp = tempdir().expect("tempdir");
    let _database = open_migrated_db(temp.path());
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();

    let result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
    )
    .expect("empty cross-project list");
    assert!(result.response.sessions.is_empty());
    assert!(result.pruned_runtime_session_ids.is_empty());
}

#[test]
fn list_agent_sessions_for_scope_none_keeps_hidden_in_all_project_sessions() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;

    seed_project_and_profile(conn, 1, "Visible", "/tmp/visible", 101);
    seed_project_and_profile(conn, 2, "Hidden", "/tmp/hidden", 102);
    ProjectRepository::new(conn)
        .set_hidden_in_all(2, true)
        .expect("hide project 2");

    insert_session(conn, 11, 1, 1, 101, "closed", 100, 0);
    insert_session(conn, 21, 2, 1, 102, "running", 200, 0);

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    registry.register(
        2,
        21,
        Arc::new(RecordingStubHandle::new()) as Arc<dyn AgentSessionHandle>,
    );

    let result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
    )
    .expect("cross-project list keeps hidden project sessions");
    let ids: Vec<i64> = result
        .response
        .sessions
        .iter()
        .map(|item| item.session_id)
        .collect();
    assert_eq!(ids, vec![21, 11]);
}

struct LiveModelsStubHandle(Vec<AgentModel>);

impl AgentSessionHandle for LiveModelsStubHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Err(AgentSessionError::Protocol(
            "list_models must not be called in list_agent_sessions".into(),
        ))
    }
    fn cached_models(&self) -> Option<Vec<AgentModel>> {
        Some(self.0.clone())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        None
    }
}

#[test]
fn list_agent_sessions_projects_null_startup_model_display_name_without_spawning() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Alpha', '/tmp/alpha', 1, 1)",
        [],
    )
    .expect("project");
    for (id, agent_type, cmd) in [
        (201, "antigravity", "/nonexistent/agy"),
        (202, "claude", "/nonexistent/claude"),
        (203, "codex", "/nonexistent/codex"),
        (204, "opencode", "/nonexistent/opencode"),
    ] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, ?2, ?2, ?3, 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![id, agent_type, cmd],
        )
        .expect("profile");
    }

    for (sid, num, profile_id, status, model, display_name) in [
        (1, 1, 201, "running", "custom-live", Some("  DB Snapshot  ")),
        (2, 2, 201, "running", "custom-live", None),
        (3, 3, 201, "stopped", "gemini-pro-orchestrator-neon", None),
        (4, 4, 202, "stopped", "sonnet", None),
        (5, 5, 203, "stopped", "gpt-5.5", None),
        (6, 6, 204, "stopped", "provider/custom", None),
        (7, 7, 204, "running", "provider/custom", None),
    ] {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, display_mode, startup_model, startup_model_display_name,
               list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               ?1, 1, ?2, NULL, 'S', 'user', ?3,
               ?4, 'none', '/tmp/repo', 'cmd', '',
               '/tmp/s.jsonl', 'json', ?5, ?6, ?1, ?1, ?1, 0
             )",
            params![sid, num, profile_id, status, model, display_name],
        )
        .expect("session");
    }

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let live_handle = Arc::new(LiveModelsStubHandle(vec![AgentModel {
        model_id: "custom-live".to_string(),
        wire_model: None,
        display_name: Some("  Live ACP Label  ".to_string()),
        is_default: Some(true),
        default_reasoning_effort: None,
        supported_reasoning_efforts: Vec::new(),
        supports_reasoning_effort: None,
        cost_tier: None,
    }])) as Arc<dyn AgentSessionHandle>;
    registry.register(1, 1, Arc::clone(&live_handle));
    registry.register(1, 2, live_handle);
    #[cfg(unix)]
    let (spawn_marker, opencode_handle) = {
        use std::os::unix::fs::PermissionsExt;
        let marker = temp.path().join("opencode-spawned");
        let script = temp.path().join("fake-opencode.sh");
        std::fs::write(
            &script,
            format!("#!/usr/bin/env bash\ntouch \"{}\"\n", marker.display()),
        )
        .expect("script");
        let mut perms = std::fs::metadata(&script).expect("meta").permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script, perms).expect("chmod");
        let handle = Arc::new(
            OpenCodeSessionHandle::start(OpenCodeSessionConfig {
                project_id: 1,
                session_id: 7,
                binary: script.to_string_lossy().into_owned(),
                cwd: temp.path().to_string_lossy().into_owned(),
                model: Some("provider/custom".into()),
                dangerous: false,
                mode_id: None,
                broadcaster: AgentEventBroadcaster::new(),
                resume_session_id: None,
                spawn_overrides: Default::default(),
            })
            .expect("opencode handle"),
        );
        registry.register(1, 7, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);
        (marker, handle)
    };

    let result = AgentSessionService::list_agent_sessions_for_scope_in_data_dir(
        temp.path(),
        Some(1),
        &pty,
        &registry,
    )
    .expect("list sessions");

    let by_id = |id: i64| {
        result
            .response
            .sessions
            .iter()
            .find(|item| item.session_id == id)
            .expect("session item")
    };
    for (id, expected) in [
        (1, Some("DB Snapshot")),
        (2, Some("Live ACP Label")),
        (3, Some("Orchestrator (Neon)")),
        (4, Some("Sonnet")),
        (5, Some("GPT-5.5")),
        (6, None),
        (7, None),
    ] {
        assert_eq!(by_id(id).startup_model_display_name.as_deref(), expected);
    }
    #[cfg(unix)]
    {
        assert!(
            !spawn_marker.exists(),
            "list_agent_sessions must not spawn OpenCode models subprocess"
        );
        opencode_handle.shutdown();
    }
    let serialized = serde_json::to_value(by_id(6)).expect("serialize item");
    assert!(
        serialized.get("startupModelDisplayName").is_none(),
        "None startupModelDisplayName must be omitted by serde"
    );
}
