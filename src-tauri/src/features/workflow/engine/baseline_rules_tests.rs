use std::fs;
use std::path::Path;

use super::baseline_rules::{is_valid_git_sha, resolve_git_head_sha};
use super::runtime_test_fixtures::run_git;

pub(super) fn write_and_commit(repo: &Path, rel: &str, content: &str, msg: &str) {
    let target = repo.join(rel);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(&target, content).expect("write file");
    run_git(repo, &["add", rel]);
    run_git(repo, &["commit", "-m", msg]);
}

pub(super) fn git_head(repo: &Path) -> String {
    let out = std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo)
        .output()
        .expect("git rev-parse");
    assert!(out.status.success());
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[test]
fn is_valid_git_sha_enforces_40_ascii_hex_chars() {
    let valid = "0123456789abcdef0123456789abcdef01234567";
    assert!(is_valid_git_sha(valid));
    assert!(!is_valid_git_sha(&valid[..39]));
    assert!(!is_valid_git_sha(&format!("{valid}a")));
    assert!(!is_valid_git_sha(&format!("{}g", &valid[..39])));
}

#[test]
fn resolve_git_head_sha_handles_valid_repo_and_non_git_dir() {
    let root = tempfile::tempdir().expect("tempdir");
    let repo = root.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    run_git(&repo, &["init", "-b", "main"]);
    assert_eq!(resolve_git_head_sha(&repo.to_string_lossy()), None);

    run_git(&repo, &["config", "user.name", "Test"]);
    run_git(&repo, &["config", "user.email", "t@redwhisk.local"]);
    write_and_commit(&repo, "README.md", "hi\n", "init");
    let expected = git_head(&repo);
    assert_eq!(
        resolve_git_head_sha(&repo.to_string_lossy()),
        Some(expected)
    );

    let plain = root.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    assert_eq!(resolve_git_head_sha(&plain.to_string_lossy()), None);
    assert_eq!(resolve_git_head_sha(""), None);
    assert_eq!(
        resolve_git_head_sha(&root.path().join("missing").to_string_lossy()),
        None
    );
}
