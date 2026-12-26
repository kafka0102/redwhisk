use std::path::Path;
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

use rusqlite::params;

use super::{
    persist_stream_event_to_db, BroadcasterDbPool, StreamDbPersistInput, UsageListBroadcastThrottle,
};
use crate::agent::broadcaster_lifecycle::TurnRunningDecision;
use crate::agent::session_token_usage::SessionTokenAccumulator;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::{
    mark_data_dir_initialized, pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig,
};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session_stream::AgentStreamEvent;

fn seed_running_session(data_dir: &Path) -> i64 {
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

fn base_input<'a>(
    session_id: i64,
    event: &'a AgentStreamEvent,
    decision: TurnRunningDecision,
    updated_at: i64,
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
        token_accumulator: SessionTokenAccumulator::default(),
    }
}

fn read_turn_state(data_dir: &Path, session_id: i64) -> (bool, Option<i64>, Option<i64>) {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    db.connection
        .query_row(
            "SELECT is_turn_running, turn_started_at, turn_ended_at
             FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |row| {
                let running: i64 = row.get(0)?;
                Ok((running != 0, row.get(1)?, row.get(2)?))
            },
        )
        .expect("query turn state")
}

#[test]
fn broadcaster_db_pool_switches_database_when_data_dir_changes() {
    let dir_a = tempfile::tempdir().expect("temp dir a");
    let dir_b = tempfile::tempdir().expect("temp dir b");
    for dir in [dir_a.path(), dir_b.path()] {
        drop(DatabaseConfig::new(dir).open().expect("create db"));
        mark_data_dir_initialized(dir);
        reset_pool_stats_for_dir(dir);
    }
    let pool = BroadcasterDbPool::default();

    pool.with_connection(dir_a.path(), |conn| {
        conn.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);")?;
        conn.execute("INSERT INTO items (val) VALUES ('from_a')", [])
    })
    .expect("write dir_a");
    assert_eq!(pool.open_count(), 1);

    pool.with_connection(dir_b.path(), |conn| {
        conn.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);")?;
        conn.execute("INSERT INTO items (val) VALUES ('from_b')", [])
    })
    .expect("write dir_b opens new db");
    assert_eq!(pool.open_count(), 2);

    let read_vals = |dir: &Path| -> Vec<String> {
        let db = DatabaseConfig::new(dir).open().expect("open verify db");
        let mut stmt = db
            .connection
            .prepare("SELECT val FROM items ORDER BY id")
            .expect("prepare");
        stmt.query_map([], |row| row.get(0))
            .expect("query")
            .map(|r| r.expect("row"))
            .collect()
    };
    assert_eq!(read_vals(dir_a.path()), vec!["from_a"]);
    assert_eq!(read_vals(dir_b.path()), vec!["from_b"]);
}

#[test]
fn broadcaster_db_pool_clears_cached_connection_when_retry_also_fails() {
    let dir = tempfile::tempdir().expect("temp dir");
    drop(DatabaseConfig::new(dir.path()).open().expect("create db"));
    mark_data_dir_initialized(dir.path());
    reset_pool_stats_for_dir(dir.path());
    let pool = BroadcasterDbPool::default();

    pool.with_connection(dir.path(), |conn| {
        conn.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);")?;
        conn.execute("INSERT INTO items (val) VALUES ('seed')", [])
    })
    .expect("initial write");
    assert_eq!(pool.open_count(), 1);

    let mut attempts = 0usize;
    let err = pool
        .with_connection(dir.path(), |_conn| {
            attempts += 1;
            Err::<(), _>(rusqlite::Error::InvalidQuery)
        })
        .expect_err("both initial attempt and reopened retry should fail");
    assert!(!err.is_empty());
    assert_eq!(attempts, 2);
    assert_eq!(pool.open_count(), 2);
    let stats_after_double_fail = pool_stats_for_dir(dir.path());
    assert_eq!(stats_after_double_fail.cold_opens, 2);
    assert_eq!(stats_after_double_fail.discarded, 2);

    // 二次重试仍失败时已丢弃全部污染连接，后续恢复调用必须重新打开连接。
    let count: i64 = pool
        .with_connection(dir.path(), |conn| {
            conn.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
        })
        .expect("subsequent call reopens db after cleared guard");
    assert_eq!(count, 1);
    assert_eq!(pool.open_count(), 3);
    assert_eq!(pool_stats_for_dir(dir.path()).cold_opens, 3);
}

