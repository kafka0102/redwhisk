use std::fs;
use std::path::Path;
use std::sync::{mpsc, Arc, Barrier, RwLock};
use std::time::Duration;

use rusqlite::params;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::{
    invalidate_data_dir_pool, open_initialized, pool_epoch_test_lock, pool_invalidation_epoch,
    pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig, DATABASE_FILE_NAME,
};
use crate::features::agent_session::commands::open_initialized_agent_session_database;
use crate::features::agent_session::workspace_commands::open_workspace_database;
use crate::features::agent_session::AgentSessionService;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::errors::{CommandError, CommandErrorCode};

fn create_freelist_bloat(data_dir: &Path) -> (i64, i64) {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .expect("open initialized db for bloat");
    let padding = "p".repeat(4096);
    {
        let tx = database
            .connection
            .unchecked_transaction()
            .expect("begin insert tx");
        for id in 1..=120 {
            let name = format!("bloat-{id}");
            let repo_path = format!("/tmp/bloat-{id}-{padding}");
            tx.execute(
                "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
                 VALUES (?1, ?2, 1, 1)",
                params![name, repo_path],
            )
            .expect("insert bloat project");
        }
        tx.commit().expect("commit bloat inserts");
    }
    database
        .connection
        .execute("DELETE FROM projects WHERE name LIKE 'bloat-%'", [])
        .expect("delete bloat projects");

    let freelist_count: i64 = database
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("query freelist_count");
    let page_count: i64 = database
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("query page_count");
    assert!(freelist_count > 0, "expected non-zero freelist_count");
    (freelist_count, page_count)
}

fn query_freelist_and_pages(data_dir: &Path) -> (i64, i64) {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .expect("reopen db for pragma check");
    let freelist_count: i64 = database
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("query freelist_count");
    let page_count: i64 = database
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("query page_count");
    (freelist_count, page_count)
}

#[test]
fn same_instance_second_initialize_hits_cache_without_reclaiming_freelist() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let mut service = LocalDataService::new();

    let first_status = service
        .initialize(temp_dir.path())
        .expect("first initialize");
    assert!(first_status.database_exists);
    assert!(service.is_initialized(temp_dir.path()));

    let (freelist_before, page_count_before) = create_freelist_bloat(temp_dir.path());

    let second_status = service
        .initialize(temp_dir.path())
        .expect("second initialize");
    assert_eq!(second_status, first_status);

    let (freelist_after, page_count_after) = query_freelist_and_pages(temp_dir.path());
    assert_eq!(
        freelist_after, freelist_before,
        "cached second initialize on same LocalDataService instance must not run incremental_vacuum"
    );
    assert_eq!(page_count_after, page_count_before);
}

#[test]
fn deleted_database_invalidates_cache_and_rebuilds_on_next_initialize() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let mut service = LocalDataService::new();

    let first_status = service
        .initialize(temp_dir.path())
        .expect("first initialize");
    assert!(first_status.database_exists);
    assert!(service.is_initialized(temp_dir.path()));

    let db_path = temp_dir.path().join(DATABASE_FILE_NAME);
    fs::remove_file(&db_path).expect("remove sqlite database");
    for suffix in ["-wal", "-shm"] {
        let sidecar = temp_dir
            .path()
            .join(format!("{DATABASE_FILE_NAME}{suffix}"));
        if sidecar.exists() {
            let _ = fs::remove_file(sidecar);
        }
    }
    assert!(!db_path.exists());
    assert!(!service.is_initialized(temp_dir.path()));

    let rebuilt_status = service
        .initialize(temp_dir.path())
        .expect("reinitialize after deleting database");
    assert!(rebuilt_status.database_exists);
    assert!(service.is_initialized(temp_dir.path()));
    assert_eq!(rebuilt_status.current_version, first_status.current_version);
    assert!(db_path.exists());

    let reopened = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("reopen rebuilt database");
    let count: i64 = reopened
        .connection
        .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
        .expect("projects table must be migrated after rebuild");
    assert_eq!(count, 0);
}

