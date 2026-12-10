use rusqlite::Connection;

use super::{
    ensure_incremental_auto_vacuum, reclaim_incremental_pages, DatabaseConfig,
    DEFAULT_INCREMENTAL_VACUUM_PAGES, DEFAULT_JOURNAL_SIZE_LIMIT_BYTES,
};
use crate::db::migrations::MigrationRunner;

fn query_pragma_i64(connection: &Connection, pragma: &str) -> i64 {
    connection
        .query_row(&format!("PRAGMA {pragma};"), [], |row| row.get(0))
        .unwrap_or_else(|error| panic!("failed to query PRAGMA {pragma}: {error}"))
}

fn query_pragma_string(connection: &Connection, pragma: &str) -> String {
    connection
        .query_row(&format!("PRAGMA {pragma};"), [], |row| row.get(0))
        .unwrap_or_else(|error| panic!("failed to query PRAGMA {pragma}: {error}"))
}

#[test]
fn fresh_database_enables_incremental_auto_vacuum_and_wal_journal_size_limit() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let database = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("open fresh database");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");

    assert_eq!(
        query_pragma_string(&database.connection, "journal_mode"),
        "wal"
    );
    assert_eq!(
        query_pragma_i64(&database.connection, "journal_size_limit"),
        DEFAULT_JOURNAL_SIZE_LIMIT_BYTES
    );
    assert_eq!(query_pragma_i64(&database.connection, "auto_vacuum"), 2);
    assert!(
        !ensure_incremental_auto_vacuum(&database.connection).expect("ensure auto_vacuum"),
        "fresh database should already be in INCREMENTAL mode"
    );
}

#[test]
fn legacy_none_auto_vacuum_database_migrates_to_incremental_preserving_data_and_is_idempotent() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join(super::DATABASE_FILE_NAME);
    let connection = Connection::open(&db_path).expect("open legacy connection");
    connection
        .execute_batch(
            "PRAGMA auto_vacuum = NONE;
             CREATE TABLE legacy_items (
                 id INTEGER PRIMARY KEY,
                 title TEXT NOT NULL,
                 payload TEXT NOT NULL
             );
             INSERT INTO legacy_items (id, title, payload) VALUES
                 (1, 'alpha', 'first-row-data'),
                 (2, 'beta', 'second-row-data');",
        )
        .expect("seed legacy database");
    assert_eq!(query_pragma_i64(&connection, "auto_vacuum"), 0);

    let migrated = ensure_incremental_auto_vacuum(&connection)
        .expect("migrate legacy database to incremental auto_vacuum");
    assert!(migrated, "first migration from NONE should return Ok(true)");
    assert_eq!(query_pragma_i64(&connection, "auto_vacuum"), 2);

    let mut stmt = connection
        .prepare("SELECT id, title, payload FROM legacy_items ORDER BY id ASC")
        .expect("prepare select");
    let rows: Vec<(i64, String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query legacy items")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect legacy items");
    assert_eq!(
        rows,
        vec![
            (1, "alpha".to_string(), "first-row-data".to_string()),
            (2, "beta".to_string(), "second-row-data".to_string()),
        ]
    );

    let second_run = ensure_incremental_auto_vacuum(&connection)
        .expect("second ensure_incremental_auto_vacuum call");
    assert!(
        !second_run,
        "subsequent call on INCREMENTAL database should be idempotent and return Ok(false)"
    );
    assert_eq!(query_pragma_i64(&connection, "auto_vacuum"), 2);
}

#[test]
fn reclaim_incremental_pages_reclaims_freelist_and_skips_when_max_pages_is_zero() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join("reclaim.sqlite3");
    let connection = Connection::open(&db_path).expect("open incremental database");
    connection
        .execute_batch(
            "PRAGMA auto_vacuum = INCREMENTAL;
             CREATE TABLE bloat_rows (
                 id INTEGER PRIMARY KEY,
                 body TEXT NOT NULL
             );",
        )
        .expect("create incremental table");
    assert_eq!(query_pragma_i64(&connection, "auto_vacuum"), 2);

    let payload = "x".repeat(4096);
    {
        let tx = connection.unchecked_transaction().expect("begin insert tx");
        for id in 1..=120 {
            tx.execute(
                "INSERT INTO bloat_rows (id, body) VALUES (?1, ?2)",
                rusqlite::params![id, &payload],
            )
            .expect("insert bloat row");
        }
        tx.commit().expect("commit inserts");
    }
    connection
        .execute("DELETE FROM bloat_rows WHERE id <= 100", [])
        .expect("delete bloat rows");

    let initial_freelist = query_pragma_i64(&connection, "freelist_count");
    let initial_page_count = query_pragma_i64(&connection, "page_count");
    assert!(
        initial_freelist > 0,
        "deleting bulk rows should generate freelist pages, got {initial_freelist}"
    );

    reclaim_incremental_pages(&connection, 0);
    assert_eq!(
        query_pragma_i64(&connection, "freelist_count"),
        initial_freelist,
        "max_pages == 0 must skip incremental_vacuum instead of reclaiming all pages"
    );
    assert_eq!(
        query_pragma_i64(&connection, "page_count"),
        initial_page_count,
        "max_pages == 0 must keep page_count unchanged"
    );

    reclaim_incremental_pages(&connection, 10);
    let partial_freelist = query_pragma_i64(&connection, "freelist_count");
    assert!(
        partial_freelist > 0 && partial_freelist < initial_freelist,
        "reclaim_incremental_pages(10) should cap reclaimed pages: before={initial_freelist}, after={partial_freelist}"
    );

    reclaim_incremental_pages(&connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
    let reclaimed_freelist = query_pragma_i64(&connection, "freelist_count");
    let reclaimed_page_count = query_pragma_i64(&connection, "page_count");
    assert!(
        reclaimed_freelist < partial_freelist,
        "reclaim_incremental_pages should reduce remaining freelist_count: before={partial_freelist}, after={reclaimed_freelist}"
    );
    assert!(
        reclaimed_page_count < initial_page_count,
        "reclaim_incremental_pages should reduce page_count: before={initial_page_count}, after={reclaimed_page_count}"
    );
}

#[test]
fn reclaim_incremental_pages_is_best_effort_without_panicking_when_pragma_errors() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("BEGIN IMMEDIATE; CREATE TABLE tx_lock_test (id INTEGER PRIMARY KEY);")
        .expect("start active write transaction");

    // 活跃事务内运行 incremental_vacuum 会触发 SQLite 错误，best-effort helper 不得 panic。
    reclaim_incremental_pages(&connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
    connection.execute_batch("ROLLBACK;").expect("rollback");
}
