use tempfile::TempDir;

use super::{run_active_time_heartbeat_tick_in_data_dir, HeartbeatTickContext};
use crate::db::connection::{pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig};
use crate::features::agent_session::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use crate::features::agent_session::tui_session_metrics_sync::TuiSessionMetricsSync;
use crate::local_data_service::LocalDataService;

#[test]
fn heartbeat_tick_skips_uninitialized_dir_without_creating_db() {
    let dir = TempDir::new().expect("temp dir");
    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_000_000, |_, _, _| {
        panic!("uninitialized tick must not emit")
    });

    assert!(
        !DatabaseConfig::new(dir.path()).path().exists(),
        "heartbeat tick must skip uninitialized dir without creating database file"
    );
    let stats = pool_stats_for_dir(dir.path());
    assert_eq!(stats.cold_opens, 0);
    assert_eq!(stats.pool_hits, 0);
}

#[test]
fn heartbeat_tick_reuses_connection_pool_across_consecutive_ticks() {
    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize local data");
    reset_pool_stats_for_dir(dir.path());

    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_000_000, |_, _, _| {});
    let after_first = pool_stats_for_dir(dir.path());
    assert_eq!(after_first.cold_opens, 1);
    assert_eq!(after_first.returns, 1);

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_005_000, |_, _, _| {});
    let after_second = pool_stats_for_dir(dir.path());
    assert_eq!(after_second.cold_opens, after_first.cold_opens);
    assert_eq!(after_second.pool_hits, 1);
    assert_eq!(after_second.returns, 2);
}

#[test]
fn heartbeat_tick_reconciles_tui_attention_and_emits_once_on_transition() {
    use std::fs;

    use rusqlite::params;

    use crate::db::connection::open_initialized;

    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize local data");
    let tui_log = dir.path().join("tui-attention.log");
    fs::write(&tui_log, "Reply complete.\n\n› Run /review\n").expect("write tui log");

    {
        let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
        db.connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'P1', '/tmp/p1', 1, 1)",
                [],
            )
            .expect("project");
        db.connection
            .execute(
                "INSERT INTO agent_profiles (
                   id, name, agent_type, command, scope, project_id, mode, dangerous,
                   default_skill, prompt_template, del, display_mode, enabled
                 ) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1)",
                [],
            )
            .expect("profile");
        db.connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, agent_profile_id, provider_session_id,
                   status, attention, working_dir, command_snapshot, prompt_snapshot,
                   log_path, display_mode, list_inserted_at, last_active_at, started_at, del
                 ) VALUES (77, 1, 1, 101, 't-77', 'running', 'none', '/tmp/p1', 'codex', '', ?1, 'tui', 1, 1, 1, 0)",
                params![tui_log.to_string_lossy()],
            )
            .expect("session");
    }

    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };

    let mut events = Vec::new();
    run_active_time_heartbeat_tick_in_data_dir(
        &mut context,
        5_000,
        1_000_000,
        |pid, sid, reason| {
            events.push((pid, sid, reason));
        },
    );
    assert_eq!(events, vec![(1, 77, "tui_attention_requested")]);

    events.clear();
    run_active_time_heartbeat_tick_in_data_dir(
        &mut context,
        5_000,
        1_005_000,
        |pid, sid, reason| {
            events.push((pid, sid, reason));
        },
    );
    assert!(
        events.is_empty(),
        "already requested session must not emit again"
    );
}

#[test]
fn reconcile_attention_returns_not_became_requested_when_update_misses_and_heartbeat_stays_silent()
{
    use std::fs;

    use rusqlite::params;

    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::connection::open_initialized;
    use crate::features::agent_session::service::AgentSessionService;
    use crate::types::agent_session::AgentSessionAttention;

    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize local data");
    let tui_log = dir.path().join("tui-attention-stale.log");
    fs::write(&tui_log, "Reply complete.\n\n› Run /review\n").expect("write tui log");

    let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'P1', '/tmp/p1', 1, 1)",
            [],
        )
        .expect("project");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1)",
            [],
        )
        .expect("profile");
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES
               (88, 1, 1, 101, 't-88', 'running', 'none', '/tmp/p1', 'codex', '', ?1, 'tui', 1, 1, 1, 0),
               (89, 1, 2, 101, 't-89', 'running', 'none', '/tmp/p1', 'codex', '', ?1, 'tui', 2, 1, 1, 0)",
            params![tui_log.to_string_lossy()],
        )
        .expect("sessions");

    let repository = AgentSessionRepository::new(&db.connection);
    let rows = repository.list_by_project_id(1).expect("list rows");
    let deleted_row = rows
        .iter()
        .find(|row| row.session_id == 88)
        .expect("row 88");
    let closed_row = rows
        .iter()
        .find(|row| row.session_id == 89)
        .expect("row 89");

    db.connection
        .execute("UPDATE agent_sessions SET del = 1 WHERE id = 88", [])
        .expect("soft delete session 88");
    db.connection
        .execute(
            "UPDATE agent_sessions SET status = 'closed' WHERE id = 89",
            [],
        )
        .expect("close session 89");

    let deleted_outcome = AgentSessionService::reconcile_running_session_attention_for_repo(
        &repository,
        deleted_row,
        1_000_000,
    )
    .expect("reconcile soft-deleted row");
    assert_eq!(
        deleted_outcome,
        (AgentSessionAttention::Requested, false),
        "missing row falls back to Requested while reporting became_requested = false"
    );

    let closed_outcome = AgentSessionService::reconcile_running_session_attention_for_repo(
        &repository,
        closed_row,
        1_000_000,
    )
    .expect("reconcile closed row");
    assert_eq!(closed_outcome, (AgentSessionAttention::None, false));

    drop(db);

    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };
    let mut events = Vec::new();
    run_active_time_heartbeat_tick_in_data_dir(
        &mut context,
        5_000,
        1_005_000,
        |pid, sid, reason| {
            events.push((pid, sid, reason));
        },
    );
    assert!(
        events.is_empty(),
        "heartbeat tick must not emit tui_attention_requested when update misses"
    );
}

