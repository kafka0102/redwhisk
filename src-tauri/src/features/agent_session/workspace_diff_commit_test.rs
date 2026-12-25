//! 单文件差异定向取数：提交内侧单测。

use std::fs;

use crate::types::session_workspace::WorkspacePreviewKind;

use super::test_support::{
    commit_all, error_reason, git, head_hash, init_git_repo, renamed_file_content,
};
use super::*;

#[test]
fn commit_diff_reads_target_file_with_unrelated_changes_present() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_git_repo(root);
    fs::write(root.join("target.ts"), "const title = 'old';\n").expect("write target");
    fs::write(root.join("unrelated.ts"), "const other = 'old';\n").expect("write unrelated");
    commit_all(root, "base");
    fs::write(root.join("target.ts"), "const title = 'new';\n").expect("modify target");
    fs::write(root.join("unrelated.ts"), "const other = 'new';\n").expect("modify unrelated");
    fs::write(root.join("added.ts"), "const added = true;\n").expect("write added");
    commit_all(root, "update");
    let commit_hash = head_hash(root);

    let diff = read_workspace_commit_diff(root, &commit_hash, "target.ts").expect("read diff");

    assert_eq!(diff.file_path, "target.ts");
    assert_eq!(diff.kind, WorkspaceChangeKind::Modified);
    assert_eq!(diff.original_content, "const title = 'old';\n");
    assert_eq!(diff.modified_content, "const title = 'new';\n");
    assert_eq!(diff.language, Some("typescript".to_string()));
    assert!(!diff.is_binary);
    assert!(!diff.is_too_large);

    assert_eq!(
        error_reason(read_workspace_commit_diff(root, &commit_hash, "keep.ts")),
        "fileNotInCommit"
    );
}

#[test]
fn commit_diff_reads_root_commit_with_empty_original() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_git_repo(root);
    fs::write(root.join("first.ts"), "const first = 1;\n").expect("write first");
    commit_all(root, "root");
    let commit_hash = head_hash(root);

    let diff = read_workspace_commit_diff(root, &commit_hash, "first.ts").expect("read diff");

    assert_eq!(diff.kind, WorkspaceChangeKind::Added);
    assert!(diff.original_content.is_empty());
    assert_eq!(diff.modified_content, "const first = 1;\n");
    assert!(!diff.is_binary);
}

#[test]
fn commit_diff_reads_rename_original_from_old_path() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_git_repo(root);
    let original = renamed_file_content(1);
    let modified = renamed_file_content(99);
    fs::write(root.join("old-name.ts"), &original).expect("write old");
    commit_all(root, "base");
    git(root, &["mv", "old-name.ts", "new-name.ts"]);
    fs::write(root.join("new-name.ts"), &modified).expect("modify renamed");
    commit_all(root, "rename");
    let commit_hash = head_hash(root);

    let diff = read_workspace_commit_diff(root, &commit_hash, "new-name.ts").expect("read diff");

    assert_eq!(diff.file_path, "new-name.ts");
    assert_eq!(diff.old_path.as_deref(), Some("old-name.ts"));
    assert_eq!(diff.kind, WorkspaceChangeKind::Renamed);
    assert_eq!(diff.original_content, original);
    assert_eq!(diff.modified_content, modified);

    assert_eq!(
        error_reason(read_workspace_commit_diff(
            root,
            &commit_hash,
            "old-name.ts"
        )),
        "fileNotInCommit"
    );
}