#[test]
fn persist_stream_event_to_db_gates_capture_turn_source_on_ended_with_grace() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    {
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        AgentSessionRepository::new(&db.connection)
            .update_current_turn_source(session_id, "follow_up")
            .expect("set turn source");
    }

    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let completed = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t1".into()),
        usage: None,
        stop_reason: None,
        subtype: None,
    };

    let without_capture = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        base_input(
            session_id,
            &completed,
            TurnRunningDecision::EndedWithGrace,
            200,
        ),
        Instant::now(),
    )
    .expect("ended with grace without capture");
    assert_eq!(without_capture.turn_source, None);
    assert!(without_capture.should_refresh_list);

    let with_capture = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            capture_turn_source: true,
            ..base_input(
                session_id,
                &completed,
                TurnRunningDecision::EndedWithGrace,
                210,
            )
        },
        Instant::now(),
    )
    .expect("ended with grace with capture");
    assert_eq!(with_capture.turn_source.as_deref(), Some("follow_up"));
    assert!(with_capture.should_refresh_list);
}

#[test]
fn persist_stream_event_to_db_writes_running_turn_id_ended_immediately_and_title() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    {
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        let repo = AgentSessionRepository::new(&db.connection);
        repo.update_turn_running(session_id, false, 150)
            .expect("reset running");
        repo.update_turn_ended_at(session_id, 150)
            .expect("set turn_ended_at");
    }

    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let t0 = Instant::now();

    let started = AgentStreamEvent::TurnStarted {
        turn_id: Some("turn_42".into()),
    };
    let running_out = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        base_input(session_id, &started, TurnRunningDecision::Running, 200),
        t0,
    )
    .expect("running persist");
    assert!(running_out.should_refresh_list);
    assert_eq!(
        read_turn_state(dir.path(), session_id),
        (true, Some(200), None)
    );
    {
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        let (_, turn_id) = AgentSessionRepository::new(&db.connection)
            .find_current_turn(session_id)
            .expect("find_current_turn");
        assert_eq!(turn_id.as_deref(), Some("turn_42"));
        AgentSessionRepository::new(&db.connection)
            .update_turn_ended_at(session_id, 205)
            .expect("seed turn_ended_at before EndedImmediately");
    }

    let completed = AgentStreamEvent::TurnCompleted {
        turn_id: Some("turn_42".into()),
        usage: None,
        stop_reason: None,
        subtype: None,
    };
    let ended_out = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        base_input(
            session_id,
            &completed,
            TurnRunningDecision::EndedImmediately,
            210,
        ),
        t0,
    )
    .expect("ended immediately persist");
    assert!(ended_out.should_refresh_list);
    assert_eq!(
        read_turn_state(dir.path(), session_id),
        (false, Some(200), None)
    );

    let title_event = AgentStreamEvent::SessionTitleUpdated {
        title: "Auto Generated Title".into(),
    };
    let title_out = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            title_candidate: Some("Auto Generated Title"),
            ..base_input(session_id, &title_event, TurnRunningDecision::None, 220)
        },
        t0,
    )
    .expect("title persist");
    assert!(title_out.should_refresh_list);
    let db = DatabaseConfig::new(dir.path()).open().expect("open db");
    let session = AgentSessionRepository::new(&db.connection)
        .find_by_id(session_id)
        .expect("find session")
        .expect("session exists");
    assert_eq!(session.title.as_deref(), Some("Auto Generated Title"));
    assert_eq!(
        AgentSessionStandaloneRepository::new(&db.connection)
            .title_source_for_session(session_id)
            .expect("title_source")
            .as_deref(),
        Some("auto")
    );
}

#[test]
fn broadcaster_db_pool_allows_concurrent_with_connection_without_serial_lock() {
    let dir = tempfile::tempdir().expect("temp dir");
    drop(DatabaseConfig::new(dir.path()).open().expect("create db"));
    mark_data_dir_initialized(dir.path());
    reset_pool_stats_for_dir(dir.path());

    let pool = Arc::new(BroadcasterDbPool::default());
    let barrier = Arc::new(Barrier::new(2));
    let (tx, rx) = std::sync::mpsc::channel();
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let pool = Arc::clone(&pool);
            let barrier = Arc::clone(&barrier);
            let tx = tx.clone();
            let path = dir.path().to_path_buf();
            std::thread::spawn(move || {
                let res = pool.with_connection(&path, |conn| {
                    barrier.wait();
                    conn.query_row("SELECT 1", [], |row| row.get::<_, i64>(0))
                });
                let _ = tx.send(res);
            })
        })
        .collect();
    drop(tx);

    for _ in 0..2 {
        let value = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("concurrent with_connection must not serialize and deadlock")
            .expect("concurrent query should succeed");
        assert_eq!(value, 1);
    }
    for handle in handles {
        handle.join().expect("worker thread panicked");
    }
    let stats = pool_stats_for_dir(dir.path());
    assert!(
        stats.cold_opens >= 2,
        "two concurrent calls should borrow two distinct connections"
    );
    assert_eq!(stats.returns, stats.cold_opens + stats.pool_hits);
}
