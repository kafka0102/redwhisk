use std::fs;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;

use super::{
    branch_exists, create_worktree_for_branch, is_additional_worktree, is_additional_worktree_with,
    list_local_branches, prune_and_delete_branch_if_exists, GitWorktreeError,
};

#[test]
fn list_local_branches_filters_issue_and_session_worktree_branches() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("repo");
    create_repo(&repo_dir);
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write");
    git(&repo_dir, &["add", "base.txt"]);
    git(&repo_dir, &["commit", "-m", "initial"]);
    git(&repo_dir, &["branch", "feature-keep"]);
    git(&repo_dir, &["branch", "issue-1-repo"]);
    git(&repo_dir, &["branch", "session-1-repo"]);
    git(&repo_dir, &["branch", "session-notes"]);

    let info = list_local_branches(&repo_dir).expect("list branches");
    assert!(info.local_branches.contains(&"main".to_string()));
    assert!(info.local_branches.contains(&"feature-keep".to_string()));
    assert!(info.local_branches.contains(&"session-notes".to_string()));
    assert!(!info.local_branches.contains(&"issue-1-repo".to_string()));
    assert!(!info.local_branches.contains(&"session-1-repo".to_string()));
}

#[test]
fn create_worktree_for_branch_and_prune_delete_missing_worktree_branch() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_root = temp_dir.path().join("worktrees");
    create_repo(&repo_dir);
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write");
    git(&repo_dir, &["add", "base.txt"]);
    git(&repo_dir, &["commit", "-m", "initial"]);

    let created =
        create_worktree_for_branch(&repo_dir, &worktree_root, "session-1-redwhisk", "main")
            .expect("create worktree");
    assert!(Path::new(&created.workspace_path).is_dir());
    assert!(branch_exists(&repo_dir, "session-1-redwhisk").expect("branch exists"));

    fs::remove_dir_all(&created.workspace_path).expect("remove dir manually");
    prune_and_delete_branch_if_exists(&repo_dir, "session-1-redwhisk")
        .expect("prune and delete branch");
    assert!(!branch_exists(&repo_dir, "session-1-redwhisk").expect("branch deleted"));
}

#[test]
fn is_additional_worktree_detects_main_linked_and_subdirs_in_one_rev_parse() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("repo");
    let worktree_root = temp_dir.path().join("worktrees");
    create_repo(&repo_dir);
    fs::create_dir_all(repo_dir.join("nested")).expect("create subdir");
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write");
    git(&repo_dir, &["add", "base.txt"]);
    git(&repo_dir, &["commit", "-m", "initial"]);

    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "session-2-repo", "main")
        .expect("create worktree");
    let wt_subdir = Path::new(&created.workspace_path).join("nested");
    fs::create_dir_all(&wt_subdir).expect("create wt subdir");

    assert!(!is_additional_worktree(&repo_dir).expect("main repo"));
    assert!(!is_additional_worktree(repo_dir.join("nested")).expect("main subdir"));
    assert!(is_additional_worktree(&created.workspace_path).expect("linked worktree"));
    assert!(is_additional_worktree(&wt_subdir).expect("linked subdir"));

    let mut calls = Vec::new();
    let result = is_additional_worktree_with(&repo_dir, |_, args| {
        calls.push(args.iter().map(|s| (*s).to_string()).collect::<Vec<_>>());
        Ok("/wt/.git/worktrees/s\n/repo/.git".to_string())
    })
    .expect("single call succeeds");
    assert!(result);
    assert_eq!(
        calls,
        vec![vec![
            "rev-parse",
            "--path-format=absolute",
            "--git-dir",
            "--git-common-dir",
        ]]
    );

    for bad_output in ["", "/only-one", "/a\n", "\n/b", "/a\n   ", "/a\n/b\n/c"] {
        let err = is_additional_worktree_with(&repo_dir, |_, _| Ok(bad_output.to_string()))
            .expect_err("malformed rev-parse output must fail");
        assert!(
            matches!(err, GitWorktreeError::GitCommandFailed { .. }),
            "unexpected error for {bad_output:?}: {err:?}"
        );
    }
}

fn create_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    git(repo_dir, &["checkout", "-b", "main"]);
}

fn git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
}
