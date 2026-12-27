use std::fs;

use super::connection_pool_tests::{init_and_reset, replace_db_file, POOL_CAPACITY_GUARD};
use super::{
    invalidate_data_dir_pool, is_data_dir_initialized, open_initialized, open_initialized_fresh,
    pool_epoch_test_lock, pool_invalidation_epoch, pool_stats_for_dir, reset_pool_stats_for_dir,
    DatabaseConfig, MAX_IDLE_PER_BUCKET, MAX_POOL_BUCKETS,
};

fn query_project_name(conn: &rusqlite::Connection, id: i64) -> String {
    conn.query_row("SELECT name FROM projects WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .expect("query project name")
}

#[test]
fn steady_state_open_and_drop_skip_canonicalize_and_drop_metadata() {
    assert_eq!(MAX_IDLE_PER_BUCKET, 16);
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());

    // 池空冷开：0 次 canonicalize，1 次 metadata，Drop 0 次 metadata。
    let db1 = open_initialized(&config).expect("cold open");
    assert_eq!(pool_stats_for_dir(temp_dir.path()).canonicalize_calls, 0);
    assert_eq!(pool_stats_for_dir(temp_dir.path()).metadata_calls, 1);
    drop(db1);
    let after_first = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        (
            after_first.cold_opens,
            after_first.pool_hits,
            after_first.returns,
            after_first.canonicalize_calls,
            after_first.metadata_calls,
        ),
        (1, 0, 1, 0, 1)
    );

    // 稳态热命中：仍然 0 次 canonicalize，仅借用 1 次 metadata，Drop 不增加。
    let db2 = open_initialized(&config).expect("warm hit");
    assert_eq!(pool_stats_for_dir(temp_dir.path()).metadata_calls, 2);
    // 池空并发冷开：在 db2 仍被持有时再借一次，不应重复 canonicalize 或 metadata。
    let db3 = open_initialized(&config).expect("empty idle cold open");
    drop(db3);
    drop(db2);
    let after_concurrent = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        (
            after_concurrent.cold_opens,
            after_concurrent.pool_hits,
            after_concurrent.returns,
            after_concurrent.canonicalize_calls,
            after_concurrent.metadata_calls,
        ),
        (2, 1, 3, 0, 3)
    );
    // 重复读取统计本身不得污染调用计数。
    let repeated = pool_stats_for_dir(temp_dir.path());
    assert_eq!(repeated.canonicalize_calls, 0);
    assert_eq!(repeated.metadata_calls, 3);
}

#[test]
fn open_or_migrate_with_uses_single_pool_lookup_and_handles_replaced_db() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());
    drop(open_initialized(&config).expect("warm idle"));
    reset_pool_stats_for_dir(temp_dir.path());

    // 命中空闲连接：单次查池（0 canonicalize、1 metadata）。
    let hit = config
        .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
        .expect("pool hit via open_or_migrate_with");
    drop(hit);
    let hit_stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        (
            hit_stats.cold_opens,
            hit_stats.pool_hits,
            hit_stats.returns,
            hit_stats.canonicalize_calls,
            hit_stats.metadata_calls,
        ),
        (0, 1, 1, 0, 1)
    );

    // 已初始化但池空：仍走单次查池冷开轻量连接。
    reset_pool_stats_for_dir(temp_dir.path());
    let held = open_initialized(&config).expect("drain idle");
    let second = config
        .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
        .expect("cold open via open_or_migrate_with");
    drop(second);
    drop(held);
    let empty_stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        (
            empty_stats.cold_opens,
            empty_stats.pool_hits,
            empty_stats.returns,
            empty_stats.canonicalize_calls,
            empty_stats.metadata_calls,
        ),
        (1, 1, 2, 0, 2)
    );

    // 外部换库后 open_or_migrate_with 必须检测到替换、丢弃过期空闲连接并读到新库。
    replace_db_file(temp_dir.path(), "ReplacedViaOpenOrMigrate");
    reset_pool_stats_for_dir(temp_dir.path());
    let epoch_before = pool_invalidation_epoch();
    let migrated = config
        .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
        .expect("reopen replaced db");
    assert_eq!(
        query_project_name(&migrated.connection, 1),
        "ReplacedViaOpenOrMigrate"
    );
    assert!(pool_invalidation_epoch() > epoch_before);
    let replaced_stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(replaced_stats.pool_hits, 0);
    assert_eq!(replaced_stats.discarded, 2);
}

