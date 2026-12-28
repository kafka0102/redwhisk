use std::path::{Path, PathBuf};

use super::validation::issue_database_error;
use crate::db::connection::{
    reclaim_incremental_pages, DatabaseConfig, PooledDatabase, DEFAULT_INCREMENTAL_VACUUM_PAGES,
};
use crate::features::agent_session::{
    cleanup_completed_session_storage, remove_managed_session_log_file,
    remove_session_attachments_dir, rollback_session_materialization,
    rollback_staged_or_temp_archive, IssueSessionArchive,
};
use crate::types::errors::CommandError;

pub(super) fn rollback_issue_archive(archive: Option<&IssueSessionArchive>) {
    if let Some(archive) = archive {
        rollback_staged_or_temp_archive(archive);
    }
}

pub(super) fn rollback_on_archive_update_failure<T>(
    result: rusqlite::Result<Option<T>>,
    archive: &IssueSessionArchive,
    on_not_found: impl FnOnce() -> CommandError,
) -> Result<(), CommandError> {
    match result {
        Ok(Some(_)) => Ok(()),
        Ok(None) => {
            rollback_issue_archive(Some(archive));
            Err(on_not_found())
        }
        Err(error) => {
            rollback_issue_archive(Some(archive));
            Err(issue_database_error(error))
        }
    }
}

pub(super) fn cleanup_runtime_issue_log(data_dir: &Path, archive: Option<&IssueSessionArchive>) {
    let Some(archive) = archive else {
        return;
    };
    cleanup_completed_session_storage(
        data_dir,
        archive.session_id,
        &archive.display_mode,
        &archive.runtime_path,
        &archive.archive_path,
    );
}

pub(super) fn cleanup_deleted_issue_disk_and_reclaim(
    connection: &rusqlite::Connection,
    cleanup_runtime_log_paths: &[String],
    cleanup_session_ids: &[i64],
) {
    if let Some(disk_data_dir) = connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent())
    {
        for runtime_path in cleanup_runtime_log_paths {
            remove_managed_session_log_file(
                disk_data_dir,
                Some(runtime_path.as_str()),
                &["runtime", "archive", "replay"],
            );
        }
        for &session_id in cleanup_session_ids {
            remove_session_attachments_dir(disk_data_dir, session_id);
            let _ = rollback_session_materialization(disk_data_dir, session_id);
        }
    }
    reclaim_incremental_pages(connection, DEFAULT_INCREMENTAL_VACUUM_PAGES);
}

#[cfg(not(test))]
fn fallback_in_memory_data_dir() -> PathBuf {
    PathBuf::from(".redwhisk")
}

#[cfg(test)]
fn fallback_in_memory_data_dir() -> PathBuf {
    std::env::temp_dir().join(format!("redwhisk-test-in-memory-{}", std::process::id()))
}

pub(super) fn infer_data_dir_from_connection(connection: &rusqlite::Connection) -> PathBuf {
    connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent().map(Path::to_path_buf))
        .unwrap_or_else(fallback_in_memory_data_dir)
}

pub(super) fn open_issue_database(
    data_dir: impl AsRef<Path>,
) -> Result<PooledDatabase, CommandError> {
    DatabaseConfig::new(data_dir).open_or_migrate_with(CommandError::from, issue_database_error)
}

#[cfg(test)]
mod tests {
    use super::{infer_data_dir_from_connection, rollback_issue_archive};
    use crate::features::agent_session::IssueSessionArchive;
    use std::ffi::OsStr;
    use std::fs;
    use std::path::Path;

    #[test]
    fn rollback_issue_archive_removes_temp_archive_and_preserves_landed_archive() {
        let temp = tempfile::tempdir().expect("temp dir");
        let runtime_path = temp.path().join("runtime.jsonl");
        let archive_path = temp.path().join("archive.log");
        fs::write(&runtime_path, b"runtime").expect("write runtime");
        fs::write(&archive_path, b"archive").expect("write archive");

        let temp_archive = IssueSessionArchive {
            session_id: 1,
            display_mode: "tui".to_string(),
            archive_path: archive_path.to_string_lossy().to_string(),
            runtime_path: runtime_path.to_string_lossy().to_string(),
            staged_from_runtime_path: None,
            latest_output: None,
        };
        rollback_issue_archive(Some(&temp_archive));
        assert!(!archive_path.exists(), "temporary archive must be removed");
        assert!(runtime_path.exists(), "runtime log must remain on rollback");

        // 已落盘归档（runtime_path == archive_path）在回滚时不得被误删
        let landed_path = temp.path().join("landed.log");
        fs::write(&landed_path, b"landed").expect("write landed");
        let landed_archive = IssueSessionArchive {
            session_id: 2,
            display_mode: "json".to_string(),
            archive_path: landed_path.to_string_lossy().to_string(),
            runtime_path: landed_path.to_string_lossy().to_string(),
            staged_from_runtime_path: None,
            latest_output: None,
        };
        rollback_issue_archive(Some(&landed_archive));
        assert!(
            landed_path.is_file(),
            "pre-existing landed archive must not be deleted on rollback"
        );
    }

    #[test]
    fn infer_data_dir_from_in_memory_connection_uses_isolated_temp_dir() {
        let connection = rusqlite::Connection::open_in_memory().expect("open in-memory sqlite");
        let resolved = infer_data_dir_from_connection(&connection);

        assert!(
            resolved.starts_with(std::env::temp_dir()),
            "expected in-memory fallback under temp dir, got {}",
            resolved.display()
        );
        assert_ne!(resolved, Path::new(".redwhisk"));
        assert_ne!(resolved.file_name(), Some(OsStr::new(".redwhisk")));
    }
}
