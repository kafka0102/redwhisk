//! AC-2.1 退避收紧与 `SummariesDbCache::query_by_db_path_with_change` 隔离单测。

use std::fs;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use tempfile::tempdir;

use super::session_runtime::SessionState;
use super::session_subagent_test_support::{init_cli_db, upsert_child};
use super::session_test_support::base_config;
use super::subagent_discovery::{query_cached_tree_snapshot_with_change, ConversationTreeSnapshot};
use super::subagent_role_cache::WatcherCaches;
use super::subagent_watcher::{
    resolve_poll_interval_ms, run_watcher_loop_with, scan_once_with_caches, WatcherControl,
};
use super::summaries_db_cache::SummariesDbCache;
use super::transport::AntigravityStreamingTransport;
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::types::agent_session_stream::AgentStreamEvent;

fn put_row(conn: &Connection, id: &str, parent: &str, running: bool, mtime: &str) {
    let (status, nfi) = if running {
        ("CASCADE_RUN_STATUS_RUNNING", 1)
    } else {
        ("CASCADE_RUN_STATUS_IDLE", 0)
    };
    upsert_child(conn, id, parent, Some(id), None, status, nfi, 0, mtime);
}

fn write_unrelated_wal_row(conn: &Connection, id: &str) {
    conn.execute_batch("PRAGMA journal_mode = WAL;")
        .expect("enable wal mode");
    put_row(conn, id, "other-root", true, "10");
}

#[test]
fn summaries_db_cache_with_change_tracks_unrelated_wal_real_change_first_query_and_missing_db() {
    let tmp = tempdir().expect("tempdir");
    let (cli_dir, conn) = init_cli_db(tmp.path());
    let db_path = cli_dir.join("conversation_summaries.db");
    let mut cache: SummariesDbCache<ConversationTreeSnapshot> = SummariesDbCache::default();

    // 1. DB 缺失且无旧缓存 -> value_changed = false。
    let missing_dir = tmp.path().join("missing-cli");
    let miss_empty = query_cached_tree_snapshot_with_change(&mut cache, &missing_dir, "root-1");
    assert_eq!(miss_empty.value, None);
    assert!(!miss_empty.queried);
    assert!(!miss_empty.value_changed);

    // 2. 首次查到 Some -> queried = true, value_changed = true。
    put_row(&conn, "root-1", "", true, "01");
    let first = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert!(first.value.is_some() && first.queried && first.value_changed);

    // 3. 签名未变命中缓存 -> queried = false, value_changed = false。
    let hit = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert!(hit.value.is_some() && !hit.queried && !hit.value_changed);

    // 4. 同一签名首次查询新 key（返回 Some）-> queried = true, value_changed = true。
    let second_key = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-2");
    assert!(second_key.value.is_some() && second_key.queried && second_key.value_changed);

    // 5. 无关会话写 -wal 导致签名变化但目标根快照未变 -> queried = true, value_changed = false。
    write_unrelated_wal_row(&conn, "other-1");
    let wal_unrelated = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert!(wal_unrelated.queried && !wal_unrelated.value_changed);

    // 6. 目标根新增子会话 -> queried = true, value_changed = true。
    put_row(&conn, "child-1", "root-1", true, "02");
    let real_add = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert!(real_add.queried && real_add.value_changed);

    // 7. 切换到另一缺失 DB（旧缓存来自不同路径）-> value_changed = false；同路径 DB 删除且旧缓存为 Some -> true；再次查询 -> false。
    let other_missing = tmp.path().join("other-missing.db");
    assert!(
        !cache
            .query_by_db_path_with_change(&other_missing, "root-1", |_| None)
            .value_changed
    );
    assert!(query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1").value_changed);
    drop(conn);
    fs::remove_file(&db_path).expect("remove db");
    let deleted_some = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert_eq!(deleted_some.value, None);
    assert!(!deleted_some.queried && deleted_some.value_changed);
    let deleted_again = query_cached_tree_snapshot_with_change(&mut cache, &cli_dir, "root-1");
    assert!(!deleted_again.queried && !deleted_again.value_changed);

    // 8. DB 存在但返回 None：首次 false -> 签名变仍 None 为 false -> 变 Some 为 true -> 删除旧缓存为 None 为 false。
    let (cli_none, conn_none) = init_cli_db(&tmp.path().join("none-case"));
    let none_db = cli_none.join("conversation_summaries.db");
    let mut none_cache: SummariesDbCache<String> = SummariesDbCache::default();
    let n1 = none_cache.query_by_db_path_with_change(&none_db, "k", |_| None);
    assert!(n1.queried && !n1.value_changed);
    put_row(&conn_none, "u1", "other", false, "1");
    let n2 = none_cache.query_by_db_path_with_change(&none_db, "k", |_| None);
    assert!(n2.queried && !n2.value_changed);
    put_row(&conn_none, "u2", "other", false, "2");
    let n3 = none_cache.query_by_db_path_with_change(&none_db, "k", |_| Some("v".into()));
    assert!(n3.queried && n3.value_changed);
    put_row(&conn_none, "u3", "other", false, "3");
    let _ = none_cache.query_by_db_path_with_change(&none_db, "k", |_| None);
    drop(conn_none);
    fs::remove_file(&none_db).expect("remove none db");
    assert!(
        !none_cache
            .query_by_db_path_with_change(&none_db, "k", |_| None)
            .value_changed
    );
}

#[test]
fn unrelated_wal_writes_preserve_poll_backoff_while_target_change_resets_it() {
    let tmp = tempdir().expect("tempdir");
    let (_cli_dir, conn) = init_cli_db(tmp.path());
    put_row(&conn, "root-b", "", true, "01");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(Path::new("cat"), tmp.path(), Arc::clone(&event_log));
    cfg.subagent_poll_interval_ms = Some(20);
    let base = Duration::from_millis(resolve_poll_interval_ms(&cfg));
    let double = base.saturating_mul(2);

    let state = Arc::new(Mutex::new(SessionState {
        session_id: Some("root-b".into()),
        ..SessionState::default()
    }));
    let emitter = AcpSessionEmitter::new(
        Arc::clone(&state),
        cfg.broadcaster.clone(),
        cfg.project_id,
        cfg.session_id,
        Some(Arc::clone(&event_log)),
    );
    let control = (
        Mutex::new(WatcherControl {
            turn_active: true,
            ..WatcherControl::default()
        }),
        Condvar::new(),
    );
    let transport = AntigravityStreamingTransport::spawn("cat", &[], None).expect("spawn cat");
    let client = transport.client();
    let caches = WatcherCaches::default();

    let (mut waits, mut scan_idx) = (Vec::new(), 0usize);
    run_watcher_loop_with(
        &control,
        base,
        |interval| waits.push(interval),
        || {
            scan_idx += 1;
            match scan_idx {
                2 | 3 => write_unrelated_wal_row(&conn, &format!("other-{scan_idx}")),
                4 => put_row(&conn, "root-b", "", false, "05"),
                5 => {
                    control.0.lock().expect("lock").stopped = true;
                    return false;
                }
                _ => {}
            }
            scan_once_with_caches(&control, "root-b", &client, &state, &emitter, &cfg, &caches)
        },
    );
    transport.shutdown();

    // 扫描 1 首次发现 root-b (true) -> base；扫描 2/3 无关 -wal (false) -> base, double；扫描 4 目标变化 (true) -> base。
    assert_eq!(waits, vec![base, base, double, base]);
}
