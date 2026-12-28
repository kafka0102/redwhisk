//! Session log garbage collection, progressive legacy archive compression, and quota eviction.

use std::cmp::Reverse;
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rusqlite::{params, Connection};

use crate::db::agent_session_log_queries::{
    list_active_session_log_references, list_plain_archive_jsonl_sessions,
    update_archive_log_path_if_matches,
};

use super::async_archive::{active_archive_paths, try_register_active_archive};
use super::session_log_archive::build_lossless_json_archive;
use super::session_log_gzip::is_gzip_log_path;
use super::storage_cleanup::{is_managed_session_log_path, resolve_safe_path};

#[path = "session_log_gc_throttle.rs"]
mod throttle;

pub(super) use throttle::schedule_session_log_gc_throttled;
#[cfg(test)]
pub(super) use throttle::{
    global_gc_throttle, replace_active_log_paths_provider_for_test, spawn_session_log_gc_throttled,
    try_acquire_gc_slot, GcThrottleState,
};
pub use throttle::{
    register_active_log_paths_provider, run_session_log_gc_in_data_dir, ActiveLogPathsProvider,
};

const SESSION_LOG_DIR_NAME: &str = "session-logs";
const PROJECT_DIR_PREFIX: &str = "project-";
const RUNNING_STATUS: &str = "running";

pub const DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub const DEFAULT_ORPHAN_GRACE_PERIOD: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_LEGACY_COMPRESS_BATCH: usize = 100;
pub const DEFAULT_GC_THROTTLE_INTERVAL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionLogBudgetConfig {
    pub max_total_bytes: u64,
    pub orphan_grace_period: Duration,
    pub legacy_compress_batch: usize,
    pub gc_throttle_interval: Duration,
}

