//! 未提交变更列表与单文件 Diff 中文路径回归测试。

use std::fs;
use std::path::Path;

use super::super::workspace::read_workspace_changes;
use super::test_support::{commit_all, error_reason, git, init_git_repo, renamed_file_content};
use super::{read_workspace_diff, WorkspaceChangeKind};

fn init_quoted_repo(root: &Path) {
    init_git_repo(root);
    git(root, &["config", "core.quotePath", "true"]);
}

fn write_file(root: &Path, rel_path: &str, content: &str) {
    let full = root.join(rel_path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    fs::write(full, content).expect("write file");
}

#[test]
fn worktree_changes_and_diff_preserve_utf8_paths_with_quote_path_enabled() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_quoted_repo(root);

    let modified_path = "docs/中文目录/已修改.md";
    let old_rename_path = "docs/中文目录/旧名字.md";
    let new_rename_path = "docs/中文目录/新名字.md";
    let deleted_path = "docs/中文目录/已删除.md";
    let staged_added_path = "docs/中文目录/暂存新增.md";
    let untracked_path = "docs/中文目录/未跟踪 \"引号\".md";

    let rename_v1 = renamed_file_content(1);
    let rename_v2 = renamed_file_content(42);
    write_file(root, modified_path, "旧内容\n");
    write_file(root, old_rename_path, &rename_v1);
    write_file(root, deleted_path, "即将删除\n");
    commit_all(root, "base");

    write_file(root, modified_path, "新内容\n");
    git(root, &["mv", old_rename_path, new_rename_path]);
    write_file(root, new_rename_path, &rename_v2);
    fs::remove_file(root.join(deleted_path)).expect("remove deleted");
    write_file(root, staged_added_path, "新增暂存\n");
    git(root, &["add", staged_added_path]);
    write_file(root, untracked_path, "未跟踪内容\n");

    let changes = read_workspace_changes(root).expect("read workspace changes");
    let find_change = |path: &str| {
        changes
            .files
            .iter()
            .find(|item| item.file_path == path)
            .expect("change entry present")
    };

    let untracked_entry = find_change(untracked_path);
    assert_eq!(untracked_entry.file_name, "未跟踪 \"引号\".md");
    assert_eq!(untracked_entry.old_path, None);
    assert_eq!(untracked_entry.kind, WorkspaceChangeKind::Untracked);
    assert!(!untracked_entry.file_path.contains("\\344"));

    let modified_entry = find_change(modified_path);
    assert_eq!(modified_entry.file_name, "已修改.md");
    assert_eq!(modified_entry.kind, WorkspaceChangeKind::Modified);

    let staged_entry = find_change(staged_added_path);
    assert_eq!(staged_entry.file_name, "暂存新增.md");
    assert_eq!(staged_entry.kind, WorkspaceChangeKind::Added);

    let renamed_entry = find_change(new_rename_path);
    assert_eq!(renamed_entry.file_name, "新名字.md");
    assert_eq!(renamed_entry.old_path.as_deref(), Some(old_rename_path));
    assert_eq!(renamed_entry.kind, WorkspaceChangeKind::Renamed);

    let deleted_entry = find_change(deleted_path);
    assert_eq!(deleted_entry.file_name, "已删除.md");
    assert_eq!(deleted_entry.kind, WorkspaceChangeKind::Deleted);

    let untracked_diff = read_workspace_diff(root, untracked_path).expect("untracked diff");
    assert_eq!(untracked_diff.kind, WorkspaceChangeKind::Untracked);
    assert!(untracked_diff.original_content.is_empty());
    assert_eq!(untracked_diff.modified_content, "未跟踪内容\n");

    let modified_diff = read_workspace_diff(root, modified_path).expect("modified diff");
    assert_eq!(modified_diff.kind, WorkspaceChangeKind::Modified);
    assert_eq!(modified_diff.original_content, "旧内容\n");
    assert_eq!(modified_diff.modified_content, "新内容\n");

    let staged_diff = read_workspace_diff(root, staged_added_path).expect("staged diff");
    assert_eq!(staged_diff.kind, WorkspaceChangeKind::Added);
    assert!(staged_diff.original_content.is_empty());
    assert_eq!(staged_diff.modified_content, "新增暂存\n");

    let rename_diff = read_workspace_diff(root, new_rename_path).expect("rename diff");
    assert_eq!(rename_diff.file_path, new_rename_path);
    assert_eq!(rename_diff.old_path.as_deref(), Some(old_rename_path));
    assert_eq!(rename_diff.kind, WorkspaceChangeKind::Renamed);
    assert_eq!(rename_diff.original_content, rename_v1);
    assert_eq!(rename_diff.modified_content, rename_v2);

    let deleted_diff = read_workspace_diff(root, deleted_path).expect("deleted diff");
    assert_eq!(deleted_diff.kind, WorkspaceChangeKind::Deleted);
    assert_eq!(deleted_diff.original_content, "即将删除\n");
    assert!(deleted_diff.modified_content.is_empty());

    assert_eq!(
        error_reason(read_workspace_diff(root, old_rename_path)),
        "fileNoUncommittedChanges"
    );
}
