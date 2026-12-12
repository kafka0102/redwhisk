use std::ffi::OsStr;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use rusqlite::Connection;

use crate::db::agent_session_repository::{AgentSessionRepository, PrunedSessionDiskTarget};
use crate::db::connection::{
    reclaim_incremental_pages, DATABASE_FILE_NAME, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};

use super::log_path::remove_session_attachments_dir;

const SESSION_LOG_DIR_NAME: &str = "session-logs";
const ALL_SESSION_LOG_BUCKETS: &[&str] = &["runtime", "archive", "replay"];

fn resolve_safe_path(path: &Path) -> Option<PathBuf> {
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

pub(crate) fn prune_and_cleanup_project_sessions(
    repo: &AgentSessionRepository<'_>,
    connection: &Connection,
    data_dir: Option<&Path>,
    project_id: i64,
    keep_completed_count: usize,
    deleted_at: i64,
) -> Result<usize, rusqlite::Error> {
    let mut pruned = repo.prune_broken_structured_standalone_sessions(project_id, deleted_at)?;
    pruned.extend(repo.prune_completed_over_limit(project_id, keep_completed_count, deleted_at)?);
    let total_pruned = pruned.len();
    if total_pruned > 0 {
        if let Some(dir) = data_dir {
            cleanup_pruned_sessions_disk_storage(dir, &pruned);
        }
        reclaim_incremental_pages(connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
    }
    Ok(total_pruned)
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
#[path = "storage_cleanup_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "storage_prune_cleanup_tests.rs"]
mod prune_tests;
