use std::collections::HashSet;
use std::fs::{self, File};
#[cfg(unix)]
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{Duration, SystemTime};

use rusqlite::{params, Connection};
use tempfile::TempDir;

use super::session_log_gc::{
    run_session_log_gc_with, run_session_log_gc_with_cas_hook, SessionLogBudgetConfig,
    DEFAULT_GC_THROTTLE_INTERVAL, DEFAULT_LEGACY_COMPRESS_BATCH, DEFAULT_ORPHAN_GRACE_PERIOD,
    DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES,
};
use super::session_log_gzip::write_gzip_atomic;
use super::tui_start_tests::{open_db, seed_project_issue_profile, service};
use crate::commands::app_setup::run_startup_database_pipeline_with;
use crate::db::agent_session_log_queries::update_archive_log_path_if_matches;
use crate::db::connection::Database;
use crate::local_data_service::LocalDataService;

fn setup() -> (TempDir, PathBuf, Database) {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    (temp, data_dir, db)
}

fn bucket_file(data_dir: &Path, bucket: &str, project_id: i64, name: &str) -> PathBuf {
    data_dir
        .join("session-logs")
        .join(bucket)
        .join(format!("project-{project_id}"))
        .join(name)
}

fn write_with_mtime(path: &Path, bytes: &[u8], mtime: SystemTime) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(path, bytes).expect("write file");
    File::options()
        .write(true)
        .open(path)
        .expect("open file")
        .set_modified(mtime)
        .expect("set mtime");
}

fn write_gz_with_mtime(path: &Path, payload: &[u8], mtime: SystemTime) {
    write_gzip_atomic(path, payload).expect("write gzip");
    File::options()
        .write(true)
        .open(path)
        .expect("open gzip")
        .set_modified(mtime)
        .expect("set gzip mtime");
}

fn insert_session(
    connection: &Connection,
    id: i64,
    status: &str,
    log_path: &Path,
    runtime_log_path: Option<&Path>,
    del: i64,
) {
    let closed_at = (status == "closed").then_some(1_000i64);
    let rt = runtime_log_path.map(|p| p.to_string_lossy().to_string());
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, display_mode, del
             ) VALUES (
               ?1, 1, ?1, NULL, 'GC Test', 101, 'p-1',
               ?2, 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?3, ?4,
               1000, 1000, 1000, ?5, 'json', ?6
             )",
            params![
                id,
                status,
                log_path.to_string_lossy().to_string(),
                rt,
                closed_at,
                del
            ],
        )
        .expect("insert session");
}

fn query_log_path(connection: &Connection, id: i64) -> String {
    connection
        .query_row(
            "SELECT log_path FROM agent_sessions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .expect("query log_path")
}

fn base_time() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000)
}

fn sample_envelope_line(text: &str) -> String {
    format!(
        "{{\"sessionId\":1,\"seq\":1,\"epoch\":\"e\",\"event\":{{\"type\":\"timeline\",\"item\":{{\"kind\":\"assistant_message\",\"text\":\"{text}\"}}}}}}\n"
    )
}

#[test]
fn session_log_gc_defaults_match_spec() {
    let cfg = SessionLogBudgetConfig::default();
    assert_eq!(DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES, 512 * 1024 * 1024);
    assert_eq!(DEFAULT_ORPHAN_GRACE_PERIOD, Duration::from_secs(10 * 60));
    assert_eq!(DEFAULT_LEGACY_COMPRESS_BATCH, 100);
    assert_eq!(DEFAULT_GC_THROTTLE_INTERVAL, Duration::from_secs(10 * 60));
    assert_eq!(cfg.max_total_bytes, DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES);
    assert_eq!(cfg.orphan_grace_period, DEFAULT_ORPHAN_GRACE_PERIOD);
    assert_eq!(cfg.legacy_compress_batch, DEFAULT_LEGACY_COMPRESS_BATCH);
    assert_eq!(cfg.gc_throttle_interval, DEFAULT_GC_THROTTLE_INTERVAL);
}

