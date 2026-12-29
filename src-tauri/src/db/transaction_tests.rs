use std::path::Path;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, ErrorCode};

use super::{
    begin_immediate_transaction, begin_immediate_transaction_with_delays, is_sqlite_busy_or_locked,
    with_immediate_or_savepoint,
};

fn open_wal_connection(path: &Path, busy_timeout_ms: u64) -> Connection {
    let conn = Connection::open(path).expect("open wal connection");
    conn.execute_batch("PRAGMA journal_mode = WAL;")
        .expect("enable wal mode");
    conn.busy_timeout(Duration::from_millis(busy_timeout_ms))
        .expect("set busy timeout");
    conn
}

fn init_items_table(path: &Path) {
    let conn = open_wal_connection(path, 5000);
    conn.execute_batch(
        "CREATE TABLE items (
             id INTEGER PRIMARY KEY,
             val TEXT NOT NULL
         );
         INSERT INTO items (id, val) VALUES (1, 'seed');",
    )
    .expect("create items table");
}

fn query_item_ids(conn: &Connection) -> Vec<i64> {
    let mut stmt = conn
        .prepare("SELECT id FROM items ORDER BY id ASC")
        .expect("prepare select ids");
    stmt.query_map([], |row| row.get(0))
        .expect("query ids")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("collect ids")
}

#[test]
fn begin_immediate_waits_for_write_lock_while_deferred_read_upgrade_fails_busy() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join("wal-lock.sqlite3");
    init_items_table(&db_path);

    // Control: BEGIN DEFERRED reads first then upgrades to write, bypassing busy_timeout=5000ms.
    let writer = open_wal_connection(&db_path, 5000);
    writer
        .execute_batch("BEGIN IMMEDIATE; INSERT INTO items (id, val) VALUES (2, 'holder');")
        .expect("acquire immediate lock on writer");

    let reader_writer = open_wal_connection(&db_path, 5000);
    let deferred_tx = reader_writer
        .unchecked_transaction()
        .expect("start deferred tx");
    let seed_count: i64 = deferred_tx
        .query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))
        .expect("deferred read snapshot");
    assert_eq!(seed_count, 1);

    let deferred_start = Instant::now();
    let deferred_err = deferred_tx
        .execute("INSERT INTO items (id, val) VALUES (99, 'deferred')", [])
        .expect_err("deferred read-to-write upgrade must fail immediately with SQLITE_BUSY");
    let deferred_elapsed = deferred_start.elapsed();
    assert_eq!(
        deferred_err.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy)
    );
    assert!(
        deferred_elapsed < Duration::from_millis(2000),
        "deferred upgrade should bypass busy_timeout=5000ms, elapsed={deferred_elapsed:?}"
    );
    drop(deferred_tx);
    writer.execute_batch("COMMIT;").expect("commit holder");

    // Target: begin_immediate_transaction waits with short backoff even when busy_timeout=0ms.
    let (locked_tx, locked_rx) = mpsc::channel();
    let holder_path = db_path.clone();
    let holder_thread = thread::spawn(move || {
        let holder = open_wal_connection(&holder_path, 0);
        holder
            .execute_batch("BEGIN IMMEDIATE; INSERT INTO items (id, val) VALUES (3, 'thread');")
            .expect("holder begin immediate");
        locked_tx.send(()).expect("signal locked");
        // allow-test-sleep: simulate real ~60ms SQLite write-lock hold window for contender backoff retry (AC-01)
        thread::sleep(Duration::from_millis(60));
        holder.execute_batch("COMMIT;").expect("holder commit");
    });

    locked_rx.recv().expect("wait for holder lock");
    let contender = open_wal_connection(&db_path, 0);
    let tx = begin_immediate_transaction(&contender)
        .expect("begin_immediate_transaction should wait and acquire write lock");
    tx.execute("INSERT INTO items (id, val) VALUES (4, 'immediate')", [])
        .expect("insert inside immediate tx");
    tx.commit().expect("commit immediate tx");
    holder_thread.join().expect("join holder thread");

    assert!(contender.is_autocommit());
    assert_eq!(query_item_ids(&contender), vec![1, 2, 3, 4]);
}

#[test]
fn is_sqlite_busy_or_locked_matches_only_busy_and_locked_codes() {
    let busy_err =
        rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY), None);
    let locked_err = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_LOCKED),
        None,
    );
    let constraint_err = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        None,
    );
    assert!(is_sqlite_busy_or_locked(&busy_err));
    assert!(is_sqlite_busy_or_locked(&locked_err));
    assert!(!is_sqlite_busy_or_locked(&constraint_err));
    assert!(!is_sqlite_busy_or_locked(&rusqlite::Error::InvalidQuery));
}

