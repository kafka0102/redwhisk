//! 提交内单文件差异的定向取数：只读取该提交里目标路径的变更条目。

use std::path::Path;

use crate::types::errors::CommandError;
use crate::types::session_workspace::{WorkspaceChangeKind, WorkspaceCommitChangedFile};

use super::workspace::{
    change_kind_from_commit_status, file_name_from_path, literal_pathspec, run_git_bytes,
    validate_workspace_relative_path,
};
use super::workspace_diff::{classify_rename_role, RenameRole};

fn strip_leading_line_breaks(mut bytes: &[u8]) -> &[u8] {
    while let Some(first) = bytes.first() {
        if matches!(first, b'\n' | b'\r') {
            bytes = &bytes[1..];
        } else {
            break;
        }
    }
    bytes
}

/// 解析 `--name-status -z` 流中的单个文件变更条目。
///
/// 调用方先取出状态 token 传入 `status_raw`，本函数按状态类别从 `tokens` 消费
/// 1 个路径（非 `R`/`C`）或 2 个路径（`R`/`C` 依次为 `old_path`、`new_path`）。
pub(super) fn parse_name_status_z_entry<'a, I>(
    status_raw: &[u8],
    tokens: &mut I,
) -> Option<WorkspaceCommitChangedFile>
where
    I: Iterator<Item = &'a [u8]>,
{
    let status_bytes = strip_leading_line_breaks(status_raw);
    if status_bytes.is_empty() {
        return None;
    }
    let status_str = std::str::from_utf8(status_bytes).ok()?;
    let status = status_str.chars().next()?.to_string();
    let (old_path, file_path) = if matches!(status.as_str(), "R" | "C") {
        let old_bytes = tokens.next()?;
        let new_bytes = tokens.next()?;
        if old_bytes.is_empty() || new_bytes.is_empty() {
            return None;
        }
        (
            Some(String::from_utf8_lossy(old_bytes).to_string()),
            String::from_utf8_lossy(new_bytes).to_string(),
        )
    } else {
        let path_bytes = tokens.next()?;
        if path_bytes.is_empty() {
            return None;
        }
        (None, String::from_utf8_lossy(path_bytes).to_string())
    };

    Some(WorkspaceCommitChangedFile {
        file_name: file_name_from_path(&file_path),
        file_path,
        old_path,
        kind: change_kind_from_commit_status(&status),
        status,
    })
}

/// 解析完整的 `git diff-tree --name-status -z` 字节输出。
pub(super) fn parse_name_status_z_entries(output: &[u8]) -> Vec<WorkspaceCommitChangedFile> {
    let mut tokens = output.split(|byte| *byte == b'\0');
    let mut entries = Vec::new();
    while let Some(status_raw) = tokens.next() {
        if let Some(entry) = parse_name_status_z_entry(status_raw, &mut tokens) {
            entries.push(entry);
        }
    }
    entries
}

/// 提交内变更条目。二进制由 blob 内容读取判定，不在此结构上。
pub(super) struct CommitChange {
    pub(super) file_path: String,
    pub(super) old_path: Option<String>,
    pub(super) kind: WorkspaceChangeKind,
}

/// 按路径定向读取提交内变更条目。
///
/// 原实现用 `read_commit_changed_files` 取该提交的全部变更文件再 `find`。这里把
/// pathspec 限定到目标路径，`--name-status -M -C -z` 的其余语义保持一致。
pub(super) fn read_commit_change(
    root: &Path,
    commit_hash: &str,
    file_path: &str,
) -> Result<Option<CommitChange>, CommandError> {
    validate_workspace_relative_path(file_path)?;
    let output = run_git_bytes(
        root,
        &[
            "diff-tree",
            "--root",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "-C",
            "-z",
            commit_hash,
            "--",
            &literal_pathspec(file_path),
        ],
    )?;
    let Some(change) = parse_name_status_z_entries(&output)
        .into_iter()
        .find(|change| change.file_path == file_path)
    else {
        return Ok(None);
    };

    // 与工作区路径同理：限定 pathspec 后 git 无法检测重命名，`-M -C` 的 R / C 会被拆成
    // A / D。只在可能被拆开的 A / D 上补一次该提交的 R / C 查询。
    if matches!(
        change.kind,
        WorkspaceChangeKind::Added | WorkspaceChangeKind::Deleted
    ) {
        match resolve_commit_rename(root, commit_hash, file_path)? {
            RenameRole::Target { kind, old_path } => {
                return Ok(Some(CommitChange {
                    file_path: change.file_path,
                    old_path: Some(old_path),
                    kind,
                }));
            }
            RenameRole::Source => return Ok(None),
            RenameRole::None => {}
        }
    }

    Ok(Some(CommitChange {
        file_path: change.file_path,
        old_path: change.old_path,
        kind: change.kind,
    }))
}

fn resolve_commit_rename(
    root: &Path,
    commit_hash: &str,
    file_path: &str,
) -> Result<RenameRole, CommandError> {
    // 与旧实现 read_commit_changed_files 同一套 `-M -C` 语义，只把结果裁到 R / C，
    // 因此它能命中的重命名 / 复制与全量列表完全一致。
    let output = run_git_bytes(
        root,
        &[
            "diff-tree",
            "--root",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "-C",
            "-z",
            "--diff-filter=RC",
            commit_hash,
        ],
    )?;

    Ok(classify_rename_role(
        commit_rename_entries(&output),
        file_path,
    ))
}

/// 解析 `git diff-tree --name-status -r -M -C -z --diff-filter=RC` 的输出。
fn commit_rename_entries(output: &[u8]) -> Vec<(WorkspaceChangeKind, String, String)> {
    let mut entries = Vec::new();
    for change in parse_name_status_z_entries(output) {
        if let Some(old_path) = change.old_path {
            entries.push((change.kind, old_path, change.file_path));
        }
    }

    entries
}
