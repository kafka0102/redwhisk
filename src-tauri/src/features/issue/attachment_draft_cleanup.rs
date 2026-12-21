use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::types::issue::IssueAttachmentInput;

pub(super) const ISSUE_ATTACHMENT_DRAFTS_DIR_NAME: &str = "issue-attachment-drafts";
pub const ATTACHMENT_DRAFT_TTL_SECS: u64 = 24 * 3600;

/// 提取经 `persist_new_attachments` 消费的附件源路径（需同时携带 `temp_token` 与 `source_path`）。
pub(super) fn consumed_attachment_source_paths(
    attachments: &[IssueAttachmentInput],
) -> Vec<PathBuf> {
    attachments
        .iter()
        .filter(|attachment| attachment.temp_token.is_some())
        .filter_map(|attachment| attachment.source_path.as_deref().map(PathBuf::from))
        .collect()
}

/// 删除已提交或已拷贝消费的草稿源文件；仅删除 `<data_dir>/issue-attachment-drafts` 一层内的常规文件，单文件删除失败容错忽略。
pub fn cleanup_consumed_attachment_drafts(data_dir: &Path, source_paths: &[PathBuf]) {
    if source_paths.is_empty() {
        return;
    }
    let Ok(draft_dir) = fs::canonicalize(data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME)) else {
        return;
    };
    for source_path in source_paths {
        let Ok(meta) = fs::symlink_metadata(source_path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let Ok(canonical_source) = fs::canonicalize(source_path) else {
            continue;
        };
        if canonical_source.parent() != Some(draft_dir.as_path()) {
            continue;
        }
        let _ = fs::remove_file(canonical_source);
    }
}

/// 启动时清理 `<data_dir>/issue-attachment-drafts` 一层内修改时间早于 `now - max_age` 的常规文件，返回成功删除数量。
pub fn purge_expired_attachment_drafts(
    data_dir: &Path,
    now: SystemTime,
    max_age: Duration,
) -> usize {
    let Some(cutoff) = now.checked_sub(max_age) else {
        return 0;
    };
    let Ok(entries) = fs::read_dir(data_dir.join(ISSUE_ATTACHMENT_DRAFTS_DIR_NAME)) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if modified < cutoff && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}
