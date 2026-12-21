use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use rusqlite::types::ValueRef;
use rusqlite::Connection;
use tempfile::tempdir;

use super::*;
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::detached_continuation::DetachedContinuationState;
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::session_runtime::SessionState;
use crate::agent::antigravity_streaming::session_test_support::base_config;
use crate::agent::antigravity_streaming::subagent_discovery::{
    query_cached_tree_snapshot, ConversationTreeSnapshot, DiscoveredSubagent,
};
use crate::agent::antigravity_streaming::subagent_watcher::{
    is_scan_changed, notify_turn_started_on, resolve_poll_interval_ms, run_watcher_loop_with,
    scan_once, PollBackoff, SubagentTracker, WatcherControl, DEFAULT_SUBAGENT_POLL_INTERVAL_MS,
};
use crate::agent::antigravity_streaming::transcript_usage::AntigravityTreeUsageTracker;
use crate::agent::antigravity_streaming::transient_retry::TransientTurnState;
use crate::agent::antigravity_streaming::transport::AntigravityStreamingTransport;
use crate::types::agent_session_stream::AgentStreamEvent;

fn create_summaries_db(cli_dir: &Path) -> Connection {
    let db_path = cli_dir.join(CONVERSATION_SUMMARIES_DB);
    let conn = Connection::open(db_path).expect("open temp sqlite db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            last_modified_time TEXT
        );",
    )
    .expect("create conversation_summaries table");
    conn
}

