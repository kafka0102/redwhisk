use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::{tempdir, TempDir};

use crate::git::checkout_branch::{checkout_branch, CheckoutTargetKind};
use crate::git::create_branch::create_and_checkout_branch;
use crate::git::worktree::{
    cleanup_worktree, create_worktree_for_branch, list_code_workspaces,
    prune_and_delete_branch_if_exists, recreate_issue_worktree_from_base,
    restore_worktree_for_branch,
};

use super::find_linked_worktree;

struct RepoFixture {
    _temp: TempDir,
    repo: PathBuf,
    worktrees: PathBuf,
}

fn setup_repo() -> RepoFixture {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktrees = temp.path().join("worktrees");
    init_git_repo(&repo);
    write_commit(&repo, "base.txt", "base\n", "initial");
    git(&repo, &["branch", "-M", "main"]);
    RepoFixture {
        _temp: temp,
        repo,
        worktrees,
    }
}

fn init_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
}

fn write_commit(repo_dir: &Path, path: &str, contents: &str, message: &str) {
    fs::write(repo_dir.join(path), contents).expect("write");
    git(repo_dir, &["add", path]);
    git(repo_dir, &["commit", "-m", message]);
}

fn git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn create_worktree_for_branch_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 1);

    create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-create", "main")
        .expect("create worktree");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after create");
    assert_eq!(after.len(), 2);
    assert!(after.iter().any(|root| root.branch == "wt-create"));
}

#[test]
fn cleanup_worktree_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let created =
        create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-cleanup", "main")
            .expect("create worktree");
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 2);

    cleanup_worktree(
        &fixture.repo,
        &created.workspace_path,
        &created.workspace_branch,
    )
    .expect("cleanup worktree");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after cleanup");
    assert_eq!(after.len(), 1);
    assert!(!after.iter().any(|root| root.branch == "wt-cleanup"));
}

#[test]
fn prune_and_delete_branch_if_exists_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let created = create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-prune", "main")
        .expect("create worktree");
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 2);

    fs::remove_dir_all(&created.workspace_path).expect("remove worktree dir");
    prune_and_delete_branch_if_exists(&fixture.repo, "wt-prune").expect("prune");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after prune");
    assert_eq!(after.len(), 1);
    assert!(!after.iter().any(|root| root.branch == "wt-prune"));
}

#[test]
fn restore_worktree_for_branch_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let created =
        create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-restore", "main")
            .expect("create worktree");
    fs::remove_dir_all(&created.workspace_path).expect("remove worktree dir");
    git(&fixture.repo, &["worktree", "prune"]);

    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 1);

    restore_worktree_for_branch(&fixture.repo, &created.workspace_path, "wt-restore")
        .expect("restore worktree");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after restore");
    assert_eq!(after.len(), 2);
    assert!(after.iter().any(|root| root.branch == "wt-restore"));
}

#[test]
fn recreate_issue_worktree_from_base_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let created =
        create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-recreate", "main")
            .expect("create worktree");
    fs::remove_dir_all(&created.workspace_path).expect("remove worktree dir");
    git(&fixture.repo, &["worktree", "prune"]);

    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 1);

    recreate_issue_worktree_from_base(
        &fixture.repo,
        &created.workspace_path,
        "wt-recreate",
        "main",
    )
    .expect("recreate worktree");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after recreate");
    assert_eq!(after.len(), 2);
    assert!(after.iter().any(|root| root.branch == "wt-recreate"));
}

#[test]
fn checkout_branch_local_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    git(&fixture.repo, &["branch", "feature-local"]);
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before[0].branch, "main");

    checkout_branch(&fixture.repo, CheckoutTargetKind::Local, "feature-local")
        .expect("checkout local");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after local checkout");
    assert_eq!(after[0].branch, "feature-local");
}