fn seed_app_nap_base_rows(conn: &rusqlite::Connection) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'json', 1)",
        [],
    )
    .expect("profile");
}

#[test]
fn has_active_app_nap_workload_detects_only_active_running_turn_session() {
    use super::has_active_app_nap_workload;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::db::connection::open_initialized;
    use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;

    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize");
    let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
    seed_app_nap_base_rows(&db.connection);
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();

    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               display_mode, list_inserted_at, last_active_at, started_at, del, is_turn_running
             ) VALUES
               (1, 1, 1, 101, 'running', 'none', '/tmp/p1', 'codex', '', '/tmp/1.log', 'json', 1, 1, 1, 0, 0),
               (2, 1, 2, 101, 'closed', 'none', '/tmp/p1', 'codex', '', '/tmp/2.log', 'json', 2, 1, 1, 0, 1),
               (3, 1, 3, 101, 'running', 'none', '/tmp/p1', 'codex', '', '/tmp/3.log', 'json', 3, 1, 1, 1, 1)",
            [],
        )
        .expect("insert inactive sessions");
    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               display_mode, list_inserted_at, last_active_at, started_at, del, is_turn_running
             ) VALUES
               (4, 1, 4, 101, 'running', 'none', '/tmp/p1', 'codex', '', '/tmp/4.log', 'json', 4, 1, 1, 0, 1)",
            [],
        )
        .expect("insert active session");
    assert!(has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));
}

#[test]
fn has_active_app_nap_workload_detects_running_workflow_run_only() {
    use super::has_active_app_nap_workload;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::db::connection::open_initialized;
    use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;

    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize");
    let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
    seed_app_nap_base_rows(&db.connection);
    db.connection
        .execute(
            "INSERT INTO issues (id, project_id, title, description, status, created_at, updated_at)
             VALUES (10, 1, 'Issue 10', '', 'running', 1, 1)",
            [],
        )
        .expect("issue");
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();

    db.connection
        .execute(
            "INSERT INTO workflow_runs (
               id, project_id, issue_id, workflow_name_snapshot, team_name_snapshot,
               snapshot_json, status, revision, workspace_mode, started_at, updated_at
             ) VALUES (20, 1, 10, 'WF', 'Team', '{}', 'completed', 1, 'current_branch', 1, 1)",
            [],
        )
        .expect("completed run");
    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    db.connection
        .execute(
            "UPDATE workflow_runs SET status = 'running' WHERE id = 20",
            [],
        )
        .expect("running run");
    assert!(has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));
}

#[test]
fn has_active_app_nap_workload_detects_active_workflow_script_only() {
    use super::has_active_app_nap_workload;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::db::connection::open_initialized;
    use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;

    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize");
    let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();
    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    let token = runtime.register_script_cancel(99, "node-script");
    assert!(has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    runtime.unregister_script_cancel(99, "node-script", &token);
    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));
}

#[test]
fn has_active_app_nap_workload_returns_false_when_agent_sessions_query_fails() {
    use super::has_active_app_nap_workload;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;

    let conn = rusqlite::Connection::open_in_memory().expect("in-memory db");
    conn.execute("CREATE TABLE workflow_runs (status TEXT NOT NULL)", [])
        .expect("create workflow_runs");
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();

    assert!(!has_active_app_nap_workload(&conn, &runtime, &registry));
}

#[test]
fn has_active_app_nap_workload_returns_false_when_workflow_runs_query_fails() {
    use super::has_active_app_nap_workload;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;

    let conn = rusqlite::Connection::open_in_memory().expect("in-memory db");
    conn.execute(
        "CREATE TABLE agent_sessions (del INTEGER NOT NULL, status TEXT NOT NULL, is_turn_running INTEGER NOT NULL)",
        [],
    )
    .expect("create agent_sessions");
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();

    assert!(!has_active_app_nap_workload(&conn, &runtime, &registry));
}
