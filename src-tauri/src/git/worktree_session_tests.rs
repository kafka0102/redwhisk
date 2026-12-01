use std::fs;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;

use super::{
    branch_exists, create_worktree_for_branch, list_local_branches,
    prune_and_delete_branch_if_exists,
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
