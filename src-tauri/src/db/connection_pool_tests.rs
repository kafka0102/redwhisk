use std::fs;
use std::path::Path;
use std::sync::{Arc, Barrier, RwLock};
use std::thread;

use super::{
    invalidate_data_dir_pool, is_data_dir_initialized, mark_data_dir_initialized, open_initialized,
    pool_epoch_test_lock, pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig,
    DATABASE_FILE_NAME, MAX_IDLE_PER_BUCKET, MAX_POOL_BUCKETS,
};
use crate::db::migrations::MigrationRunner;
use crate::local_data_service::LocalDataService;

pub(super) static POOL_CAPACITY_GUARD: RwLock<()> = RwLock::new(());

pub(super) fn init_and_reset(dir: &Path) -> DatabaseConfig {
    LocalDataService::new()
        .initialize(dir)
        .expect("initialize data dir");
    reset_pool_stats_for_dir(dir);
    DatabaseConfig::new(dir)
}

fn stats_tuple(dir: &Path) -> (usize, usize, usize, usize) {
    let s: super::PoolDirStats = pool_stats_for_dir(dir);
    (s.cold_opens, s.pool_hits, s.returns, s.discarded)
}

fn remove_sqlite_artifacts(dir: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let target = dir.join(format!("{DATABASE_FILE_NAME}{suffix}"));
        if target.exists() {
            fs::remove_file(target).expect("remove sqlite artifact");
        }
    }
}

fn insert_project(conn: &rusqlite::Connection, id: i64, name: &str) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (?1, ?2, '/tmp/repo', 100, 100)",
        rusqlite::params![id, name],
    )
    .expect("insert project row");
}

fn query_project_name(conn: &rusqlite::Connection, id: i64) -> String {
    conn.query_row("SELECT name FROM projects WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .expect("query project name")
}

pub(super) fn replace_db_file(target_dir: &Path, project_name: &str) {
    let staging_dir = tempfile::tempdir().expect("staging dir");
    let staging_cfg = DatabaseConfig::new(staging_dir.path());
    {
        let db = staging_cfg.open().expect("open staging");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate staging");
        insert_project(&db.connection, 1, project_name);
    }
    remove_sqlite_artifacts(target_dir);
    fs::rename(staging_cfg.path(), DatabaseConfig::new(target_dir).path())
        .expect("replace sqlite file");
}

#[test]
fn reuses_pooled_connection_and_preserves_session_state_for_initialized_dir() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());
    assert!(is_data_dir_initialized(temp_dir.path()));

    {
        let db1 = open_initialized(&config).expect("first open_initialized");
        db1.connection
            .execute_batch(
                "CREATE TEMP TABLE _pool_probe (v INTEGER); INSERT INTO _pool_probe VALUES (42);",
            )
            .expect("create temp probe table");
    }
    assert_eq!(stats_tuple(temp_dir.path()), (1, 0, 1, 0));

    let read_probe = |db: &super::PooledDatabase| {
        db.connection
            .query_row("SELECT v FROM _pool_probe", [], |r| r.get::<_, i64>(0))
            .expect("probe")
    };
    assert_eq!(read_probe(&open_initialized(&config).expect("2nd")), 42);
    let db3 = config
        .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
        .expect("open_or_migrate_with should hit pool");
    assert_eq!(read_probe(&db3), 42);
    drop(db3);
    assert_eq!(stats_tuple(temp_dir.path()), (1, 2, 3, 0));
}

#[test]
fn concurrent_borrows_do_not_block_and_enforce_idle_capacity() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());

    let db_seed = open_initialized(&config).expect("seed open");
    insert_project(&db_seed.connection, 1, "Concurrent");
    drop(db_seed);
    reset_pool_stats_for_dir(temp_dir.path());

    let barrier = Arc::new(Barrier::new(2));
    let worker_barrier = Arc::clone(&barrier);
    let worker_dir = temp_dir.path().to_path_buf();
    let handle = thread::spawn(move || {
        let worker_db = open_initialized(&DatabaseConfig::new(worker_dir)).expect("worker borrow");
        worker_barrier.wait();
        assert_eq!(query_project_name(&worker_db.connection, 1), "Concurrent");
        worker_barrier.wait();
    });

    barrier.wait();
    let main_db = open_initialized(&config).expect("concurrent main borrow must not block");
    assert_eq!(query_project_name(&main_db.connection, 1), "Concurrent");
    barrier.wait();
    drop(main_db);
    handle.join().expect("join worker");
    assert_eq!(stats_tuple(temp_dir.path()), (1, 1, 2, 0));

    reset_pool_stats_for_dir(temp_dir.path());
    let mut borrowed = Vec::with_capacity(MAX_IDLE_PER_BUCKET + 1);
    for _ in 0..=MAX_IDLE_PER_BUCKET {
        borrowed.push(open_initialized(&config).expect("borrow capacity test"));
    }
    drop(borrowed);
    let cap_stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(cap_stats.returns, MAX_IDLE_PER_BUCKET);
    assert_eq!(cap_stats.discarded, 1);
}