#[test]
fn checkout_branch_remote_tracking_invalidates_cached_workspaces() {
    let temp = tempdir().expect("temp dir");
    let seed = temp.path().join("seed");
    let bare = temp.path().join("remote.git");
    let local = temp.path().join("local");

    init_git_repo(&seed);
    write_commit(&seed, "base.txt", "base\n", "initial");
    git(&seed, &["branch", "-M", "main"]);
    git(
        temp.path(),
        &[
            "clone",
            "--bare",
            seed.to_string_lossy().as_ref(),
            bare.to_string_lossy().as_ref(),
        ],
    );
    git(
        temp.path(),
        &[
            "clone",
            bare.to_string_lossy().as_ref(),
            local.to_string_lossy().as_ref(),
        ],
    );
    git(&seed, &["checkout", "-b", "remote-only"]);
    write_commit(&seed, "remote.txt", "remote\n", "remote branch");
    git(
        &seed,
        &["push", bare.to_string_lossy().as_ref(), "remote-only"],
    );
    git(&local, &["fetch", "--all"]);

    let before = list_code_workspaces(&local).expect("warm cache");
    assert_eq!(before[0].branch, "main");

    checkout_branch(&local, CheckoutTargetKind::Remote, "origin/remote-only")
        .expect("checkout remote tracking branch");

    let after = list_code_workspaces(&local).expect("fresh after remote checkout");
    assert_eq!(after[0].branch, "remote-only");
}

#[test]
fn create_and_checkout_branch_invalidates_cached_workspaces() {
    let fixture = setup_repo();
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before[0].branch, "main");

    create_and_checkout_branch(&fixture.repo, "feature-new").expect("create branch");

    let after = list_code_workspaces(&fixture.repo).expect("fresh after create branch");
    assert_eq!(after[0].branch, "feature-new");
}

#[test]
fn find_linked_worktree_refreshes_stale_cache_after_native_git_worktree_add() {
    let fixture = setup_repo();
    let before = list_code_workspaces(&fixture.repo).expect("warm cache");
    assert_eq!(before.len(), 1);

    let new_wt = fixture.worktrees.join("wt-native");
    fs::create_dir_all(&fixture.worktrees).expect("create worktrees dir");
    let new_wt_str = new_wt.to_string_lossy().into_owned();
    git(
        &fixture.repo,
        &["worktree", "add", "-b", "wt-native", &new_wt_str, "main"],
    );

    let found = find_linked_worktree(&fixture.repo, &new_wt)
        .expect("find linked worktree")
        .expect("stale cache should be invalidated and refreshed");
    assert!(!found.is_project_root);
    assert_eq!(found.branch, "wt-native");
    assert_eq!(
        Path::new(&found.path)
            .canonicalize()
            .expect("canonical found path"),
        new_wt.canonicalize().expect("canonical target path")
    );
}

#[test]
fn find_linked_worktree_matches_linked_worktree_and_rejects_project_root_and_outside_dir() {
    let fixture = setup_repo();
    let linked_wt = fixture.worktrees.join("wt-existing");
    fs::create_dir_all(&fixture.worktrees).expect("create worktrees dir");
    let linked_wt_str = linked_wt.to_string_lossy().into_owned();
    git(
        &fixture.repo,
        &[
            "worktree",
            "add",
            "-b",
            "wt-existing",
            &linked_wt_str,
            "main",
        ],
    );

    let matched = find_linked_worktree(&fixture.repo, &linked_wt)
        .expect("lookup existing linked worktree")
        .expect("existing linked worktree should match");
    assert!(!matched.is_project_root);
    assert_eq!(matched.branch, "wt-existing");

    assert_eq!(
        find_linked_worktree(&fixture.repo, &fixture.repo).expect("project root lookup"),
        None,
        "project root must not match as linked worktree"
    );

    let outside_dir = fixture._temp.path().join("outside-dir");
    fs::create_dir_all(&outside_dir).expect("create outside dir");
    assert_eq!(
        find_linked_worktree(&fixture.repo, &outside_dir).expect("outside dir lookup"),
        None,
        "non-worktree directory must not match"
    );
}

#[test]
fn find_linked_worktree_returns_none_for_missing_directory() {
    let fixture = setup_repo();
    let missing_dir = fixture._temp.path().join("missing-dir");
    assert_eq!(
        find_linked_worktree(&fixture.repo, &missing_dir).expect("missing dir lookup"),
        None,
        "missing directory must return None"
    );
}