impl Default for SessionLogBudgetConfig {
    fn default() -> Self {
        Self {
            max_total_bytes: DEFAULT_SESSION_LOG_MAX_TOTAL_BYTES,
            orphan_grace_period: DEFAULT_ORPHAN_GRACE_PERIOD,
            legacy_compress_batch: DEFAULT_LEGACY_COMPRESS_BATCH,
            gc_throttle_interval: DEFAULT_GC_THROTTLE_INTERVAL,
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SessionLogGcReport {
    pub compressed_archives: usize,
    pub compression_rollbacks: usize,
    pub deleted_orphans: usize,
    pub removed_empty_dirs: usize,
    pub evicted_archive_files: usize,
    pub evicted_runtime_files: usize,
    pub reclaimed_bytes: u64,
    pub remaining_bytes: u64,
}

struct LegacyCompressCandidate {
    id: i64,
    log_path: String,
    src_path: PathBuf,
    target_path: PathBuf,
    file_size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum LogBucket {
    Archive,
    Runtime,
}

impl LogBucket {
    fn dir_name(self) -> &'static str {
        match self {
            Self::Archive => "archive",
            Self::Runtime => "runtime",
        }
    }
}

struct SurvivingLogFile {
    bucket: LogBucket,
    path: PathBuf,
    len: u64,
    mtime: SystemTime,
    can_evict: bool,
}

fn merge_active_paths(active_log_paths: &HashSet<PathBuf>) -> HashSet<PathBuf> {
    active_log_paths
        .iter()
        .cloned()
        .chain(active_archive_paths())
        .filter_map(|path| resolve_safe_path(&path))
        .collect()
}

fn query_archive_compression_meta(
    connection: &Connection,
    session_id: i64,
) -> (i64, Option<String>) {
    connection
        .query_row(
            "SELECT project_id, provider_session_id FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap_or((0, None))
}

fn compress_legacy_plain_archives(
    data_dir: &Path,
    connection: &Connection,
    active_paths: &HashSet<PathBuf>,
    batch_limit: usize,
    report: &mut SessionLogGcReport,
    before_cas: &mut impl FnMut(i64, &Path, &Path),
) {
    if batch_limit == 0 {
        return;
    }
    let Ok(rows) = list_plain_archive_jsonl_sessions(connection) else {
        return;
    };
    let mut candidates = Vec::new();
    for row in rows {
        if !is_managed_session_log_path(data_dir, &row.log_path, &["archive"]) {
            continue;
        }
        let src_path = PathBuf::from(&row.log_path);
        let resolved_src = resolve_safe_path(&src_path).unwrap_or_else(|| src_path.clone());
        if active_paths.contains(&resolved_src) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&src_path) else {
            continue;
        };
        if !meta.file_type().is_file() || is_gzip_log_path(&src_path) {
            continue;
        }
        let target_path = PathBuf::from(format!("{}.gz", row.log_path));
        if fs::symlink_metadata(&target_path).is_ok() {
            continue;
        }
        candidates.push(LegacyCompressCandidate {
            id: row.id,
            log_path: row.log_path,
            src_path,
            target_path,
            file_size: meta.len(),
        });
    }

    candidates.sort_by_key(|item| (Reverse(item.file_size), item.id));
    candidates.truncate(batch_limit);

    for item in candidates {
        let Some(_guard) = try_register_active_archive(&item.src_path) else {
            continue;
        };
        if fs::symlink_metadata(&item.target_path).is_ok() {
            continue;
        }
        let (project_id, provider_session_id) = query_archive_compression_meta(connection, item.id);
        let target_str = item.target_path.to_string_lossy().to_string();
        if build_lossless_json_archive(
            target_str.clone(),
            project_id,
            item.id,
            "json",
            &item.log_path,
            provider_session_id.as_deref(),
        )
        .is_err()
        {
            continue;
        }
        before_cas(item.id, &item.src_path, &item.target_path);
        match update_archive_log_path_if_matches(connection, item.id, &item.log_path, &target_str) {
            Ok(true) => {
                let _ = fs::remove_file(&item.src_path);
                report.compressed_archives += 1;
            }
            Ok(false) | Err(_) => {
                let _ = fs::remove_file(&item.target_path);
                report.compression_rollbacks += 1;
            }
        }
    }
}

fn build_reference_sets(connection: &Connection) -> Option<(HashSet<PathBuf>, HashSet<PathBuf>)> {
    let rows = list_active_session_log_references(connection).ok()?;
    let mut referenced_paths = HashSet::new();
    let mut running_paths = HashSet::new();
    for row in rows {
        let is_running = row.status == RUNNING_STATUS;
        for raw in [Some(row.log_path), row.runtime_log_path]
            .into_iter()
            .flatten()
        {
            if raw.trim().is_empty() {
                continue;
            }
            if let Some(resolved) = resolve_safe_path(Path::new(&raw)) {
                if is_running {
                    running_paths.insert(resolved.clone());
                }
                referenced_paths.insert(resolved);
            }
        }
    }
    Some((referenced_paths, running_paths))
}

fn scan_and_clean_orphans(
    data_dir: &Path,
    referenced_paths: &HashSet<PathBuf>,
    running_paths: &HashSet<PathBuf>,
    active_paths: &HashSet<PathBuf>,
    grace_period: Duration,
    now: SystemTime,
    report: &mut SessionLogGcReport,
) -> (Vec<SurvivingLogFile>, BTreeSet<PathBuf>, u64) {
    let log_root = data_dir.join(SESSION_LOG_DIR_NAME);
    let mut surviving = Vec::new();
    let mut project_dirs = BTreeSet::new();
    let mut total_bytes = 0u64;

    for bucket in [LogBucket::Archive, LogBucket::Runtime] {
        let bucket_dir = log_root.join(bucket.dir_name());
        let Ok(dir_entries) = fs::read_dir(&bucket_dir) else {
            continue;
        };
        for dir_entry in dir_entries.flatten() {
            let Ok(dir_type) = dir_entry.file_type() else {
                continue;
            };
            if !dir_type.is_dir() {
                continue;
            }
            let dir_name = dir_entry.file_name();
            if !dir_name
                .to_str()
                .is_some_and(|name| name.starts_with(PROJECT_DIR_PREFIX))
            {
                continue;
            }
            let project_dir = dir_entry.path();
            project_dirs.insert(project_dir.clone());
            let Ok(file_entries) = fs::read_dir(&project_dir) else {
                continue;
            };
            for file_entry in file_entries.flatten() {
                let Ok(file_type) = file_entry.file_type() else {
                    continue;
                };
                if !file_type.is_file() {
                    continue;
                }
                let path = file_entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                let len = meta.len();
                let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                let resolved = resolve_safe_path(&path).unwrap_or_else(|| path.clone());
                let is_referenced = referenced_paths.contains(&resolved);
                let is_active = active_paths.contains(&resolved);
                let is_running = running_paths.contains(&resolved);
                let age = now.duration_since(mtime).unwrap_or(Duration::ZERO);

                if !is_referenced && !is_active && age >= grace_period {
                    if fs::remove_file(&path).is_ok() {
                        report.deleted_orphans += 1;
                        report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(len);
                        continue;
                    }
                }

                total_bytes = total_bytes.saturating_add(len);
                let can_evict = !is_running && !is_active && (is_referenced || age >= grace_period);
                surviving.push(SurvivingLogFile {
                    bucket,
                    path,
                    len,
                    mtime,
                    can_evict,
                });
            }
        }
    }

    (surviving, project_dirs, total_bytes)
}

fn evict_over_quota(
    mut surviving: Vec<SurvivingLogFile>,
    mut total_bytes: u64,
    max_total_bytes: u64,
    report: &mut SessionLogGcReport,
) -> u64 {
    if total_bytes <= max_total_bytes {
        return total_bytes;
    }
    surviving.sort_by(|a, b| {
        a.bucket
            .cmp(&b.bucket)
            .then_with(|| a.mtime.cmp(&b.mtime))
            .then_with(|| a.path.cmp(&b.path))
    });
    for file in surviving {
        if total_bytes <= max_total_bytes {
            break;
        }
        if !file.can_evict {
            continue;
        }
        let Some(_guard) = try_register_active_archive(&file.path) else {
            continue;
        };
        if fs::remove_file(&file.path).is_ok() {
            total_bytes = total_bytes.saturating_sub(file.len);
            report.reclaimed_bytes = report.reclaimed_bytes.saturating_add(file.len);
            match file.bucket {
                LogBucket::Archive => report.evicted_archive_files += 1,
                LogBucket::Runtime => report.evicted_runtime_files += 1,
            }
        }
    }
    total_bytes
}

fn remove_empty_project_dirs(project_dirs: &BTreeSet<PathBuf>, report: &mut SessionLogGcReport) {
    for dir in project_dirs {
        let is_empty = fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_none());
        if is_empty && fs::remove_dir(dir).is_ok() {
            report.removed_empty_dirs += 1;
        }
    }
}

pub fn run_session_log_gc_with(
    data_dir: &Path,
    connection: &Connection,
    active_log_paths: &HashSet<PathBuf>,
    config: SessionLogBudgetConfig,
    now: SystemTime,
) -> SessionLogGcReport {
    run_session_log_gc_with_cas_hook(
        data_dir,
        connection,
        active_log_paths,
        config,
        now,
        |_, _, _| {},
    )
}

pub(super) fn run_session_log_gc_with_cas_hook(
    data_dir: &Path,
    connection: &Connection,
    active_log_paths: &HashSet<PathBuf>,
    config: SessionLogBudgetConfig,
    now: SystemTime,
    mut before_cas: impl FnMut(i64, &Path, &Path),
) -> SessionLogGcReport {
    let mut report = SessionLogGcReport::default();
    let active_paths = merge_active_paths(active_log_paths);
    compress_legacy_plain_archives(
        data_dir,
        connection,
        &active_paths,
        config.legacy_compress_batch,
        &mut report,
        &mut before_cas,
    );

    let Some((referenced_paths, running_paths)) = build_reference_sets(connection) else {
        return report;
    };

    let (surviving, project_dirs, total_bytes) = scan_and_clean_orphans(
        data_dir,
        &referenced_paths,
        &running_paths,
        &active_paths,
        config.orphan_grace_period,
        now,
        &mut report,
    );
    report.remaining_bytes =
        evict_over_quota(surviving, total_bytes, config.max_total_bytes, &mut report);
    remove_empty_project_dirs(&project_dirs, &mut report);
    report
}