#[test]
fn isolates_connection_pools_across_distinct_directories_and_canonical_paths() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let dir_a = tempfile::tempdir().expect("dir a");
    let dir_b = tempfile::tempdir().expect("dir b");
    let cfg_a = init_and_reset(dir_a.path());
    let cfg_b = init_and_reset(dir_b.path());

    insert_project(&open_initialized(&cfg_a).expect("a").connection, 1, "Alpha");
    insert_project(&open_initialized(&cfg_b).expect("b").connection, 1, "Beta");

    let db_a_dot =
        open_initialized(&DatabaseConfig::new(dir_a.path().join("."))).expect("canonicalized a");
    assert_eq!(query_project_name(&db_a_dot.connection, 1), "Alpha");
    drop(db_a_dot);

    invalidate_data_dir_pool(dir_a.path());

    let db_b_hit = open_initialized(&cfg_b).expect("dir b pool unaffected");
    assert_eq!(query_project_name(&db_b_hit.connection, 1), "Beta");
    drop(db_b_hit);
    assert_eq!(pool_stats_for_dir(dir_a.path()).pool_hits, 1);
    assert_eq!(pool_stats_for_dir(dir_b.path()).pool_hits, 1);

    // 不存在目录走 canonicalize 失败回退分支，确保回退保留完整原路径且不同缺失路径不碰撞
    let base = fs::canonicalize(dir_a.path()).expect("canonical base");
    let (missing_a, missing_b) = (base.join("missing-a"), base.join("missing-b"));
    drop(open_initialized(&DatabaseConfig::new(&missing_a)).expect("open missing_a"));
    fs::remove_dir_all(&missing_a).expect("remove missing_a");
    assert_eq!(stats_tuple(&missing_a), (1, 0, 0, 1));
    assert_eq!(stats_tuple(&missing_b), (0, 0, 0, 0));
    assert!(!is_data_dir_initialized(&missing_a));
    mark_data_dir_initialized(&missing_a);
    invalidate_data_dir_pool(&missing_a);
}

#[test]
fn invalidates_pool_when_database_file_is_deleted_and_recreated() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());
    insert_project(
        &open_initialized(&config).expect("v1").connection,
        1,
        "Version1",
    );
    assert_eq!(pool_stats_for_dir(temp_dir.path()).returns, 1);

    replace_db_file(temp_dir.path(), "Version2");
    let db_after_replace = open_initialized(&config).expect("open after replace");
    assert_eq!(
        query_project_name(&db_after_replace.connection, 1),
        "Version2"
    );
    assert_eq!(stats_tuple(temp_dir.path()), (2, 0, 1, 1));
    drop(db_after_replace);

    init_and_reset(temp_dir.path());
    drop(open_initialized(&config).expect("warm idle"));
    remove_sqlite_artifacts(temp_dir.path());
    drop(open_initialized(&config).expect("open after delete"));
    assert_eq!(pool_stats_for_dir(temp_dir.path()).discarded, 2);

    // 隔离测试 Drop 三条失效门控：1) 改磁盘文件 2) 删桶 3) 桶保留但 init_id 失效
    for case in ["disk_replace", "invalidate_only", "stale_init_id"] {
        init_and_reset(temp_dir.path());
        let held = open_initialized(&config).expect("borrow before gate");
        match case {
            "disk_replace" => replace_db_file(temp_dir.path(), "Version3"),
            "invalidate_only" => invalidate_data_dir_pool(temp_dir.path()),
            _ => {
                let bak = temp_dir.path().join("bak.sqlite3");
                fs::rename(config.path(), &bak).expect("move db away");
                mark_data_dir_initialized(temp_dir.path());
                fs::rename(&bak, config.path()).expect("restore db");
            }
        }
        drop(held);
        let st = pool_stats_for_dir(temp_dir.path());
        if case == "disk_replace" {
            // Drop 不再执行额外 metadata；外部换库在下一次借用时检测到并清桶丢弃。
            assert_eq!((st.returns, st.discarded), (1, 0), "{case}");
            let reopened = open_initialized(&config).expect("detect replaced db on borrow");
            assert_eq!(query_project_name(&reopened.connection, 1), "Version3");
            let after_borrow = pool_stats_for_dir(temp_dir.path());
            assert_eq!(after_borrow.pool_hits, 0, "{case}");
            assert!(after_borrow.discarded >= 1, "{case}");
        } else {
            assert_eq!((st.returns, st.discarded), (0, 1), "{case}");
        }
    }
    mark_data_dir_initialized(temp_dir.path());
    drop(open_initialized(&config).expect("reopen after stale drop"));
    assert_eq!(stats_tuple(temp_dir.path()), (2, 0, 1, 1));
}

