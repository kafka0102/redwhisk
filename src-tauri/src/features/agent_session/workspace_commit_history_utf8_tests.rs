//! 已提交历史中文与特殊字符路径 `-z` 解析单测。

use std::fs;
use std::path::Path;

use super::super::workspace::tests::{git, init_git_repo};
use super::{parse_commit_log_z, read_workspace_commit_history};
use crate::types::session_workspace::WorkspaceChangeKind;

fn init_quoted_repo(root: &Path) {
    init_git_repo(root);
    git(root, &["config", "core.quotePath", "true"]);
}

fn write_and_commit(root: &Path, rel_path: &str, content: &str, message: &str) {
    let full_path = root.join(rel_path);
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    fs::write(full_path, content).expect("write file");
    git(root, &["add", "-A"]);
    git(root, &["commit", "-m", message]);
}

fn numbered_lines(first_value: i64) -> String {
    let mut lines = (1..=40)
        .map(|row| format!("const row{row} = {row};\n"))
        .collect::<Vec<_>>();
    lines[0] = format!("const row1 = {first_value};\n");
    lines.concat()
}

#[test]
fn commit_history_preserves_utf8_quotes_and_spaces_with_quote_path_enabled() {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path();
    init_quoted_repo(root);

    let utf8_path = "docs/refs/cases/01-体制夹.md";
    let quoted_path = "docs/中文目录/a \"quote\" file.md";
    write_and_commit(root, utf8_path, "中文内容\n", "add utf8 file");
    write_and_commit(root, quoted_path, "带引号和空格\n", "add quoted file");

    let history = read_workspace_commit_history(root, None, None, None).expect("read history");
    assert_eq!(history.commits.len(), 2);

    let quoted_file = &history.commits[0].files[0];
    assert_eq!(quoted_file.file_path, quoted_path);
    assert_eq!(quoted_file.file_name, "a \"quote\" file.md");
    assert_eq!(quoted_file.old_path, None);
    assert_eq!(quoted_file.kind, WorkspaceChangeKind::Added);
    assert_eq!(quoted_file.status, "A");
    assert!(!quoted_file.file_path.contains("\\344"));

    let utf8_file = &history.commits[1].files[0];
    assert_eq!(utf8_file.file_path, utf8_path);
    assert_eq!(utf8_file.file_name, "01-体制夹.md");
    assert_eq!(utf8_file.old_path, None);
    assert_eq!(utf8_file.kind, WorkspaceChangeKind::Added);
    assert_eq!(utf8_file.status, "A");
    assert!(!utf8_file.file_path.starts_with('"'));
    assert!(!utf8_file.file_path.contains("\\344"));
}

#[test]
fn commit_history_preserves_utf8_rename_and_copy_entries() {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path();
    init_quoted_repo(root);

    let old_rename = "docs/refs/cases/01-旧名.md";
    let new_rename = "docs/refs/cases/02-新名.md";
    let copy_src = "docs/refs/cases/01-原件.md";
    let copy_dst = "docs/refs/cases/02-副本.md";

    write_and_commit(root, old_rename, &numbered_lines(1), "add rename source");
    git(root, &["mv", old_rename, new_rename]);
    fs::write(root.join(new_rename), numbered_lines(2)).expect("modify renamed");
    git(root, &["add", "-A"]);
    git(root, &["commit", "-m", "rename utf8"]);

    write_and_commit(root, copy_src, &numbered_lines(10), "add copy source");
    fs::write(root.join(copy_src), numbered_lines(11)).expect("touch copy source");
    fs::write(root.join(copy_dst), numbered_lines(10)).expect("write copy target");
    git(root, &["add", "-A"]);
    git(root, &["commit", "-m", "copy utf8"]);

    let history = read_workspace_commit_history(root, None, None, None).expect("read history");
    let copy_commit = &history.commits[0];
    let copy_file = copy_commit
        .files
        .iter()
        .find(|file| file.file_path == copy_dst)
        .expect("copy target entry");
    assert_eq!(copy_file.old_path.as_deref(), Some(copy_src));
    assert_eq!(copy_file.file_name, "02-副本.md");
    assert_eq!(copy_file.kind, WorkspaceChangeKind::Copied);

    let rename_commit = &history.commits[2];
    assert_eq!(rename_commit.files.len(), 1);
    let rename_file = &rename_commit.files[0];
    assert_eq!(rename_file.old_path.as_deref(), Some(old_rename));
    assert_eq!(rename_file.file_path, new_rename);
    assert_eq!(rename_file.file_name, "02-新名.md");
    assert_eq!(rename_file.kind, WorkspaceChangeKind::Renamed);
}

