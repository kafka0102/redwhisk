use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{
    collect_active_log_paths, persist_stream_event_to_db, should_broadcast_session_list_refresh,
    BroadcasterDbPool, ListRefreshSignals, SessionLogLocks, StreamDbPersistInput,
    UsageListBroadcastThrottle,
};
use crate::agent::agent_event_broadcaster::{AgentEventBroadcaster, SessionPersistenceState};
use crate::agent::broadcaster_lifecycle::TurnRunningDecision;
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::agent::session_token_usage::SessionTokenAccumulator;
use crate::db::connection::{mark_data_dir_initialized, reset_pool_stats_for_dir, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentUsage};

fn seed_running_session(data_dir: &std::path::Path) -> i64 {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute_batch(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1);
             INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               10, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             );
             INSERT INTO agent_sessions (
               id, project_id, number, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, is_turn_running, last_active_at, started_at, del
             ) VALUES (
               1, 1, 1, NULL, 'placeholder', 10,
               'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s1.jsonl', 1, 100, 100, 0
             );",
        )
        .expect("seed");
    drop(db);
    mark_data_dir_initialized(data_dir);
    1
}

#[test]
fn list_refresh_converges_latest_output_and_continue_running_states() {
    let mut throttle = UsageListBroadcastThrottle::default();
    let t0 = Instant::now();
    let mut check = |decision, resumed, title_updated| {
        should_broadcast_session_list_refresh(
            &ListRefreshSignals {
                decision,
                resumed_turn_running: resumed,
                title_updated,
                usage_updated: false,
            },
            1,
            &mut throttle,
            t0,
        )
    };
    assert!(!check(TurnRunningDecision::ContinueRunning, false, false));
    assert!(!check(TurnRunningDecision::None, false, false));
    assert!(check(TurnRunningDecision::ContinueRunning, true, false));
    assert!(check(TurnRunningDecision::Running, false, false));
    assert!(check(TurnRunningDecision::EndedWithGrace, false, false));
    assert!(check(TurnRunningDecision::EndedImmediately, false, false));
    assert!(check(TurnRunningDecision::None, false, true));
}

#[test]
fn usage_list_refresh_throttles_within_five_seconds_and_clears_on_remove() {
    let mut throttle = UsageListBroadcastThrottle::default();
    let t0 = Instant::now();
    let usage_only = ListRefreshSignals {
        decision: TurnRunningDecision::None,
        resumed_turn_running: false,
        title_updated: false,
        usage_updated: true,
    };

    assert!(should_broadcast_session_list_refresh(
        &usage_only,
        7,
        &mut throttle,
        t0
    ));
    assert!(!should_broadcast_session_list_refresh(
        &usage_only,
        7,
        &mut throttle,
        t0 + Duration::from_secs(2)
    ));
    assert!(should_broadcast_session_list_refresh(
        &usage_only,
        8,
        &mut throttle,
        t0 + Duration::from_secs(2)
    ));
    assert!(should_broadcast_session_list_refresh(
        &usage_only,
        7,
        &mut throttle,
        t0 + Duration::from_secs(5)
    ));

    assert!(throttle.contains(7));
    throttle.remove(7);
    assert!(!throttle.contains(7));
    assert!(should_broadcast_session_list_refresh(
        &usage_only,
        7,
        &mut throttle,
        t0 + Duration::from_secs(6)
    ));
}

#[test]
fn session_log_locks_isolate_per_session_and_clean_up_on_remove() {
    let locks = SessionLogLocks::default();
    let lock_1a = locks.lock_for(1);
    let lock_1b = locks.lock_for(1);
    let lock_2 = locks.lock_for(2);

    assert!(Arc::ptr_eq(&lock_1a, &lock_1b));
    assert!(!Arc::ptr_eq(&lock_1a, &lock_2));
    assert!(locks.contains(1));
    assert!(locks.contains(2));

    locks.remove(1);
    assert!(!locks.contains(1));
    assert!(locks.contains(2));
}

#[test]
fn broadcaster_db_pool_reuses_connection_and_reopens_once_on_write_error() {
    let dir = tempfile::tempdir().expect("temp dir");
    drop(DatabaseConfig::new(dir.path()).open().expect("create db"));
    mark_data_dir_initialized(dir.path());
    reset_pool_stats_for_dir(dir.path());
    let pool = BroadcasterDbPool::default();

    pool.with_connection(dir.path(), |conn| {
        conn.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);")?;
        conn.execute("INSERT INTO items (val) VALUES ('one')", [])?;
        Ok(())
    })
    .expect("first write");
    assert_eq!(pool.open_count(), 1);

    pool.with_connection(dir.path(), |conn| {
        conn.execute("INSERT INTO items (val) VALUES ('two')", [])
    })
    .expect("second write reuses connection");
    assert_eq!(pool.open_count(), 1);

    // 模拟缓存连接写失效（只读模式），下一次写应丢弃旧连接并重开一次重试成功。
    pool.with_connection(dir.path(), |conn| {
        conn.execute_batch("PRAGMA query_only = ON;")
    })
    .expect("enable query_only on cached connection");
    assert_eq!(pool.open_count(), 1);

    pool.with_connection(dir.path(), |conn| {
        conn.execute("INSERT INTO items (val) VALUES ('three')", [])
    })
    .expect("reopen and retry write succeeds");
    assert_eq!(pool.open_count(), 2);

    let count: i64 = pool
        .with_connection(dir.path(), |conn| {
            conn.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
        })
        .expect("query count");
    assert_eq!(count, 3);
    assert_eq!(pool.open_count(), 2);
}

