use std::path::{Component, Path, PathBuf};

use crate::types::agent_session::AgentSessionStatus;

const SESSION_LOG_DIR_NAME: &str = "session-logs";
const SESSION_ARCHIVE_LOG_DIR_NAME: &str = "archive";

fn normalize_lexical_without_parent(path: &Path) -> Option<PathBuf> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => return None,
            Component::CurDir => {}
            other => normalized.push(other.as_os_str()),
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(rest) = normalized.strip_prefix("/private/var") {
        return Some(Path::new("/var").join(rest));
    }
    Some(normalized)
}

pub(crate) fn is_archived_issue_log_path_lexical(data_dir: &Path, log_path: &str) -> bool {
    if log_path.split(['/', '\\']).any(|segment| segment == "..") {
        return false;
    }
    let archive_root = data_dir
        .join(SESSION_LOG_DIR_NAME)
        .join(SESSION_ARCHIVE_LOG_DIR_NAME);
    let (Some(norm_root), Some(norm_target)) = (
        normalize_lexical_without_parent(&archive_root),
        normalize_lexical_without_parent(Path::new(log_path)),
    ) else {
        return false;
    };
    norm_target.starts_with(&norm_root) && norm_target != norm_root
}

pub(crate) fn is_completed_standalone_session_lexical(
    data_dir: &Path,
    status: AgentSessionStatus,
    issue_id: Option<i64>,
    log_path: &str,
) -> bool {
    issue_id.is_none()
        && status == AgentSessionStatus::Closed
        && is_archived_issue_log_path_lexical(data_dir, log_path)
}

#[cfg(test)]
#[path = "log_path_lexical_tests.rs"]
mod tests;