#[test]
fn initialize_does_not_reclaim_freelist_until_explicit_background_reclaim() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let mut first_service = LocalDataService::new();
    first_service
        .initialize(temp_dir.path())
        .expect("first instance initialize");

    let (freelist_before, page_count_before) = create_freelist_bloat(temp_dir.path());

    let mut second_service = LocalDataService::new();
    second_service
        .initialize(temp_dir.path())
        .expect("second independent instance initialize");

    let (freelist_after_init, page_count_after_init) = query_freelist_and_pages(temp_dir.path());
    assert_eq!(
        freelist_after_init, freelist_before,
        "LocalDataService::initialize must not run synchronous incremental_vacuum: before={freelist_before}, after={freelist_after_init}"
    );
    assert_eq!(page_count_after_init, page_count_before);

    LocalDataService::reclaim_incremental_pages_in_data_dir(temp_dir.path());

    let (freelist_after_reclaim, page_count_after_reclaim) =
        query_freelist_and_pages(temp_dir.path());
    assert!(
        freelist_after_reclaim < freelist_before,
        "reclaim_incremental_pages_in_data_dir must reclaim freelist pages: before={freelist_before}, after={freelist_after_reclaim}"
    );
    assert!(page_count_after_reclaim < page_count_before);
}

#[test]
fn reclaim_incremental_pages_in_data_dir_skips_missing_database_without_creating_it() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join(DATABASE_FILE_NAME);
    assert!(!db_path.exists());

    LocalDataService::reclaim_incremental_pages_in_data_dir(temp_dir.path());

    assert!(!db_path.exists());
}

#[test]
fn initialize_shared_local_data_uses_cache_and_maps_poisoned_lock() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let shared = Arc::new(RwLock::new(LocalDataService::new()));
    let lock_error = || {
        CommandError::new(
            CommandErrorCode::LocalDataInitializationFailed,
            "Local data initialization failed.",
        )
    };

    let first = initialize_shared_local_data(&shared, temp_dir.path(), lock_error)
        .expect("first shared initialize");
    assert!(!first.applied_versions.is_empty());

    let second = initialize_shared_local_data(&shared, temp_dir.path(), lock_error)
        .expect("second shared initialize should hit cache");
    assert_eq!(second, first);

    // 读锁内 panic 不应毒化 RwLock。
    let read_panic = Arc::new(RwLock::new(LocalDataService::new()));
    let read_panic_clone = Arc::clone(&read_panic);
    let _ = std::thread::spawn(move || {
        let _guard = read_panic_clone.read().expect("read lock before panic");
        panic!("intentional read panic");
    })
    .join();
    assert!(
        initialize_shared_local_data(&read_panic, temp_dir.path(), lock_error).is_ok(),
        "panic while holding read lock must not poison RwLock"
    );

    let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
    let poisoned_clone = Arc::clone(&poisoned);
    let _ = std::thread::spawn(move || {
        let _guard = poisoned_clone.write().expect("write lock to poison");
        panic!("intentional poison");
    })
    .join();

    let err = initialize_shared_local_data(&poisoned, temp_dir.path(), lock_error)
        .expect_err("poisoned lock should return lock_error");
    assert_eq!(err.code, CommandErrorCode::LocalDataInitializationFailed);
    assert_eq!(err.message, "Local data initialization failed.");
    assert!(
        initialize_shared_local_data(&shared, temp_dir.path(), lock_error).is_ok(),
        "healthy instance must remain isolated from poisoned RwLock"
    );
}