#[test]
fn legacy_compress_prefers_largest_files_and_respects_batch_limit() {
    let (_temp, data_dir, db) = setup();
    let now = base_time() + Duration::from_secs(3_600);

    let small = bucket_file(&data_dir, "archive", 1, "small.jsonl");
    let medium = bucket_file(&data_dir, "archive", 1, "medium.jsonl");
    let large = bucket_file(&data_dir, "archive", 1, "large.jsonl");
    write_with_mtime(
        &small,
        &sample_envelope_line("s").repeat(1).into_bytes(),
        now,
    );
    write_with_mtime(
        &medium,
        &sample_envelope_line("m").repeat(10).into_bytes(),
        now,
    );
    write_with_mtime(
        &large,
        &sample_envelope_line("l").repeat(40).into_bytes(),
        now,
    );
    insert_session(&db.connection, 1, "closed", &small, None, 0);
    insert_session(&db.connection, 2, "closed", &medium, None, 0);
    insert_session(&db.connection, 3, "closed", &large, None, 0);

    let cfg = SessionLogBudgetConfig {
        legacy_compress_batch: 2,
        ..SessionLogBudgetConfig::default()
    };
    let report = run_session_log_gc_with(&data_dir, &db.connection, &HashSet::new(), cfg, now);
    assert_eq!(report.compressed_archives, 2);
    assert_eq!(report.compression_rollbacks, 0);

    let medium_gz = PathBuf::from(format!("{}.gz", medium.display()));
    let large_gz = PathBuf::from(format!("{}.gz", large.display()));
    let small_gz = PathBuf::from(format!("{}.gz", small.display()));

    assert!(large_gz.is_file());
    assert!(!large.exists());
    assert_eq!(
        query_log_path(&db.connection, 3),
        large_gz.to_string_lossy()
    );
    assert!(medium_gz.is_file());
    assert!(!medium.exists());
    assert_eq!(
        query_log_path(&db.connection, 2),
        medium_gz.to_string_lossy()
    );
    assert!(small.is_file());
    assert!(!small_gz.exists());
    assert_eq!(query_log_path(&db.connection, 1), small.to_string_lossy());
}

#[test]
fn legacy_compress_rolls_back_gzip_and_keeps_source_when_cas_fails() {
    let (_temp, data_dir, db) = setup();
    let now = base_time() + Duration::from_secs(3_600);
    let src = bucket_file(&data_dir, "archive", 1, "race.jsonl");
    let expected_gz = PathBuf::from(format!("{}.gz", src.display()));
    let updated_elsewhere = bucket_file(&data_dir, "archive", 1, "updated.jsonl.gz");
    write_with_mtime(&src, sample_envelope_line("hello").as_bytes(), now);
    write_gz_with_mtime(&updated_elsewhere, b"", now);
    insert_session(&db.connection, 10, "closed", &src, None, 0);

    let mut hook_called = false;
    let report = run_session_log_gc_with_cas_hook(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        now,
        |id, _old, target| {
            hook_called = true;
            assert_eq!(id, 10);
            assert!(target.is_file(), "gzip file must exist before CAS check");
            let changed = update_archive_log_path_if_matches(
                &db.connection,
                10,
                &src.to_string_lossy(),
                &updated_elsewhere.to_string_lossy(),
            )
            .expect("concurrent update");
            assert!(changed);
        },
    );

    assert!(hook_called);
    assert_eq!(report.compressed_archives, 0);
    assert_eq!(report.compression_rollbacks, 1);
    assert!(
        !expected_gz.exists(),
        "gzip must be rolled back on CAS miss"
    );
    assert!(src.is_file(), "original plain jsonl must remain intact");
    assert_eq!(
        query_log_path(&db.connection, 10),
        updated_elsewhere.to_string_lossy()
    );
    db.connection
        .execute("UPDATE agent_sessions SET del = 1 WHERE id = 10", [])
        .expect("soft delete");
    assert!(!update_archive_log_path_if_matches(
        &db.connection,
        10,
        &updated_elsewhere.to_string_lossy(),
        &expected_gz.to_string_lossy(),
    )
    .expect("cas on deleted row"));
}