#[test]
fn commit_diff_reads_deleted_and_binary_entries() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_git_repo(root);
    fs::write(root.join("gone.ts"), "const gone = 1;\n").expect("write gone");
    fs::write(root.join("logo.png"), b"\x89PNG\r\n\x1a\n").expect("write image");
    commit_all(root, "base");
    fs::remove_file(root.join("gone.ts")).expect("remove gone");
    fs::write(root.join("logo.png"), b"\x89PNG\r\n\x1a\n\x00binary").expect("modify image");
    commit_all(root, "update");
    let commit_hash = head_hash(root);

    let deleted =
        read_workspace_commit_diff(root, &commit_hash, "gone.ts").expect("read deleted diff");
    assert_eq!(deleted.kind, WorkspaceChangeKind::Deleted);
    assert_eq!(deleted.original_content, "const gone = 1;\n");
    assert!(deleted.modified_content.is_empty());

    let binary =
        read_workspace_commit_diff(root, &commit_hash, "logo.png").expect("read binary diff");
    assert_eq!(binary.preview_kind, Some(WorkspacePreviewKind::Image));
    assert!(!binary.original_preview_bytes_base64.is_empty());
    assert!(!binary.modified_preview_bytes_base64.is_empty());
    assert!(binary.original_content.is_empty());
    assert!(binary.modified_content.is_empty());
}

fn init_quoted_repo(root: &std::path::Path) {
    init_git_repo(root);
    git(root, &["config", "core.quotePath", "true"]);
}

fn write_file_with_dirs(root: &std::path::Path, rel_path: &str, content: &str) {
    let full = root.join(rel_path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    fs::write(full, content).expect("write file");
}

#[test]
fn commit_diff_reads_utf8_and_quoted_paths_with_quote_path_enabled() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_quoted_repo(root);

    let root_utf8 = "docs/refs/cases/01-体制夹.md";
    write_file_with_dirs(root, root_utf8, "根提交中文\n");
    commit_all(root, "root utf8");
    let root_commit = head_hash(root);

    let root_diff =
        read_workspace_commit_diff(root, &root_commit, root_utf8).expect("read root utf8 diff");
    assert_eq!(root_diff.file_path, root_utf8);
    assert_eq!(root_diff.kind, WorkspaceChangeKind::Added);
    assert!(root_diff.original_content.is_empty());
    assert_eq!(root_diff.modified_content, "根提交中文\n");

    let quoted_utf8 = "docs/中文目录/a \"quote\" file.md";
    write_file_with_dirs(root, quoted_utf8, "修改前\n");
    commit_all(root, "add quoted");
    write_file_with_dirs(root, quoted_utf8, "修改后\n");
    commit_all(root, "modify quoted");
    let modify_commit = head_hash(root);

    let mod_diff = read_workspace_commit_diff(root, &modify_commit, quoted_utf8)
        .expect("read modified quoted diff");
    assert_eq!(mod_diff.file_path, quoted_utf8);
    assert_eq!(mod_diff.kind, WorkspaceChangeKind::Modified);
    assert_eq!(mod_diff.original_content, "修改前\n");
    assert_eq!(mod_diff.modified_content, "修改后\n");
}