#[test]
fn initialize_shared_local_data_fast_path_skips_exists_and_rebuilds_on_epoch_change() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let lock_error = || {
        CommandError::new(
            CommandErrorCode::LocalDataInitializationFailed,
            "Local data initialization failed.",
        )
    };
    let mut observed_clean_window = false;
    for _ in 0..16 {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let shared = Arc::new(RwLock::new(LocalDataService::new()));
        let first = initialize_shared_local_data(&shared, temp_dir.path(), lock_error)
            .expect("first initialize");
        let epoch_after_init = pool_invalidation_epoch();

        let db_path = temp_dir.path().join(DATABASE_FILE_NAME);
        fs::remove_file(&db_path).expect("remove sqlite database");
        for suffix in ["-wal", "-shm"] {
            let sidecar = temp_dir
                .path()
                .join(format!("{DATABASE_FILE_NAME}{suffix}"));
            if sidecar.exists() {
                let _ = fs::remove_file(sidecar);
            }
        }
        assert!(!db_path.exists());

        let held_read = shared.read().expect("hold external read lock");
        let (tx, rx) = mpsc::channel();
        let shared_clone = Arc::clone(&shared);
        let dir = temp_dir.path().to_path_buf();
        let handle = std::thread::spawn(move || {
            let _ = tx.send(initialize_shared_local_data(
                &shared_clone,
                &dir,
                lock_error,
            ));
        });
        let fast_res = rx.recv_timeout(Duration::from_millis(500));
        let epoch_unchanged = pool_invalidation_epoch() == epoch_after_init;
        drop(held_read);
        handle.join().expect("fast-path thread should finish");
        if !epoch_unchanged {
            continue;
        }
        observed_clean_window = true;
        let hit = fast_res
            .expect("fast path must complete under read lock without write lock")
            .expect("fast path initialize");
        assert_eq!(hit, first);
        assert!(
            !db_path.exists(),
            "steady-state fast path must not stat Path::exists() or rebuild while epoch is unchanged"
        );

        invalidate_data_dir_pool(temp_dir.path());
        assert!(pool_invalidation_epoch() > epoch_after_init);
        let rebuilt = initialize_shared_local_data(&shared, temp_dir.path(), lock_error)
            .expect("initialize after epoch invalidation must rebuild");
        assert!(rebuilt.database_exists);
        assert_eq!(rebuilt.current_version, first.current_version);
        assert!(db_path.exists());
        let reopened = DatabaseConfig::new(temp_dir.path())
            .open()
            .expect("reopen rebuilt db");
        let count: i64 = reopened
            .connection
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .expect("projects table must exist after rebuild");
        assert_eq!(count, 0);
        break;
    }
    assert!(
        observed_clean_window,
        "expected an uncontended epoch window to verify fast path"
    );
}

#[test]
fn initialize_shared_local_data_allows_concurrent_readers_without_blocking() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let lock_error = || {
        CommandError::new(
            CommandErrorCode::LocalDataInitializationFailed,
            "Local data initialization failed.",
        )
    };
    let mut observed_clean_window = false;
    for _ in 0..16 {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let shared = Arc::new(RwLock::new(LocalDataService::new()));
        let first = initialize_shared_local_data(&shared, temp_dir.path(), lock_error)
            .expect("first initialize");
        let epoch_after_init = pool_invalidation_epoch();

        let held_read = shared.read().expect("hold external read lock");
        let barrier = Arc::new(Barrier::new(2));
        let (tx, rx) = mpsc::channel();
        let mut handles = Vec::new();
        for _ in 0..2 {
            let shared_clone = Arc::clone(&shared);
            let barrier_clone = Arc::clone(&barrier);
            let dir = temp_dir.path().to_path_buf();
            let tx_clone = tx.clone();
            handles.push(std::thread::spawn(move || {
                barrier_clone.wait();
                let res = initialize_shared_local_data(&shared_clone, &dir, lock_error);
                let _ = tx_clone.send(res);
            }));
        }
        drop(tx);

        let r1 = rx.recv_timeout(Duration::from_millis(500));
        let r2 = rx.recv_timeout(Duration::from_millis(500));
        let epoch_unchanged = pool_invalidation_epoch() == epoch_after_init;
        drop(held_read);
        for handle in handles {
            handle.join().expect("reader thread should finish cleanly");
        }
        if !epoch_unchanged {
            continue;
        }
        observed_clean_window = true;
        let s1 = r1
            .expect("reader 1 must not block on write lock")
            .expect("reader 1 ok");
        let s2 = r2
            .expect("reader 2 must not block on write lock")
            .expect("reader 2 ok");
        assert_eq!(s1, first);
        assert_eq!(s2, first);
        break;
    }
    assert!(
        observed_clean_window,
        "expected an uncontended epoch window for concurrent readers"
    );
}

