use std::path::Path;
use std::sync::Arc;

use rusqlite::params;
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::cross_project_list::filter_sessions_by_status;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::AgentSessionStatus;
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
    assert_eq!(result.pruned_runtime_session_ids, vec![19]);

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
