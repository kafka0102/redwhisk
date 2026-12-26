use std::fs;
use std::path::Path;

use super::workspace::validate_workspace_relative_path;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::{
    WorkspaceFileExistenceBatchResponse, WorkspaceFileExistenceEntry,
};

/// 批量校验工作区相对路径是否为工作区内存在的普通文件。
///
/// 仅对工作区根目录执行一次 `canonicalize`；单路径不合法（空、绝对、`..`）、
/// 越界软链、目录或不存在时均返回 `exists: false` 并保持输入顺序，不中断整批。
pub(super) fn stat_workspace_files_existence(
    root: &Path,
    file_paths: &[String],
) -> Result<WorkspaceFileExistenceBatchResponse, CommandError> {
    let canonical_root = fs::canonicalize(root).map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Workspace path is not accessible.",
        )
        .with_reason("repoPathInaccessible")
        .with_detail(
            ErrorDetail::new("WorkspaceRoot")
                .with_value("path", root.to_string_lossy().to_string()),
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    let mut entries = Vec::with_capacity(file_paths.len());
    for file_path in file_paths {
        let exists = is_existing_workspace_file(root, &canonical_root, file_path);
        entries.push(WorkspaceFileExistenceEntry {
            file_path: file_path.clone(),
            exists,
        });
    }

    Ok(WorkspaceFileExistenceBatchResponse { entries })
}

fn is_existing_workspace_file(root: &Path, canonical_root: &Path, file_path: &str) -> bool {
    let Ok(relative_path) = validate_workspace_relative_path(file_path) else {
        return false;
    };
    let joined_path = root.join(relative_path);
    let Ok(canonical_path) = fs::canonicalize(&joined_path) else {
        return false;
    };
    if !canonical_path.starts_with(canonical_root) {
        return false;
    }
    fs::metadata(&canonical_path).is_ok_and(|metadata| metadata.is_file())
}
