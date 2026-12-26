use std::fs;

use rusqlite::Connection;
use tempfile::TempDir;

use super::open_eval_db;
use crate::db::connection::{pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig};
use crate::local_data_service::LocalDataService;

fn has_schema_migrations_table(data_dir: &std::path::Path) -> bool {
    let db_path = DatabaseConfig::new(data_dir).path();
    if !db_path.exists() {
        return false;
    }
    let conn = Connection::open(db_path).expect("inspect sqlite file");
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get(0),
        )
        .expect("query sqlite_master");
    count > 0
}

#[test]
fn open_eval_db_reuses_pool_for_initialized_dir() {
    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize local data");
    reset_pool_stats_for_dir(dir.path());

    let first = open_eval_db(dir.path()).expect("first pooled open");
    drop(first);
    let after_first = pool_stats_for_dir(dir.path());
    assert_eq!(
        after_first.cold_opens, 1,
        "first open should cold open once"
    );
    assert_eq!(after_first.returns, 1, "first open should return to pool");

    let second = open_eval_db(dir.path()).expect("second pooled open");
    drop(second);
    let after_second = pool_stats_for_dir(dir.path());
    assert_eq!(
        after_second.cold_opens, after_first.cold_opens,
        "second open must not cold open again"
    );
    assert!(
        after_second.pool_hits > 0,
        "second open must hit connection pool"
    );
}

#[test]
fn open_eval_db_does_not_run_migrations_for_uninitialized_dir() {
    let dir = TempDir::new().expect("temp dir");
    let db = open_eval_db(dir.path()).expect("open uninitialized dir without migration");
    drop(db);

    assert!(
        !has_schema_migrations_table(dir.path()),
        "open_eval_db must not rerun migrations on an uninitialized directory"
    );
}

#[test]
fn open_eval_db_returns_err_when_data_dir_is_a_file() {
    let dir = TempDir::new().expect("temp dir");
    let file_path = dir.path().join("not-a-directory");
    fs::write(&file_path, b"blocking file").expect("write blocking file");

    let err = open_eval_db(&file_path)
        .map(|_| ())
        .expect_err("non-directory path must fail");
    assert!(!err.message.is_empty());
}