#[test]
fn begin_immediate_retries_exhaust_busy_and_skip_non_busy_errors() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join("wal-exhaust.sqlite3");
    init_items_table(&db_path);

    let holder = open_wal_connection(&db_path, 0);
    holder
        .execute_batch("BEGIN IMMEDIATE; INSERT INTO items (id, val) VALUES (2, 'held');")
        .expect("hold write lock");

    let contender = open_wal_connection(&db_path, 0);
    let start = Instant::now();
    let err = begin_immediate_transaction_with_delays(&contender, &[10, 20])
        .expect_err("exhausted backoff should return DatabaseBusy");
    let elapsed = start.elapsed();
    assert_eq!(err.sqlite_error_code(), Some(ErrorCode::DatabaseBusy));
    assert!(is_sqlite_busy_or_locked(&err));
    assert!(
        elapsed >= Duration::from_millis(25),
        "expected backoff sleeps totaling 30ms before giving up, elapsed={elapsed:?}"
    );
    assert!(
        contender.is_autocommit(),
        "failed begin_immediate must leave connection in autocommit mode"
    );

    holder.execute_batch("ROLLBACK;").expect("release holder");

    // Non-busy error (nested BEGIN) must fail immediately without waiting on backoff delays.
    contender
        .execute_batch("BEGIN IMMEDIATE;")
        .expect("start outer transaction");
    let non_busy_start = Instant::now();
    let non_busy_err = begin_immediate_transaction_with_delays(&contender, &[500, 500])
        .expect_err("nested begin must error immediately");
    let non_busy_elapsed = non_busy_start.elapsed();
    assert!(!is_sqlite_busy_or_locked(&non_busy_err));
    assert!(
        non_busy_elapsed < Duration::from_millis(250),
        "non-busy error must not sleep for retry delays, elapsed={non_busy_elapsed:?}"
    );
    contender
        .execute_batch("ROLLBACK;")
        .expect("rollback outer transaction");
    assert!(contender.is_autocommit());
}

#[test]
fn with_immediate_or_savepoint_handles_autocommit_and_nested_savepoints() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join("wal-savepoint.sqlite3");
    init_items_table(&db_path);

    // Autocommit success: waits for lock holder via BEGIN IMMEDIATE.
    let (locked_tx, locked_rx) = mpsc::channel();
    let holder_path = db_path.clone();
    let holder_thread = thread::spawn(move || {
        let holder = open_wal_connection(&holder_path, 0);
        holder
            .execute_batch("BEGIN IMMEDIATE; INSERT INTO items (id, val) VALUES (2, 'holder');")
            .expect("holder lock");
        locked_tx.send(()).expect("signal locked");
        // allow-test-sleep: simulate real ~50ms SQLite write-lock hold window for autocommit immediate retry (AC-03)
        thread::sleep(Duration::from_millis(50));
        holder.execute_batch("COMMIT;").expect("holder commit");
    });

    locked_rx.recv().expect("wait holder lock");
    let conn = open_wal_connection(&db_path, 0);
    let inserted = with_immediate_or_savepoint(
        &conn,
        "sp_autocommit_ok",
        |err| format!("db:{err}"),
        || {
            conn.execute(
                "INSERT INTO items (id, val) VALUES (?1, ?2)",
                params![3, "ok"],
            )
            .map_err(|err| format!("op:{err}"))
        },
    )
    .expect("autocommit immediate transaction should succeed");
    assert_eq!(inserted, 1);
    assert!(conn.is_autocommit());
    holder_thread.join().expect("join holder thread");

    // Autocommit error: rolls back write and restores autocommit=true.
    let op_err = with_immediate_or_savepoint(
        &conn,
        "sp_autocommit_err",
        |err| format!("db:{err}"),
        || -> Result<(), String> {
            conn.execute("INSERT INTO items (id, val) VALUES (4, 'rolled_back')", [])
                .map_err(|err| format!("op:{err}"))?;
            Err("boom".to_string())
        },
    )
    .expect_err("closure error must propagate");
    assert_eq!(op_err, "boom");
    assert!(conn.is_autocommit());
    assert_eq!(query_item_ids(&conn), vec![1, 2, 3]);

    // Nested transaction: uses SAVEPOINT so inner error rolls back only inner writes.
    conn.execute_batch("BEGIN IMMEDIATE;")
        .expect("begin outer transaction");
    conn.execute("INSERT INTO items (id, val) VALUES (5, 'outer')", [])
        .expect("insert outer row");

    let inner_err = with_immediate_or_savepoint(
        &conn,
        "sp_nested_err",
        |err| format!("db:{err}"),
        || -> Result<(), String> {
            conn.execute("INSERT INTO items (id, val) VALUES (6, 'inner_fail')", [])
                .map_err(|err| format!("op:{err}"))?;
            Err("inner".to_string())
        },
    )
    .expect_err("inner error must propagate");
    assert_eq!(inner_err, "inner");
    assert!(!conn.is_autocommit());

    with_immediate_or_savepoint(
        &conn,
        "sp_nested_ok",
        |err| format!("db:{err}"),
        || {
            conn.execute("INSERT INTO items (id, val) VALUES (7, 'inner_ok')", [])
                .map_err(|err| format!("op:{err}"))
        },
    )
    .expect("nested savepoint commit should succeed");
    assert!(!conn.is_autocommit());

    conn.execute_batch("COMMIT;")
        .expect("commit outer transaction");
    assert!(conn.is_autocommit());
    assert_eq!(query_item_ids(&conn), vec![1, 2, 3, 5, 7]);
}