#[test]
fn discards_connection_with_uncommitted_transaction_on_drop() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());

    {
        let dirty_db = open_initialized(&config).expect("open dirty db");
        dirty_db
            .connection
            .execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (99, 'DirtyUncommitted', '/tmp/dirty', 1, 1);",
            )
            .expect("begin uncommitted tx");
        assert!(!dirty_db.connection.is_autocommit());
    }
    assert_eq!(stats_tuple(temp_dir.path()), (1, 0, 0, 1));

    let clean_db = open_initialized(&config).expect("reopen clean db");
    assert!(clean_db.connection.is_autocommit());
    let count: i64 = clean_db
        .connection
        .query_row("SELECT COUNT(*) FROM projects WHERE id = 99", [], |r| {
            r.get(0)
        })
        .expect("query uncommitted row");
    assert_eq!(count, 0);
    assert_eq!(pool_stats_for_dir(temp_dir.path()).cold_opens, 2);
}

#[test]
fn isolates_uninitialized_directories_from_pool_and_migrations() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("uninit temp dir");
    let config = DatabaseConfig::new(temp_dir.path());
    reset_pool_stats_for_dir(temp_dir.path());
    assert!(!is_data_dir_initialized(temp_dir.path()));

    {
        let uninit_db = open_initialized(&config).expect("open_initialized on uninitialized dir");
        let err = uninit_db
            .connection
            .query_row("SELECT COUNT(*) FROM projects", [], |r| r.get::<_, i64>(0))
            .expect_err("must not run migrations");
        assert!(err.to_string().contains("no such table"));
        let journal: String = uninit_db
            .connection
            .query_row("PRAGMA journal_mode;", [], |r| r.get(0))
            .expect("journal");
        let auto_vacuum: i64 = uninit_db
            .connection
            .query_row("PRAGMA auto_vacuum;", [], |r| r.get(0))
            .expect("auto_vacuum");
        assert_ne!(journal, "wal");
        assert_eq!(auto_vacuum, 0);
    }
    assert_eq!(stats_tuple(temp_dir.path()), (1, 0, 0, 1));

    drop(open_initialized(&config).expect("second open_initialized on uninit"));
    assert_eq!(pool_stats_for_dir(temp_dir.path()).pool_hits, 0);

    reset_pool_stats_for_dir(temp_dir.path());
    {
        let migrated = config
            .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
            .expect("migrate via open_or_migrate_with");
        insert_project(&migrated.connection, 5, "Migrated");
    }
    assert!(is_data_dir_initialized(temp_dir.path()));

    let pooled = open_initialized(&config).expect("open_initialized after migration");
    assert_eq!(query_project_name(&pooled.connection, 5), "Migrated");
    assert_eq!(pool_stats_for_dir(temp_dir.path()).pool_hits, 1);

    let map_open_err = |dir: &Path| {
        DatabaseConfig::new(dir)
            .open_or_migrate_with(|e| format!("db:{e}"), |m| format!("mig:{m}"))
            .err()
            .expect("open_or_migrate_with must fail")
    };
    let file_as_dir = temp_dir.path().join("not-a-dir");
    fs::write(&file_as_dir, b"x").expect("write file");
    assert!(map_open_err(&file_as_dir).starts_with("db:"));
    assert!(!is_data_dir_initialized(&file_as_dir));

    let bad_mig_dir = temp_dir.path().join("bad-mig");
    DatabaseConfig::new(&bad_mig_dir)
        .open()
        .expect("open raw db")
        .connection
        .execute_batch("CREATE TABLE schema_migrations (wrong INTEGER);")
        .expect("seed invalid schema_migrations");
    assert!(map_open_err(&bad_mig_dir).starts_with("mig:"));
    assert!(!is_data_dir_initialized(&bad_mig_dir));
}

#[test]
fn evicts_least_recently_used_bucket_only_when_adding_beyond_max_pool_buckets() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = POOL_CAPACITY_GUARD.write().expect("write guard");
    let root = tempfile::tempdir().expect("buckets root");
    let dirs: Vec<_> = (0..=MAX_POOL_BUCKETS)
        .map(|i| root.path().join(format!("bucket-{i}")))
        .collect();
    for dir in &dirs[..MAX_POOL_BUCKETS] {
        let cfg = init_and_reset(dir);
        drop(open_initialized(&cfg).expect("warm bucket"));
    }

    // 32 桶满时刷新非最小 seq 桶 dirs[1]，不得淘汰最久未访问桶 dirs[0]
    mark_data_dir_initialized(&dirs[1]);
    assert!(is_data_dir_initialized(&dirs[0]));
    reset_pool_stats_for_dir(&dirs[0]);
    drop(open_initialized(&DatabaseConfig::new(&dirs[0])).expect("dirs[0] still warm"));
    assert_eq!(pool_stats_for_dir(&dirs[0]).pool_hits, 1);

    // 此时最久未访问桶为 dirs[2]；插入第 33 个桶应淘汰 dirs[2]
    init_and_reset(&dirs[MAX_POOL_BUCKETS]);
    assert!(!is_data_dir_initialized(&dirs[2]));
    assert!(is_data_dir_initialized(&dirs[0]));
    assert!(is_data_dir_initialized(&dirs[1]));

    dirs.iter().for_each(|d| invalidate_data_dir_pool(d));
}