#[test]
fn summaries_db_cache_skips_queries_reuses_conn_and_reopens_on_replace() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    let db_path = cli_dir.join(CONVERSATION_SUMMARIES_DB);
    let wal_dir = tmp.path().join("wal");
    fs::create_dir_all(&wal_dir).expect("mkdir wal");
    let wal_db_path = wal_dir.join(CONVERSATION_SUMMARIES_DB);

    let mut cache: SummariesDbCache<ConversationTreeSnapshot> = SummariesDbCache::default();
    assert_eq!(
        query_cached_tree_snapshot(&mut cache, cli_dir, "root-1"),
        (None, false)
    );
    assert_eq!(cache.stats().open_count, 0);
    assert_eq!(cache.stats().query_count, 0);

    let dir_as_db = tmp.path().join("dir-db");
    fs::create_dir_all(dir_as_db.join(CONVERSATION_SUMMARIES_DB)).expect("mkdir fake db");
    assert_eq!(
        query_cached_tree_snapshot(&mut cache, &dir_as_db, "root-1"),
        (None, false)
    );
    assert_eq!(cache.stats().open_count, 0);

    let conn = create_summaries_db(cli_dir);
    conn.execute_batch(
        "INSERT INTO conversation_summaries VALUES
            ('root-1', NULL, 'Root', 'root', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:00Z'),
            ('child-1', 'root-1', 'Child 1', 'explore', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:01Z');",
    )
    .expect("insert initial rows");
    let (snap1, refreshed1) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert!(refreshed1);
    assert_eq!(snap1.as_ref().map(|s| s.descendants.len()), Some(1));
    assert_eq!(cache.stats().open_count, 1);
    assert_eq!(cache.stats().query_count, 1);
    assert_eq!(cache.stats().cache_hit_count, 0);

    let (snap2, refreshed2) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert!(!refreshed2);
    assert_eq!(snap2, snap1);
    assert_eq!(cache.stats().open_count, 1);
    assert_eq!(cache.stats().query_count, 1);
    assert_eq!(cache.stats().cache_hit_count, 1);

    let (other1, other_refreshed1) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-other");
    assert!(other_refreshed1);
    assert_eq!(other1.as_ref().and_then(|s| s.root_running), None);
    assert_eq!(cache.stats().open_count, 1);
    assert_eq!(cache.stats().query_count, 2);
    let (_, other_refreshed2) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-other");
    assert!(!other_refreshed2);
    assert_eq!(cache.stats().query_count, 2);
    assert_eq!(cache.stats().cache_hit_count, 2);

    let before_sig = FileSignature::from_path(&db_path);
    std::thread::sleep(Duration::from_millis(20));
    conn.execute(
        "INSERT INTO conversation_summaries VALUES
            ('child-2', 'root-1', 'Child 2', 'explore', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '2026-01-01T00:00:02Z')",
        [],
    )
    .expect("insert child-2");
    let after_sig = FileSignature::from_path(&db_path);
    assert_ne!(
        (before_sig.len, before_sig.modified_ns),
        (after_sig.len, after_sig.modified_ns)
    );
    let (snap3, refreshed3) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert!(refreshed3);
    assert_eq!(snap3.as_ref().map(|s| s.descendants.len()), Some(2));
    assert_eq!(snap3.as_ref().and_then(|s| s.is_tree_running()), Some(true));
    assert_eq!(cache.stats().open_count, 1);
    assert_eq!(cache.stats().query_count, 3);
    drop(conn);

    let old_ino = FileSignature::from_path(&db_path).ino;
    let backup = cli_dir.join("conversation_summaries.db.old");
    fs::rename(&db_path, &backup).expect("move old db aside");
    let new_conn = create_summaries_db(cli_dir);
    new_conn
        .execute_batch(
            "INSERT INTO conversation_summaries VALUES
                ('root-1', NULL, 'Root', 'root', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-02T00:00:00Z'),
                ('replaced-child', 'root-1', 'Replaced', 'qa', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-02T00:00:01Z');",
        )
        .expect("insert replaced rows");
    drop(new_conn);
    assert_ne!(FileSignature::from_path(&db_path).ino, old_ino);
    let (snap4, refreshed4) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert!(refreshed4);
    assert_eq!(
        snap4
            .as_ref()
            .and_then(|s| s.descendants.first())
            .map(|c| c.conversation_id.as_str()),
        Some("replaced-child")
    );
    assert_eq!(cache.stats().open_count, 2);
    assert_eq!(cache.stats().query_count, 4);
    let _ = fs::remove_file(&backup);

    fs::remove_file(&db_path).expect("remove db");
    assert_eq!(
        query_cached_tree_snapshot(&mut cache, cli_dir, "root-1"),
        (None, false)
    );
    assert_eq!(cache.stats().open_count, 2);

    fs::write(&db_path, b"not-sqlite").expect("write corrupt");
    let (corrupt1, _) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert_eq!(corrupt1, None);
    let opens_after_corrupt = cache.stats().open_count;
    let queries_after_corrupt = cache.stats().query_count;
    let (corrupt2, refreshed_corrupt2) = query_cached_tree_snapshot(&mut cache, cli_dir, "root-1");
    assert_eq!(corrupt2, None);
    assert!(!refreshed_corrupt2);
    assert_eq!(cache.stats().open_count, opens_after_corrupt);
    assert_eq!(cache.stats().query_count, queries_after_corrupt);

    let mut wal_cache: SummariesDbCache<ConversationTreeSnapshot> = SummariesDbCache::default();
    let wal_conn = create_summaries_db(&wal_dir);
    wal_conn
        .execute_batch(
            "PRAGMA journal_mode = WAL;
             INSERT INTO conversation_summaries VALUES
                ('root-w', NULL, 'Root W', 'root', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:00Z');",
        )
        .expect("init wal db");
    let (w1, wr1) = query_cached_tree_snapshot(&mut wal_cache, &wal_dir, "root-w");
    assert!(wr1);
    assert_eq!(w1.as_ref().map(|s| s.descendants.len()), Some(0));
    assert_eq!(wal_cache.stats().open_count, 1);
    assert_eq!(wal_cache.stats().query_count, 1);
    std::thread::sleep(Duration::from_millis(20));
    wal_conn
        .execute(
            "INSERT INTO conversation_summaries VALUES
                ('wal-child', 'root-w', 'Wal Child', 'explore', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '2026-01-01T00:00:01Z')",
            [],
        )
        .expect("insert wal row");
    assert!(wal_db_path.with_extension("db-wal").is_file());
    let (w2, wr2) = query_cached_tree_snapshot(&mut wal_cache, &wal_dir, "root-w");
    assert!(wr2);
    assert_eq!(w2.as_ref().map(|s| s.descendants.len()), Some(1));
    assert_eq!(w2.as_ref().and_then(|s| s.is_tree_running()), Some(true));
    assert_eq!(wal_cache.stats().open_count, 1);
    assert_eq!(wal_cache.stats().query_count, 2);
    let (_, wr3) = query_cached_tree_snapshot(&mut wal_cache, &wal_dir, "root-w");
    assert!(!wr3);
    assert_eq!(wal_cache.stats().query_count, 2);
    assert_eq!(wal_cache.stats().cache_hit_count, 1);
}

#[test]
fn summaries_db_cache_signature_identity_helpers_and_path_switch_guards() {
    assert_eq!(
        wal_path_for(Path::new("/tmp/conversation_summaries.db")),
        PathBuf::from("/tmp/conversation_summaries.db-wal")
    );

    let base = FileSignature {
        exists: true,
        len: 100,
        modified_ns: Some(10),
        dev: 1,
        ino: 2,
    };
    let s_base = SummariesDbSignature {
        main_db: base,
        wal_file: FileSignature::MISSING,
    };
    assert!(s_base.same_main_identity(&s_base));
    assert!(!(SummariesDbSignature {
        main_db: FileSignature {
            exists: false,
            ..base
        },
        wal_file: FileSignature::MISSING,
    })
    .same_main_identity(&s_base));
    assert!(!s_base.same_main_identity(&SummariesDbSignature {
        main_db: FileSignature {
            exists: false,
            ..base
        },
        wal_file: FileSignature::MISSING,
    }));
    assert!(!s_base.same_main_identity(&SummariesDbSignature {
        main_db: FileSignature { dev: 99, ..base },
        wal_file: FileSignature::MISSING,
    }));
    assert!(!s_base.same_main_identity(&SummariesDbSignature {
        main_db: FileSignature { ino: 99, ..base },
        wal_file: FileSignature::MISSING,
    }));

    // 硬链接到另一路径（签名完全一致但 same_path == false）仍必须重开。
    let tmp = tempdir().expect("tempdir");
    let dir_a = tmp.path().join("a");
    let dir_b = tmp.path().join("b");
    fs::create_dir_all(&dir_a).expect("mkdir a");
    fs::create_dir_all(&dir_b).expect("mkdir b");
    let _conn_a = create_summaries_db(&dir_a);
    fs::hard_link(
        dir_a.join(CONVERSATION_SUMMARIES_DB),
        dir_b.join(CONVERSATION_SUMMARIES_DB),
    )
    .expect("hard_link db");
    let mut cache: SummariesDbCache<ConversationTreeSnapshot> = SummariesDbCache::default();
    let _ = query_cached_tree_snapshot(&mut cache, &dir_a, "   ");
    assert_eq!(cache.stats().open_count, 0);
    let _ = query_cached_tree_snapshot(&mut cache, &dir_a, "root-a");
    assert_eq!(cache.stats().open_count, 1);
    let _ = query_cached_tree_snapshot(&mut cache, &dir_b, "root-a");
    assert_eq!(cache.stats().open_count, 2);

    // value_ref_to_bool / evaluate_summary_is_running / ConversationTreeSnapshot 子条件隔离。
    assert!(!value_ref_to_bool(ValueRef::Real(0.0)));
    assert!(!value_ref_to_bool(ValueRef::Real(f64::NAN)));
    assert!(value_ref_to_bool(ValueRef::Real(1.5)));
    assert!(value_ref_to_bool(ValueRef::Text(b"TRUE")));
    assert!(value_ref_to_bool(ValueRef::Text(b"1")));
    assert!(!value_ref_to_bool(ValueRef::Text(b"false")));
    assert!(evaluate_summary_is_running(
        Some("CASCADE_RUN_STATUS_RUNNING"),
        false,
        false
    ));
    assert!(evaluate_summary_is_running(None, true, false));
    assert!(!evaluate_summary_is_running(
        Some("CASCADE_RUN_STATUS_RUNNING"),
        true,
        true
    ));
    let running_child = DiscoveredSubagent {
        conversation_id: "c1".into(),
        parent_conversation_id: "r1".into(),
        depth: 1,
        title: None,
        agent_name: None,
        is_running: true,
        last_modified_time: String::new(),
    };
    let idle_child = DiscoveredSubagent {
        is_running: false,
        ..running_child.clone()
    };
    assert_eq!(
        ConversationTreeSnapshot {
            root_running: Some(true),
            descendants: vec![idle_child.clone()],
        }
        .is_tree_running(),
        Some(true)
    );
    assert_eq!(
        ConversationTreeSnapshot {
            root_running: Some(false),
            descendants: vec![running_child.clone()],
        }
        .is_tree_running(),
        Some(true)
    );
    assert_eq!(
        ConversationTreeSnapshot {
            root_running: Some(false),
            descendants: vec![idle_child],
        }
        .is_tree_running(),
        Some(false)
    );
    assert_eq!(
        ConversationTreeSnapshot {
            root_running: None,
            descendants: vec![running_child],
        }
        .is_tree_running(),
        None
    );
}

#[test]
fn subagent_watcher_poll_interval_defaults_to_500ms_and_backs_off_to_1000ms() {
    assert_eq!(DEFAULT_SUBAGENT_POLL_INTERVAL_MS, 500);
    let mut backoff = PollBackoff::new(Duration::from_millis(DEFAULT_SUBAGENT_POLL_INTERVAL_MS));
    assert_eq!(backoff.current_interval(), Duration::from_millis(500));
    backoff.record_scan(false);
    assert_eq!(backoff.current_interval(), Duration::from_millis(500));
    backoff.record_scan(false);
    assert_eq!(backoff.current_interval(), Duration::from_millis(1_000));
    backoff.record_scan(false);
    assert_eq!(backoff.current_interval(), Duration::from_millis(1_000));
    backoff.record_scan(true);
    assert_eq!(backoff.current_interval(), Duration::from_millis(500));
    backoff.record_scan(false);
    backoff.record_scan(false);
    assert_eq!(backoff.current_interval(), Duration::from_millis(1_000));
    backoff.reset();
    assert_eq!(backoff.current_interval(), Duration::from_millis(500));
}

#[test]
fn subagent_watcher_scan_once_shares_tree_snapshot_with_detached_settle() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path().join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&cli_dir).expect("mkdir cli_dir");
    let conn = create_summaries_db(&cli_dir);
    conn.execute_batch(
        "INSERT INTO conversation_summaries VALUES
            ('root-1', NULL, 'Root', 'root', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:00Z');",
    )
    .expect("insert idle root");
    drop(conn);

    let event_log = Arc::new(Mutex::new(Vec::new()));
    let mut config = base_config(Path::new("cat"), tmp.path(), Arc::clone(&event_log));
    config.detached_quiet_window_ms = Some(10);

    let mut detached = DetachedContinuationState::default();
    detached.record_activity(Instant::now() - Duration::from_secs(5));
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("root-1".into());
    mapper.turn_id = Some("turn-detached".into());

    let state = Arc::new(Mutex::new(SessionState {
        session_id: Some("root-1".into()),
        current_mode_id: None,
        full_access_override: false,
        catalog: Default::default(),
        mapper,
        transient: TransientTurnState::default(),
        detached,
        pending_permissions: HashMap::new(),
        subagents: SubagentTracker::default(),
        watcher: None,
    }));
    let emitter = AcpSessionEmitter::new(
        Arc::clone(&state),
        config.broadcaster.clone(),
        config.project_id,
        config.session_id,
        Some(Arc::clone(&event_log)),
    );
    let control = (
        Mutex::new(WatcherControl {
            detached_active: true,
            ..WatcherControl::default()
        }),
        Condvar::new(),
    );
    let transport = AntigravityStreamingTransport::spawn("cat", &[], None).expect("spawn cat");
    let tree_usage = Arc::new(Mutex::new(AntigravityTreeUsageTracker::default()));
    let tree_cache: Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>> =
        Arc::new(Mutex::new(SummariesDbCache::default()));

    let changed1 = scan_once(
        &control,
        "root-1",
        &transport,
        &state,
        &emitter,
        &config,
        &tree_usage,
        &tree_cache,
    );
    let changed2 = scan_once(
        &control,
        "root-1",
        &transport,
        &state,
        &emitter,
        &config,
        &tree_usage,
        &tree_cache,
    );
    transport.shutdown();

    // transport 已关闭时直接早退，不再触发 DB 查询。
    assert!(!scan_once(
        &control,
        "root-1",
        &transport,
        &state,
        &emitter,
        &config,
        &tree_usage,
        &tree_cache,
    ));

    assert!(changed1);
    assert!(!changed2);
    let stats = tree_cache.lock().expect("lock cache").stats();
    assert_eq!(stats.open_count, 1);
    assert_eq!(stats.query_count, 1);
    assert_eq!(stats.cache_hit_count, 1);
    let events = event_log.lock().expect("lock events");
    assert!(events.iter().any(|ev| matches!(
        ev,
        AgentStreamEvent::TurnCompleted { turn_id: Some(id), .. } if id == "turn-detached"
    )));
}

#[test]
fn subagent_watcher_scan_changed_locks_each_subcondition() {
    assert!(!is_scan_changed(false, false, false, false));
    assert!(is_scan_changed(true, false, false, false));
    assert!(is_scan_changed(false, true, false, false));
    assert!(is_scan_changed(false, false, true, false));
    assert!(is_scan_changed(false, false, false, true));
}

#[test]
fn run_watcher_loop_backs_off_and_resets_on_turn_started_and_change() {
    let tmp = tempdir().expect("tempdir");
    let mut cfg = base_config(Path::new("cat"), tmp.path(), Arc::new(Mutex::new(vec![])));
    cfg.subagent_poll_interval_ms = Some(20);
    let base = Duration::from_millis(resolve_poll_interval_ms(&cfg));
    let double = base.saturating_mul(2);
    let control = (
        Mutex::new(WatcherControl {
            turn_active: true,
            ..WatcherControl::default()
        }),
        Condvar::new(),
    );
    let (mut waits, mut scan_index) = (Vec::new(), 0usize);
    run_watcher_loop_with(
        &control,
        base,
        |interval| waits.push(interval),
        || {
            scan_index += 1;
            match scan_index {
                3 => {
                    notify_turn_started_on(&control);
                    false
                }
                6 => true,
                7 => {
                    control.0.lock().expect("lock").stopped = true;
                    false
                }
                _ => false,
            }
        },
    );
    assert_eq!(waits, vec![base, double, base, base, double, base]);
}
