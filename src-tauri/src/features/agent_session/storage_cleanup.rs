use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::Connection;

use crate::db::agent_session_repository::{AgentSessionRepository, PrunedSessionDiskTarget};
use crate::db::connection::{
    reclaim_incremental_pages, DATABASE_FILE_NAME, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};

use super::log_path::remove_session_attachments_dir;

pub(crate) const AGENT_SESSION_COMPLETED_LIST_LIMIT: usize = 50;
const SESSION_LOG_DIR_NAME: &str = "session-logs";
const ALL_SESSION_LOG_BUCKETS: &[&str] = &["runtime", "archive", "replay"];
const PRUNE_THROTTLE_INTERVAL: Duration = Duration::from_secs(30);

static PRUNE_THROTTLE_MAP: OnceLock<Mutex<HashMap<(PathBuf, i64), Instant>>> = OnceLock::new();
static CANONICAL_DATA_DIR_CACHE: OnceLock<Mutex<HashMap<PathBuf, PathBuf>>> = OnceLock::new();

fn prune_throttle_map() -> &'static Mutex<HashMap<(PathBuf, i64), Instant>> {
    PRUNE_THROTTLE_MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn canonical_data_dir_cache() -> &'static Mutex<HashMap<PathBuf, PathBuf>> {
    CANONICAL_DATA_DIR_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn normalize_throttle_dir(data_dir: &Path) -> PathBuf {
    if let Ok(guard) = canonical_data_dir_cache().lock() {
        if let Some(cached) = guard.get(data_dir) {
            return cached.clone();
        }
    }
    let Some(resolved) = resolve_safe_path(data_dir) else {
        return data_dir.to_path_buf();
    };
    if let Ok(mut guard) = canonical_data_dir_cache().lock() {
        guard.insert(data_dir.to_path_buf(), resolved.clone());
    }
    resolved
}

fn should_skip_throttled_prune(data_dir: Option<&Path>, project_id: i64, now: Instant) -> bool {
    let Some(dir) = data_dir else {
        return false;
    };
    let key = (normalize_throttle_dir(dir), project_id);
    let Ok(guard) = prune_throttle_map().lock() else {
        return false;
    };
    guard
        .get(&key)
        .is_some_and(|last| now.saturating_duration_since(*last) < PRUNE_THROTTLE_INTERVAL)
}

fn record_prune_executed(data_dir: Option<&Path>, project_id: i64, now: Instant) {
    let Some(dir) = data_dir else {
        return;
    };
    let key = (normalize_throttle_dir(dir), project_id);
    if let Ok(mut guard) = prune_throttle_map().lock() {
        guard.insert(key, now);
    }
}

pub(super) fn resolve_safe_path(path: &Path) -> Option<PathBuf> {
    if path.as_os_str().is_empty()
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return None;
    }
    if let Ok(canonical) = fs::canonicalize(path) {
        return Some(canonical);
    }

    let mut tail = Vec::new();
    let mut cursor = path;
    loop {
        let name = cursor.file_name()?;
        if name != OsStr::new(".") {
            tail.push(name.to_os_string());
        }
        let parent = cursor.parent()?;
        let parent_for_canonical = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Ok(canonical_parent) = fs::canonicalize(parent_for_canonical) {
            return Some(
                tail.into_iter()
                    .rev()
                    .fold(canonical_parent, |acc, segment| acc.join(segment)),
            );
        }
        if parent.as_os_str().is_empty() {
            return None;
        }
        cursor = parent;
    }
}

fn paths_resolve_same(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    matches!(
        (
            resolve_safe_path(Path::new(left)),
            resolve_safe_path(Path::new(right))
        ),
        (Some(lhs), Some(rhs)) if lhs == rhs
    )
}

fn remove_file_if_exists(path: &Path) {
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => {}
    }
}

pub(crate) fn is_managed_session_log_path(
    data_dir: &Path,
    log_path: &str,
    buckets: &[&str],
) -> bool {
    if log_path.trim().is_empty() {
        return false;
    }
    let Some(resolved_target) = resolve_safe_path(Path::new(log_path)) else {
        return false;
    };
    let log_root = data_dir.join(SESSION_LOG_DIR_NAME);
    buckets.iter().any(|bucket| {
        !bucket.trim().is_empty()
            && resolve_safe_path(&log_root.join(bucket)).is_some_and(|resolved_bucket| {
                resolved_target.starts_with(&resolved_bucket) && resolved_target != resolved_bucket
            })
    })
}

pub(crate) fn remove_managed_session_log_file(
    data_dir: &Path,
    log_path: Option<&str>,
    buckets: &[&str],
) {
    let Some(log_path) = log_path else {
        return;
    };
    if is_managed_session_log_path(data_dir, log_path, buckets) {
        remove_file_if_exists(Path::new(log_path));
    }
}

fn remove_safe_session_log_file(data_dir: &Path, log_path: Option<&str>) {
    let Some(log_path) = log_path else {
        return;
    };
    if log_path.trim().is_empty() {
        return;
    }
    let target = Path::new(log_path);
    if target
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return;
    }
    if target
        .components()
        .any(|component| component.as_os_str() == SESSION_LOG_DIR_NAME)
    {
        remove_managed_session_log_file(data_dir, Some(log_path), ALL_SESSION_LOG_BUCKETS);
        return;
    }
    let (Some(resolved_target), Some(resolved_data_dir)) =
        (resolve_safe_path(target), resolve_safe_path(data_dir))
    else {
        return;
    };
    if resolved_target.starts_with(&resolved_data_dir)
        && resolved_target != resolved_data_dir
        && resolved_target.file_name() != Some(OsStr::new(DATABASE_FILE_NAME))
    {
        remove_file_if_exists(target);
    }
}