#[test]
fn legacy_compress_skips_existing_target_runtime_and_already_gzipped_sources() {
    let (temp, data_dir, db) = setup();
    let now = base_time() + Duration::from_secs(3_600);

    let has_target = bucket_file(&data_dir, "archive", 1, "dup.jsonl");
    let pre_existing_gz = PathBuf::from(format!("{}.gz", has_target.display()));
    write_with_mtime(&has_target, sample_envelope_line("dup").as_bytes(), now);
    write_gz_with_mtime(&pre_existing_gz, b"preexisting", now);
    insert_session(&db.connection, 20, "closed", &has_target, None, 0);

    let runtime_jsonl = bucket_file(&data_dir, "runtime", 1, "live.jsonl");
    write_with_mtime(&runtime_jsonl, sample_envelope_line("rt").as_bytes(), now);
    insert_session(&db.connection, 21, "closed", &runtime_jsonl, None, 0);

    let disguised_gz = bucket_file(&data_dir, "archive", 1, "magic.jsonl");
    write_gz_with_mtime(&disguised_gz, sample_envelope_line("gz").as_bytes(), now);
    insert_session(&db.connection, 22, "closed", &disguised_gz, None, 0);

    let outside_arch = temp
        .path()
        .join("other/session-logs/archive/project-1/ext.jsonl");
    write_with_mtime(&outside_arch, sample_envelope_line("ext").as_bytes(), now);
    insert_session(&db.connection, 23, "closed", &outside_arch, None, 0);

    #[cfg(unix)]
    let sym_arch = {
        let link = bucket_file(&data_dir, "archive", 1, "sym.jsonl");
        symlink(&has_target, &link).expect("symlink archive");
        insert_session(&db.connection, 24, "closed", &link, None, 0);
        link
    };

    let cfg = SessionLogBudgetConfig::default();
    let report = run_session_log_gc_with(&data_dir, &db.connection, &HashSet::new(), cfg, now);
    assert_eq!(report.compressed_archives, 0);
    assert_eq!(report.compression_rollbacks, 0);
    assert!(has_target.is_file() && pre_existing_gz.is_file());
    assert!(runtime_jsonl.is_file() && disguised_gz.is_file() && outside_arch.is_file());
    assert!(!PathBuf::from(format!("{}.gz", runtime_jsonl.display())).exists());
    assert!(!PathBuf::from(format!("{}.gz", disguised_gz.display())).exists());
    assert!(!PathBuf::from(format!("{}.gz", outside_arch.display())).exists());
    #[cfg(unix)]
    assert!(!PathBuf::from(format!("{}.gz", sym_arch.display())).exists());
}

#[cfg(unix)]
#[test]
fn orphan_cleanup_respects_db_refs_active_handles_grace_symlinks_and_empty_dirs() {
    let (_temp, data_dir, db) = setup();
    let outside = tempfile::tempdir().expect("outside");
    let now = base_time() + Duration::from_secs(3_600);
    let old = now - Duration::from_secs(20 * 60);
    let recent = now - Duration::from_secs(60);

    let db_log = bucket_file(&data_dir, "archive", 1, "kept-db.jsonl.gz");
    let db_rt = bucket_file(&data_dir, "runtime", 1, "kept-rt.jsonl");
    let active_file = bucket_file(&data_dir, "runtime", 1, "kept-active.jsonl");
    let recent_orphan = bucket_file(&data_dir, "runtime", 1, "recent-orphan.jsonl");
    let deleted_row_file = bucket_file(&data_dir, "archive", 1, "deleted-row.jsonl.gz");
    let stale_orphan = bucket_file(&data_dir, "runtime", 2, "stale-orphan.jsonl");

    write_gz_with_mtime(&db_log, b"ok", old);
    write_with_mtime(&db_rt, b"rt", old);
    write_with_mtime(&active_file, b"act", old);
    write_with_mtime(&recent_orphan, b"new", recent);
    write_gz_with_mtime(&deleted_row_file, b"del", old);
    write_with_mtime(&stale_orphan, b"old", old);

    insert_session(&db.connection, 30, "closed", &db_log, Some(&db_rt), 0);
    insert_session(&db.connection, 31, "closed", &deleted_row_file, None, 1);

    let external_target = outside.path().join("ext.jsonl");
    write_with_mtime(&external_target, b"ext", old);
    let link_in_project = bucket_file(&data_dir, "runtime", 1, "link.jsonl");
    symlink(&external_target, &link_in_project).expect("symlink");

    let empty_archive_dir = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-99");
    fs::create_dir_all(&empty_archive_dir).expect("create empty dir");

    let mut active = HashSet::new();
    active.insert(active_file.clone());

    let report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &active,
        SessionLogBudgetConfig::default(),
        now,
    );
    assert_eq!(report.deleted_orphans, 2);
    assert_eq!(report.removed_empty_dirs, 2);

    assert!(db_log.is_file());
    assert!(db_rt.is_file());
    assert!(active_file.is_file());
    assert!(recent_orphan.is_file());
    assert!(fs::symlink_metadata(&link_in_project).is_ok());
    assert!(external_target.is_file());
    assert!(!deleted_row_file.exists());
    assert!(!stale_orphan.exists());
    assert!(!empty_archive_dir.exists());
    assert!(!data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-2")
        .exists());
    assert!(data_dir.join("session-logs").join("archive").is_dir());
    assert!(data_dir.join("session-logs").join("runtime").is_dir());
}