#[test]
fn commit_history_handles_empty_and_merge_commits_without_corrupting_neighbors() {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path();
    init_quoted_repo(root);

    let base_path = "docs/中文/基础.md";
    let branch_path = "docs/中文/分支.md";
    let main_path = "docs/中文/主干.md";
    write_and_commit(root, base_path, "base\n", "base commit");
    git(root, &["branch", "-M", "main"]);
    git(root, &["checkout", "-b", "feature"]);
    write_and_commit(root, branch_path, "branch\n", "feature commit");
    git(root, &["checkout", "main"]);
    write_and_commit(root, main_path, "main\n", "main commit");
    git(root, &["commit", "--allow-empty", "-m", "empty commit"]);
    git(
        root,
        &["merge", "--no-ff", "feature", "-m", "merge feature"],
    );

    let history = read_workspace_commit_history(root, None, None, None).expect("read history");
    let by_msg = |msg: &str| {
        history
            .commits
            .iter()
            .find(|commit| commit.message == msg)
            .expect("commit present")
    };

    assert!(by_msg("merge feature").files.is_empty());
    assert!(by_msg("empty commit").files.is_empty());
    assert_eq!(by_msg("main commit").files[0].file_path, main_path);
    assert_eq!(by_msg("feature commit").files[0].file_path, branch_path);
    assert_eq!(by_msg("base commit").files[0].file_path, base_path);
}

#[test]
fn parse_commit_log_z_handles_empty_email_empty_message_and_malformed_records() {
    assert!(parse_commit_log_z(b"").is_empty());

    // 空 %ae 与空 %s 均产生合法空 token，后续字段与文件条目不得错位。
    let valid_with_empties = b"junk\0\
        \x1e\0aaa111\0aaa\0Author\0\01700000000\0\0\
        \nA\0docs/\xe4\xb8\xad\xe6\x96\x87.md\0";
    let entries = parse_commit_log_z(valid_with_empties);
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].hash, "aaa111");
    assert_eq!(entries[0].short_hash, "aaa");
    assert_eq!(entries[0].author_name, "Author");
    assert_eq!(entries[0].author_email, None);
    assert_eq!(entries[0].committed_at_seconds, 1_700_000_000);
    assert_eq!(entries[0].message, "");
    assert_eq!(entries[0].files.len(), 1);
    assert_eq!(entries[0].files[0].file_path, "docs/中文.md");

    // 截断头记录（少于 6 字段）安全跳过，不 panic。
    let truncated = b"\x1e\0bbb222\0bbb\0Author";
    assert!(parse_commit_log_z(truncated).is_empty());

    // 空 hash 记录被跳过，且其后残留的文件条目不得污染上一条合法提交。
    let empty_hash_after_valid = b"\
        \x1e\0ccc333\0ccc\0Alice\0alice@example.com\01700000001\0ok\0\
        \nM\0kept.md\0\
        \x1e\0\0ddd\0Bob\0bob@example.com\01700000002\0bad\0\
        \nA\0should-drop.md\0\
        \x1e\0eee555\0eee\0Carol\0carol@example.com\01700000003\0after\0";
    let parsed = parse_commit_log_z(empty_hash_after_valid);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].hash, "ccc333");
    assert_eq!(parsed[0].author_email.as_deref(), Some("alice@example.com"));
    assert_eq!(parsed[0].files.len(), 1);
    assert_eq!(parsed[0].files[0].file_path, "kept.md");
    assert_eq!(parsed[1].hash, "eee555");
    assert!(parsed[1].files.is_empty());

    // 非法时间戳回落到 0（隔离 .unwrap_or(0) 回落分支）。
    let invalid_ct = b"\x1e\0fff666\0fff\0Dan\0dan@example.com\0not-a-number\0bad ct\0";
    let invalid_ct_entries = parse_commit_log_z(invalid_ct);
    assert_eq!(invalid_ct_entries.len(), 1);
    assert_eq!(invalid_ct_entries[0].committed_at_seconds, 0);
}