#[test]
fn missing_dir_is_not_cached_and_canonical_cache_is_bounded() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _guard = POOL_CAPACITY_GUARD.write().expect("write guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let base = fs::canonicalize(temp_dir.path()).expect("canonical base");

    // 缺失目录 canonicalize 失败后绝不写入缓存，重复查询每次均会触发 canonicalize。
    let missing = base.join("does-not-exist");
    assert!(!is_data_dir_initialized(&missing));
    assert!(!is_data_dir_initialized(&missing));
    assert!(
        super::connection_pool::try_open_initialized(&DatabaseConfig::new(&missing))
            .expect("try_open missing")
            .is_none()
    );
    assert_eq!(pool_stats_for_dir(&missing).canonicalize_calls, 3);

    // 超过 MAX_CANONICAL_CACHE（128）后须清空或淘汰旧条目，防止内存无限增长。
    let dirs: Vec<_> = (0..=128)
        .map(|i| {
            let dir = base.join(format!("canon-{i}"));
            fs::create_dir(&dir).expect("create canon dir");
            dir
        })
        .collect();
    assert!(!is_data_dir_initialized(&dirs[0]));
    reset_pool_stats_for_dir(&dirs[0]);
    assert!(!is_data_dir_initialized(&dirs[0]));
    assert_eq!(pool_stats_for_dir(&dirs[0]).canonicalize_calls, 0);

    for dir in &dirs[1..] {
        assert!(!is_data_dir_initialized(dir));
    }
    assert!(!is_data_dir_initialized(&dirs[0]));
    assert_eq!(pool_stats_for_dir(&dirs[0]).canonicalize_calls, 1);

    for dir in &dirs {
        invalidate_data_dir_pool(dir);
    }
}

#[test]
fn invalidation_mismatch_and_lru_eviction_bump_epoch_and_clear_cache() {
    let _epoch_guard = pool_epoch_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _guard = POOL_CAPACITY_GUARD.write().expect("write guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());
    let sub = temp_dir.path().join("alias-sub");
    fs::create_dir(&sub).expect("create alias subdir");
    let alias = sub.join("..");
    assert_ne!(alias.as_path(), temp_dir.path());
    assert!(is_data_dir_initialized(&alias));

    // Case A：invalidate_data_dir_pool 递增 epoch 并清理原路径与别名缓存。
    let epoch_before = pool_invalidation_epoch();
    invalidate_data_dir_pool(temp_dir.path());
    assert!(pool_invalidation_epoch() > epoch_before);
    reset_pool_stats_for_dir(temp_dir.path());
    assert!(!is_data_dir_initialized(temp_dir.path()));
    assert_eq!(pool_stats_for_dir(temp_dir.path()).canonicalize_calls, 1);
    assert!(!is_data_dir_initialized(&alias));
    assert_eq!(pool_stats_for_dir(temp_dir.path()).canonicalize_calls, 2);

    // Case B：即使目录未入池，显式 invalidate_data_dir_pool 仍须递增 epoch。
    let unpooled = temp_dir.path().join("never-pooled");
    let epoch_before_unpooled = pool_invalidation_epoch();
    invalidate_data_dir_pool(&unpooled);
    assert!(pool_invalidation_epoch() > epoch_before_unpooled);

    // Case C：disk_id != init_id 清桶时递增 epoch 并清理关联规范路径缓存。
    let _ = init_and_reset(temp_dir.path());
    drop(open_initialized(&config).expect("warm before replace"));
    replace_db_file(temp_dir.path(), "EpochReplace");
    let epoch_before_replace = pool_invalidation_epoch();
    reset_pool_stats_for_dir(temp_dir.path());
    drop(open_initialized(&config).expect("detect replace"));
    assert!(pool_invalidation_epoch() > epoch_before_replace);
    assert_eq!(pool_stats_for_dir(temp_dir.path()).discarded, 2);
    reset_pool_stats_for_dir(temp_dir.path());
    assert!(!is_data_dir_initialized(temp_dir.path()));
    assert_eq!(pool_stats_for_dir(temp_dir.path()).canonicalize_calls, 1);

    // Case D：超过 MAX_POOL_BUCKETS 触发 LRU 淘汰时递增 epoch 并清理被淘汰桶缓存。
    let root = tempfile::tempdir().expect("lru root");
    let dirs: Vec<_> = (0..=MAX_POOL_BUCKETS)
        .map(|i| root.path().join(format!("lru-{i}")))
        .collect();
    for dir in &dirs[..MAX_POOL_BUCKETS] {
        let cfg = init_and_reset(dir);
        drop(open_initialized(&cfg).expect("warm lru bucket"));
    }
    reset_pool_stats_for_dir(&dirs[0]);
    let epoch_before_evict = pool_invalidation_epoch();
    init_and_reset(&dirs[MAX_POOL_BUCKETS]);
    assert!(pool_invalidation_epoch() > epoch_before_evict);
    assert!(!is_data_dir_initialized(&dirs[0]));
    assert_eq!(pool_stats_for_dir(&dirs[0]).canonicalize_calls, 1);

    for dir in &dirs {
        invalidate_data_dir_pool(dir);
    }
}

#[test]
fn discard_skips_pool_return_and_counts_discarded() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());

    let db = open_initialized(&config).expect("open to discard");
    db.discard();
    let stats = pool_stats_for_dir(temp_dir.path());
    assert_eq!(
        (
            stats.cold_opens,
            stats.pool_hits,
            stats.returns,
            stats.discarded,
            stats.metadata_calls,
        ),
        (1, 0, 0, 1, 1)
    );

    let next = open_initialized(&config).expect("reopen after discard");
    drop(next);
    let after_reopen = pool_stats_for_dir(temp_dir.path());
    assert_eq!((after_reopen.cold_opens, after_reopen.pool_hits), (2, 0));
}