#[test]
fn commit_diff_reads_utf8_rename_copy_delete_and_missing_paths() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path();
    init_quoted_repo(root);

    let old_rename = "docs/refs/cases/01-旧名.md";
    let new_rename = "docs/refs/cases/02-新名.md";
    let original = renamed_file_content(1);
    let modified = renamed_file_content(99);
    write_file_with_dirs(root, old_rename, &original);
    commit_all(root, "base rename");

    git(root, &["mv", old_rename, new_rename]);
    write_file_with_dirs(root, new_rename, &modified);
    commit_all(root, "rename utf8");
    let rename_commit = head_hash(root);

    let rename_diff =
        read_workspace_commit_diff(root, &rename_commit, new_rename).expect("read rename diff");
    assert_eq!(rename_diff.file_path, new_rename);
    assert_eq!(rename_diff.old_path.as_deref(), Some(old_rename));
    assert_eq!(rename_diff.kind, WorkspaceChangeKind::Renamed);
    assert_eq!(rename_diff.original_content, original);
    assert_eq!(rename_diff.modified_content, modified);
    assert_eq!(
        error_reason(read_workspace_commit_diff(root, &rename_commit, old_rename)),
        "fileNotInCommit"
    );

    let copy_src = "docs/refs/cases/01-原件.md";
    let copy_dst = "docs/refs/cases/02-副本.md";
    let src_v1 = renamed_file_content(10);
    let src_v2 = renamed_file_content(11);
    write_file_with_dirs(root, copy_src, &src_v1);
    commit_all(root, "base copy");
    write_file_with_dirs(root, copy_src, &src_v2);
    write_file_with_dirs(root, copy_dst, &src_v1);
    commit_all(root, "copy utf8");
    let copy_commit = head_hash(root);

    let copy_diff =
        read_workspace_commit_diff(root, &copy_commit, copy_dst).expect("read copy diff");
    assert_eq!(copy_diff.file_path, copy_dst);
    assert_eq!(copy_diff.old_path.as_deref(), Some(copy_src));
    assert_eq!(copy_diff.kind, WorkspaceChangeKind::Copied);
    assert_eq!(copy_diff.original_content, src_v1);
    assert_eq!(copy_diff.modified_content, src_v1);

    let delete_path = "docs/refs/cases/03-待删.md";
    write_file_with_dirs(root, delete_path, "删除前内容\n");
    commit_all(root, "add delete target");
    fs::remove_file(root.join(delete_path)).expect("remove file");
    commit_all(root, "delete utf8");
    let delete_commit = head_hash(root);

    let delete_diff =
        read_workspace_commit_diff(root, &delete_commit, delete_path).expect("read delete diff");
    assert_eq!(delete_diff.kind, WorkspaceChangeKind::Deleted);
    assert_eq!(delete_diff.original_content, "删除前内容\n");
    assert!(delete_diff.modified_content.is_empty());
    assert_eq!(
        error_reason(read_workspace_commit_diff(
            root,
            &delete_commit,
            "docs/refs/cases/不存在.md"
        )),
        "fileNotInCommit"
    );
}

#[test]
fn parse_name_status_z_entries_handles_crlf_empty_tokens_and_truncation() {
    use super::super::workspace_diff_commit::parse_name_status_z_entries;

    // 剥离前导 \r 与 \n，跳过空 token，保留中文路径与后续条目。
    let mixed = b"\0\r\nM\0docs/\xe4\xb8\xad\xe6\x96\x87.md\0\0A\0a.md\0\
        \nR100\0old.md\0new.md\0C090\0src.md\0dst.md\0";
    let entries = parse_name_status_z_entries(mixed);
    assert_eq!(entries.len(), 4);
    assert_eq!(entries[0].file_path, "docs/中文.md");
    assert_eq!(entries[0].file_name, "中文.md");
    assert_eq!(entries[0].kind, WorkspaceChangeKind::Modified);
    assert_eq!(entries[1].file_path, "a.md");
    assert_eq!(entries[1].kind, WorkspaceChangeKind::Added);
    assert_eq!(entries[2].old_path.as_deref(), Some("old.md"));
    assert_eq!(entries[2].file_path, "new.md");
    assert_eq!(entries[2].kind, WorkspaceChangeKind::Renamed);
    assert_eq!(entries[3].old_path.as_deref(), Some("src.md"));
    assert_eq!(entries[3].file_path, "dst.md");
    assert_eq!(entries[3].kind, WorkspaceChangeKind::Copied);

    // 截断与空路径/非法 UTF-8 状态均安全丢弃。
    assert!(parse_name_status_z_entries(b"").is_empty());
    assert!(parse_name_status_z_entries(b"M").is_empty());
    assert!(parse_name_status_z_entries(b"M\0\0").is_empty());
    assert!(parse_name_status_z_entries(b"R100\0only-old.md").is_empty());
    assert!(parse_name_status_z_entries(b"R100\0only-old.md\0\0").is_empty());
    assert!(parse_name_status_z_entries(b"R100\0\0only-new.md\0").is_empty());
    assert!(parse_name_status_z_entries(b"C090\0only-src.md").is_empty());
    assert!(parse_name_status_z_entries(b"\xff\0bad-status.md\0").is_empty());
}