#[test]
fn reclaim_incremental_pages_in_data_dir_uses_connection_pool() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let mut service = LocalDataService::new();
    service
        .initialize(temp_dir.path())
        .expect("initialize data dir");
    let config = DatabaseConfig::new(temp_dir.path());
    drop(open_initialized(&config).expect("warm pooled connection"));
    reset_pool_stats_for_dir(temp_dir.path());

    LocalDataService::reclaim_incremental_pages_in_data_dir(temp_dir.path());

    let stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        stats.pool_hits, 1,
        "reclaim_incremental_pages_in_data_dir must borrow from open_initialized pool"
    );
    assert_eq!(stats.cold_opens, 0);
}

#[test]
fn initialized_database_open_helpers_read_write_without_rerunning_migrations() {
    let uninit_dir = tempfile::tempdir().expect("uninit temp dir");
    let uninit_agent_db =
        open_initialized_agent_session_database(uninit_dir.path()).expect("open uninit agent db");
    let missing_table = uninit_agent_db
        .connection
        .query_row("SELECT COUNT(*) FROM projects", [], |row| {
            row.get::<_, i64>(0)
        })
        .expect_err("open_initialized_agent_session_database must not run migrations");
    assert!(missing_table.to_string().contains("no such table"));

    let uninit_ws_dir = tempfile::tempdir().expect("uninit ws dir");
    let uninit_ws_db =
        open_workspace_database(uninit_ws_dir.path()).expect("open uninit workspace db");
    let missing_ws_table = uninit_ws_db
        .connection
        .query_row("SELECT COUNT(*) FROM projects", [], |row| {
            row.get::<_, i64>(0)
        })
        .expect_err("open_workspace_database must not run migrations");
    assert!(missing_ws_table.to_string().contains("no such table"));

    let init_dir = tempfile::tempdir().expect("init temp dir");
    let mut local_data = LocalDataService::new();
    assert!(!local_data.is_initialized(init_dir.path()));
    local_data
        .initialize(init_dir.path())
        .expect("initialize dir");
    assert!(local_data.is_initialized(init_dir.path()));

    let agent_db = open_initialized_agent_session_database(init_dir.path())
        .expect("open initialized agent db");
    agent_db
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (7, 'PerfRepo', '/tmp/perf-repo', 100, 100)",
            [],
        )
        .expect("insert project via initialized agent db");

    let ws_db = open_workspace_database(init_dir.path()).expect("open initialized workspace db");
    let name: String = ws_db
        .connection
        .query_row("SELECT name FROM projects WHERE id = 7", [], |row| {
            row.get(0)
        })
        .expect("read project via initialized workspace db");
    assert_eq!(name, "PerfRepo");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let scoped = AgentSessionService::list_agent_sessions_for_scope_in_initialized_data_dir(
        init_dir.path(),
        Some(7),
        None,
        &pty,
        &registry,
    )
    .expect("list scoped sessions on initialized dir");
    assert!(scoped.response.sessions.is_empty());

    let monitored = AgentSessionService::list_monitored_agent_sessions_in_initialized_data_dir(
        init_dir.path(),
        &pty,
        &registry,
    )
    .expect("list monitored sessions on initialized dir");
    assert!(monitored.sessions.is_empty());
}
