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