#[test]
fn quota_eviction_deletes_archive_before_runtime_exempts_running_and_returns_empty_timeline() {
    let (_temp, data_dir, db) = setup();
    let now = base_time() + Duration::from_secs(3_600);

    let live_rt = bucket_file(&data_dir, "runtime", 1, "live.jsonl");
    let active_closed_rt = bucket_file(&data_dir, "runtime", 1, "active-closed.jsonl");
    let closed_rt = bucket_file(&data_dir, "runtime", 1, "closed-rt.jsonl");
    let recent_pending = bucket_file(&data_dir, "runtime", 1, "pending-new.jsonl");
    let old_arch = bucket_file(&data_dir, "archive", 1, "old-arch.jsonl.gz");
    let new_arch = bucket_file(&data_dir, "archive", 2, "new-arch.jsonl.gz");
    let payload = sample_envelope_line("history").repeat(12);
    let b = payload.as_bytes();
    write_with_mtime(&live_rt, b, now - Duration::from_secs(500));
    write_with_mtime(&active_closed_rt, b, now - Duration::from_secs(450));
    write_with_mtime(&closed_rt, b, now - Duration::from_secs(400));
    write_with_mtime(&recent_pending, b"pending", now - Duration::from_secs(30));
    write_gz_with_mtime(&old_arch, b, now - Duration::from_secs(300));
    write_gz_with_mtime(&new_arch, b, now - Duration::from_secs(200));

    insert_session(&db.connection, 40, "running", &live_rt, None, 0);
    insert_session(&db.connection, 41, "closed", &closed_rt, None, 0);
    insert_session(&db.connection, 42, "closed", &old_arch, None, 0);
    insert_session(&db.connection, 43, "closed", &new_arch, None, 0);
    insert_session(&db.connection, 44, "closed", &active_closed_rt, None, 0);

    let flen = |p: &Path| fs::metadata(p).expect("len").len();
    let active = HashSet::from([active_closed_rt.clone()]);
    let budget1 = flen(&live_rt)
        + flen(&active_closed_rt)
        + flen(&closed_rt)
        + flen(&recent_pending)
        + flen(&new_arch);
    let cfg_tier1 = SessionLogBudgetConfig {
        max_total_bytes: budget1,
        ..Default::default()
    };
    let r1 = run_session_log_gc_with(&data_dir, &db.connection, &active, cfg_tier1, now);
    assert_eq!((r1.evicted_archive_files, r1.evicted_runtime_files), (1, 0));
    assert!(!old_arch.exists() && new_arch.is_file() && closed_rt.is_file() && live_rt.is_file());

    let cfg_tier2 = SessionLogBudgetConfig {
        max_total_bytes: flen(&live_rt).saturating_sub(1),
        ..Default::default()
    };
    let r2 = run_session_log_gc_with(&data_dir, &db.connection, &active, cfg_tier2, now);
    assert_eq!((r2.evicted_archive_files, r2.evicted_runtime_files), (1, 1));
    assert!(!new_arch.exists() && !closed_rt.exists());
    assert!(live_rt.is_file() && active_closed_rt.is_file() && recent_pending.is_file());
    assert!(!data_dir.join("session-logs/archive/project-2").exists());
    assert!(data_dir.join("session-logs/archive").is_dir());

    let db_count: i64 = db
        .connection
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE del = 0",
            [],
            |r| r.get(0),
        )
        .expect("count db rows");
    assert_eq!(db_count, 5);

    let timeline = service(&db.connection)
        .read_agent_timeline_with_bounds_and_broadcaster(1, 42, None, None, None, None)
        .expect("evicted archive timeline must return empty instead of error");
    assert!(timeline.items.is_empty());
}

#[test]
fn orphan_cleanup_protects_future_mtime_within_grace_period() {
    let (_temp, data_dir, db) = setup();
    let now = base_time() + Duration::from_secs(3_600);
    let future_mtime = now + Duration::from_secs(600);
    let future_orphan = bucket_file(&data_dir, "runtime", 1, "future-mtime.jsonl");
    write_with_mtime(&future_orphan, b"clock-skew", future_mtime);

    let report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        now,
    );
    assert_eq!(report.deleted_orphans, 0);
    assert!(
        future_orphan.is_file(),
        "orphan with mtime > now must be treated as age 0 and kept within grace period"
    );
}

#[test]
fn startup_pipeline_runs_session_log_gc_after_seed() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let mut preload = LocalDataService::new();
    preload.initialize(&data_dir).expect("init db");

    let orphan = bucket_file(&data_dir, "archive", 9, "startup-orphan.jsonl");
    let old = SystemTime::now() - Duration::from_secs(20 * 60);
    write_with_mtime(&orphan, b"stale", old);

    let local_data = RwLock::new(LocalDataService::new());
    run_startup_database_pipeline_with(
        &local_data,
        &data_dir,
        |_| false,
        0,
        || {},
        || {},
        |_| {
            assert!(
                orphan.exists(),
                "session_log_gc must run after seed_builtin_agents"
            );
            Ok(())
        },
    );
    assert!(
        !orphan.exists(),
        "startup pipeline must invoke session_log_gc to remove stale orphans"
    );
}
