use std::fs;
use std::path::{Path, PathBuf};

use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::agent_session::IssueSessionArchive;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(super) fn rollback_issue_archive(archive: Option<&IssueSessionArchive>) {
    let Some(archive) = archive else {
        return;
    };
    if archive.runtime_path != archive.archive_path {
        remove_issue_log_file(&archive.archive_path);
    }
}

pub(super) fn cleanup_runtime_issue_log(archive: Option<&IssueSessionArchive>) {
    let Some(archive) = archive else {
        return;
    };
    if archive.runtime_path != archive.archive_path {
        remove_issue_log_file(&archive.runtime_path);
    }
}

fn remove_issue_log_file(path: &str) {
    match fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {}
    }
}

pub(super) fn infer_data_dir_from_connection(connection: &rusqlite::Connection) -> PathBuf {
    connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from(".redwhisk"))
}

pub(super) fn open_issue_database(
    data_dir: impl AsRef<Path>,
) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(|error| {
            CommandError::new(CommandErrorCode::IssuePersistenceFailed, "Issue 保存失败。")
                .with_reason("saveFailed")
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;

    Ok(database)
}

#[cfg(test)]
mod tests {
    use super::rollback_issue_archive;
    use crate::features::agent_session::IssueSessionArchive;
    use std::fs;

    #[test]
    fn rollback_issue_archive_removes_temp_archive_and_preserves_landed_archive() {
        let temp = tempfile::tempdir().expect("temp dir");
        let runtime_path = temp.path().join("runtime.jsonl");
        let archive_path = temp.path().join("archive.log");
        fs::write(&runtime_path, b"runtime").expect("write runtime");
        fs::write(&archive_path, b"archive").expect("write archive");

        let temp_archive = IssueSessionArchive {
            archive_path: archive_path.to_string_lossy().to_string(),
            runtime_path: runtime_path.to_string_lossy().to_string(),
            latest_output: None,
        };
        rollback_issue_archive(Some(&temp_archive));
        assert!(!archive_path.exists(), "temporary archive must be removed");
        assert!(runtime_path.exists(), "runtime log must remain on rollback");

        // 已落盘归档（runtime_path == archive_path）在回滚时不得被误删
        let landed_path = temp.path().join("landed.log");
        fs::write(&landed_path, b"landed").expect("write landed");
        let landed_archive = IssueSessionArchive {
            archive_path: landed_path.to_string_lossy().to_string(),
            runtime_path: landed_path.to_string_lossy().to_string(),
            latest_output: None,
        };
        rollback_issue_archive(Some(&landed_archive));
        assert!(
            landed_path.is_file(),
            "pre-existing landed archive must not be deleted on rollback"
        );
    }
}