fn base_input<'a>(
    session_id: i64,
    event: &'a AgentStreamEvent,
    decision: TurnRunningDecision,
    updated_at: i64,
    token_accumulator: SessionTokenAccumulator,
) -> StreamDbPersistInput<'a> {
    StreamDbPersistInput {
        session_id,
        event,
        decision,
        latest_output: None,
        resume_session_id: None,
        has_session_token_usage: false,
        title_candidate: None,
        updated_at,
        capture_turn_source: false,
        token_accumulator,
    }
}

#[test]
fn persist_stream_event_to_db_converges_list_refresh_with_real_sqlite() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let mut acc = SessionTokenAccumulator::default();
    let t0 = Instant::now();

    let delta_event = AgentStreamEvent::TurnStarted { turn_id: None };
    let out1 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            latest_output: Some("working..."),
            ..base_input(
                session_id,
                &delta_event,
                TurnRunningDecision::ContinueRunning,
                200,
                acc,
            )
        },
        t0,
    )
    .expect("continue running persist");
    assert!(!out1.should_refresh_list);

    let thread_event = AgentStreamEvent::ThreadStarted {
        thread_id: "thr_abc".into(),
    };
    let out2 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            resume_session_id: Some("thr_abc"),
            ..base_input(
                session_id,
                &thread_event,
                TurnRunningDecision::None,
                210,
                acc,
            )
        },
        t0,
    )
    .expect("resume id persist");
    assert!(!out2.should_refresh_list);

    let completed = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t1".into()),
        usage: None,
        stop_reason: None,
        subtype: None,
    };
    let out3 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        base_input(
            session_id,
            &completed,
            TurnRunningDecision::EndedWithGrace,
            220,
            acc,
        ),
        t0,
    )
    .expect("ended with grace");
    let _ = &out3.turn_source;
    assert!(out3.should_refresh_list);

    let out4 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            latest_output: Some("resumed!"),
            ..base_input(
                session_id,
                &delta_event,
                TurnRunningDecision::ContinueRunning,
                230,
                acc,
            )
        },
        t0,
    )
    .expect("continue running wakes grace");
    assert!(out4.should_refresh_list);

    let usage_event = AgentStreamEvent::UsageUpdated {
        usage: AgentUsage {
            session_token_input: Some(10),
            session_token_output: Some(5),
            session_token_cache: Some(2),
            ..Default::default()
        },
    };
    let out5 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            has_session_token_usage: true,
            ..base_input(
                session_id,
                &usage_event,
                TurnRunningDecision::None,
                240,
                acc,
            )
        },
        t0,
    )
    .expect("first usage");
    acc = out5.token_accumulator;
    assert!(out5.should_refresh_list);

    let out6 = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            has_session_token_usage: true,
            ..base_input(
                session_id,
                &usage_event,
                TurnRunningDecision::None,
                241,
                acc,
            )
        },
        t0 + Duration::from_secs(2),
    )
    .expect("throttled usage");
    assert!(!out6.should_refresh_list);
}

#[test]
fn collect_active_log_paths_unions_persistence_and_snapshot_logs_and_ignores_blank() {
    let mut persistence_map = HashMap::new();
    let mut p1 = SessionPersistenceState::default();
    p1.log_path = Some("/tmp/from-persistence.jsonl".to_string());
    persistence_map.insert(1, p1);
    let mut p2 = SessionPersistenceState::default();
    p2.log_path = Some("   ".to_string());
    persistence_map.insert(2, p2);
    persistence_map.insert(3, SessionPersistenceState::default());

    let mut snapshot_state = SnapshotLogState::default();
    snapshot_state.reset_for_path("/tmp/from-snapshot.jsonl".to_string());
    let mut blank_snapshot = SnapshotLogState::default();
    blank_snapshot.reset_for_path("".to_string());

    let mut snapshot_map = HashMap::new();
    snapshot_map.insert(10, Arc::new(Mutex::new(snapshot_state)));
    snapshot_map.insert(11, Arc::new(Mutex::new(blank_snapshot)));

    let persistence = Mutex::new(persistence_map);
    let snapshot_logs = Mutex::new(snapshot_map);
    let collected = collect_active_log_paths(&persistence, &snapshot_logs);
    assert_eq!(
        collected,
        HashSet::from([
            PathBuf::from("/tmp/from-persistence.jsonl"),
            PathBuf::from("/tmp/from-snapshot.jsonl"),
        ])
    );

    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(42);
    if let Ok(mut guard) = broadcaster.persistence.lock() {
        guard.entry(42).or_default().log_path = Some("/tmp/broadcaster-persisted.jsonl".into());
    }
    assert_eq!(
        broadcaster.active_log_paths(),
        HashSet::from([PathBuf::from("/tmp/broadcaster-persisted.jsonl")])
    );
}