#[test]
fn open_initialized_fresh_bypasses_idle_queue_and_returns_when_valid() {
    let _guard = POOL_CAPACITY_GUARD.read().expect("read guard");
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let config = init_and_reset(temp_dir.path());

    {
        let seeded = open_initialized(&config).expect("seed pooled temp table");
        seeded
            .connection
            .execute_batch(
                "CREATE TEMP TABLE _fresh_probe (v INTEGER); INSERT INTO _fresh_probe VALUES (77);",
            )
            .expect("create temp probe");
    }
    reset_pool_stats_for_dir(temp_dir.path());

    let fresh = open_initialized_fresh(&config).expect("fresh open");
    let err = fresh
        .connection
        .query_row("SELECT v FROM _fresh_probe", [], |r| r.get::<_, i64>(0))
        .expect_err("fresh connection must bypass idle connection");
    assert!(err.to_string().contains("no such table"));
    assert_eq!(
        (
            pool_stats_for_dir(temp_dir.path()).cold_opens,
            pool_stats_for_dir(temp_dir.path()).pool_hits,
            pool_stats_for_dir(temp_dir.path()).canonicalize_calls,
            pool_stats_for_dir(temp_dir.path()).metadata_calls,
        ),
        (1, 0, 0, 1)
    );
    // 有效初始化目录的 fresh 连接析构后允许正常归还。
    drop(fresh);
    assert_eq!(pool_stats_for_dir(temp_dir.path()).returns, 1);
    assert_eq!(pool_stats_for_dir(temp_dir.path()).discarded, 0);

    // 未初始化目录执行 open_initialized_fresh 时不得入池或执行迁移。
    let uninit = temp_dir.path().join("uninit-fresh");
    let uninit_cfg = DatabaseConfig::new(&uninit);
    let uninit_db = open_initialized_fresh(&uninit_cfg).expect("uninit fresh");
    assert!(uninit_db
        .connection
        .query_row("SELECT COUNT(*) FROM projects", [], |r| r.get::<_, i64>(0))
        .is_err());
    drop(uninit_db);
    assert_eq!(pool_stats_for_dir(&uninit).returns, 0);
    assert_eq!(pool_stats_for_dir(&uninit).discarded, 1);
}