pub(crate) fn cleanup_pruned_sessions_disk_storage(
    data_dir: &Path,
    pruned: &[PrunedSessionDiskTarget],
) {
    for target in pruned {
        remove_managed_session_log_file(
            data_dir,
            Some(target.log_path.as_str()),
            ALL_SESSION_LOG_BUCKETS,
        );
        remove_managed_session_log_file(
            data_dir,
            target.runtime_log_path.as_deref(),
            ALL_SESSION_LOG_BUCKETS,
        );
        remove_session_attachments_dir(data_dir, target.session_id);
        let _ = crate::agent_skill::materialization::rollback_session_materialization(
            data_dir,
            target.session_id,
        );
    }
}

pub(crate) fn invalidate_prune_throttle(data_dir: &Path, project_id: i64) {
    let key = (normalize_throttle_dir(data_dir), project_id);
    if let Ok(mut guard) = prune_throttle_map().lock() {
        guard.remove(&key);
    }
}

pub(crate) fn prune_and_cleanup_project_sessions(
    repo: &AgentSessionRepository<'_>,
    connection: &Connection,
    data_dir: Option<&Path>,
    project_id: i64,
    keep_completed_count: usize,
    deleted_at: i64,
) -> Result<usize, rusqlite::Error> {
    let now = Instant::now();
    if should_skip_throttled_prune(data_dir, project_id, now) {
        return Ok(0);
    }

    let mut pruned = repo.prune_broken_structured_standalone_sessions(project_id, deleted_at)?;
    pruned.extend(repo.prune_completed_over_limit(project_id, keep_completed_count, deleted_at)?);
    let total_pruned = pruned.len();
    if total_pruned > 0 {
        if let Some(dir) = data_dir {
            cleanup_pruned_sessions_disk_storage(dir, &pruned);
        }
        reclaim_incremental_pages(connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
    }
    record_prune_executed(data_dir, project_id, now);
    Ok(total_pruned)
}

pub(crate) fn invalidate_and_prune_project_sessions(
    connection: &Connection,
    data_dir: &Path,
    project_id: i64,
    deleted_at: i64,
) {
    invalidate_prune_throttle(data_dir, project_id);
    let repo = AgentSessionRepository::new(connection);
    if let Err(error) = prune_and_cleanup_project_sessions(
        &repo,
        connection,
        Some(data_dir),
        project_id,
        AGENT_SESSION_COMPLETED_LIST_LIMIT,
        deleted_at,
    ) {
        eprintln!("[agent_session] failed to prune sessions for project {project_id}: {error:?}");
    }
}

pub(crate) fn prune_active_projects_in_data_dir(data_dir: &Path, deleted_at: i64) {
    let config = crate::db::connection::DatabaseConfig::new(data_dir);
    let Ok(database) = crate::db::connection::open_initialized(&config) else {
        return;
    };
    let projects = match crate::db::project_repository::ProjectRepository::new(&database.connection)
        .list_recent()
    {
        Ok(projects) => projects,
        Err(error) => {
            eprintln!("[startup] failed to list active projects for session prune: {error}");
            return;
        }
    };
    let repo = AgentSessionRepository::new(&database.connection);
    for project in projects {
        if let Err(error) = prune_and_cleanup_project_sessions(
            &repo,
            &database.connection,
            Some(data_dir),
            project.id,
            AGENT_SESSION_COMPLETED_LIST_LIMIT,
            deleted_at,
        ) {
            eprintln!(
                "[startup] failed to prune sessions for project {}: {error}",
                project.id
            );
        }
    }
}

pub(crate) fn cleanup_completed_session_storage(
    data_dir: &Path,
    session_id: i64,
    display_mode: &str,
    runtime_path: &str,
    archive_path: &str,
) {
    if !runtime_path.trim().is_empty() && !paths_resolve_same(runtime_path, archive_path) {
        remove_safe_session_log_file(data_dir, Some(runtime_path));
    }
    if display_mode == "tui" {
        remove_session_attachments_dir(data_dir, session_id);
    }
    let _ =
        crate::agent_skill::materialization::rollback_session_materialization(data_dir, session_id);
    super::session_log_gc::schedule_session_log_gc_throttled(data_dir);
}

pub(crate) fn cleanup_backlog_session_storage(
    data_dir: &Path,
    session_id: i64,
    log_path: Option<&str>,
    runtime_log_path: Option<&str>,
) {
    remove_safe_session_log_file(data_dir, log_path);
    remove_safe_session_log_file(data_dir, runtime_log_path);
    remove_session_attachments_dir(data_dir, session_id);
    let _ =
        crate::agent_skill::materialization::rollback_session_materialization(data_dir, session_id);
}

pub fn cleanup_replaced_runtime_log(data_dir: &Path, old_log_path: &str, new_log_path: &str) {
    if !paths_resolve_same(old_log_path, new_log_path) {
        remove_managed_session_log_file(data_dir, Some(old_log_path), &["runtime"]);
    }
}

#[cfg(test)]
pub(super) fn should_skip_throttled_prune_at(
    data_dir: Option<&Path>,
    project_id: i64,
    now: Instant,
) -> bool {
    should_skip_throttled_prune(data_dir, project_id, now)
}

#[cfg(test)]
pub(super) fn record_throttled_prune_at(data_dir: Option<&Path>, project_id: i64, now: Instant) {
    record_prune_executed(data_dir, project_id, now);
}

#[cfg(test)]
pub(super) fn is_resolve_safe_path_none(path: &Path) -> bool {
    resolve_safe_path(path).is_none()
}

#[cfg(test)]
#[path = "storage_cleanup_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "storage_prune_cleanup_tests.rs"]
mod prune_tests;
