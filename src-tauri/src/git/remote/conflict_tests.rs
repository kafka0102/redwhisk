use super::*;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use tempfile::tempdir;

#[test]
fn pull_merge_conflict_aborts_and_returns_conflict_reason() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "shared.txt", "remote-change\n");
    git(&env.other_clone, &["add", "shared.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote change"]);
    git(&env.other_clone, &["push"]);

    write_file(&env.local, "shared.txt", "local-change\n");
    git(&env.local, &["add", "shared.txt"]);
    git(&env.local, &["commit", "-m", "local change"]);
    git(&env.local, &["config", "pull.rebase", "false"]);
    let head_before = git_output(&env.local, &["rev-parse", "HEAD"]);

    let err = pull(&env.local).expect_err("merge conflict should return aborted error");
    assert_eq!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert_eq!(git_output(&env.local, &["rev-parse", "HEAD"]), head_before);
    assert!(
        !env.local.join(".git/MERGE_HEAD").exists(),
        "MERGE_HEAD must be cleaned up after abort"
    );
    assert!(
        git_output(&env.local, &["status", "--porcelain"]).is_empty(),
        "worktree must remain clean after abort"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("shared.txt")).expect("read shared.txt"),
        "local-change\n"
    );
}

#[test]
fn pull_rebase_conflict_aborts_and_returns_conflict_reason() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "shared.txt", "remote-change\n");
    git(&env.other_clone, &["add", "shared.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote change"]);
    git(&env.other_clone, &["push"]);

    write_file(&env.local, "shared.txt", "local-change\n");
    git(&env.local, &["add", "shared.txt"]);
    git(&env.local, &["commit", "-m", "local change"]);
    git(&env.local, &["config", "pull.rebase", "true"]);
    let head_before = git_output(&env.local, &["rev-parse", "HEAD"]);

    let err = pull(&env.local).expect_err("rebase conflict should return aborted error");
    assert_eq!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert_eq!(git_output(&env.local, &["rev-parse", "HEAD"]), head_before);
    assert!(
        !env.local.join(".git/rebase-merge").exists(),
        "rebase-merge must be cleaned up after abort"
    );
    assert!(
        !env.local.join(".git/rebase-apply").exists(),
        "rebase-apply must be cleaned up after abort"
    );
    assert!(
        git_output(&env.local, &["status", "--porcelain"]).is_empty(),
        "worktree must remain clean after abort"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("shared.txt")).expect("read shared.txt"),
        "local-change\n"
    );
}

#[test]
fn pull_non_conflicting_divergent_merge_succeeds_without_abort() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "remote_only.txt", "remote\n");
    git(&env.other_clone, &["add", "remote_only.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote change"]);
    git(&env.other_clone, &["push"]);

    write_file(&env.local, "local_only.txt", "local\n");
    git(&env.local, &["add", "local_only.txt"]);
    git(&env.local, &["commit", "-m", "local change"]);
    git(&env.local, &["config", "pull.rebase", "false"]);
    git(&env.local, &["config", "core.editor", "false"]);

    crate::git::command::with_git_merge_autoedit("yes", || pull(&env.local))
        .expect("non-conflicting divergent merge should succeed");
    let parents = git_output(&env.local, &["rev-list", "--parents", "-n", "1", "HEAD"]);
    assert_eq!(
        parents.split_whitespace().count(),
        3,
        "non-rebase divergent pull should create a two-parent merge commit: {parents}"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("remote_only.txt")).expect("read remote_only.txt"),
        "remote\n"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("local_only.txt")).expect("read local_only.txt"),
        "local\n"
    );
    assert!(
        !env.local.join(".git/MERGE_HEAD").exists(),
        "MERGE_HEAD must not remain after successful merge"
    );
    assert!(
        git_output(&env.local, &["status", "--porcelain"]).is_empty(),
        "worktree must remain clean after merge"
    );
}

#[test]
fn pull_dirty_worktree_overwrite_rejection_does_not_misclassify_as_conflict() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "base.txt", "remote-updated\n");
    git(&env.other_clone, &["add", "base.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote update"]);
    git(&env.other_clone, &["push"]);

    write_file(&env.local, "base.txt", "dirty-local\n");
    git(&env.local, &["config", "pull.rebase", "false"]);

    let err = pull(&env.local).expect_err("dirty worktree overwrite should fail");
    assert_ne!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert!(
        !env.local.join(".git/MERGE_HEAD").exists(),
        "MERGE_HEAD must not exist on dirty overwrite rejection"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("base.txt")).expect("read base.txt"),
        "dirty-local\n"
    );
}

#[test]
fn pull_with_preexisting_merge_head_does_not_abort_or_misclassify() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "remote_other.txt", "remote\n");
    git(&env.other_clone, &["add", "remote_other.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote other"]);
    git(&env.other_clone, &["push"]);

    git(&env.local, &["checkout", "-b", "side"]);
    write_file(&env.local, "base.txt", "side-change\n");
    git(&env.local, &["add", "base.txt"]);
    git(&env.local, &["commit", "-m", "side change"]);

    git(&env.local, &["checkout", "main"]);
    write_file(&env.local, "base.txt", "main-change\n");
    git(&env.local, &["add", "base.txt"]);
    git(&env.local, &["commit", "-m", "main change"]);

    let merge_output = Command::new("git")
        .args(["merge", "side"])
        .current_dir(&env.local)
        .output()
        .expect("run conflicting merge");
    assert!(!merge_output.status.success(), "setup merge must conflict");
    assert!(
        env.local.join(".git/MERGE_HEAD").exists(),
        "preexisting MERGE_HEAD must exist before pull"
    );

    git(&env.local, &["config", "pull.rebase", "false"]);
    let err = pull(&env.local).expect_err("pull with preexisting MERGE_HEAD should fail");
    assert_ne!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert!(
        env.local.join(".git/MERGE_HEAD").exists(),
        "preexisting MERGE_HEAD must not be aborted by pull"
    );
}

#[test]
fn pull_with_preexisting_rebase_in_progress_does_not_abort_or_misclassify() {
    let env = setup_clone_with_upstream();
    write_file(&env.other_clone, "shared.txt", "remote-change\n");
    git(&env.other_clone, &["add", "shared.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote change"]);
    git(&env.other_clone, &["push"]);

    git(&env.local, &["fetch", "origin"]);
    write_file(&env.local, "shared.txt", "local-change\n");
    git(&env.local, &["add", "shared.txt"]);
    git(&env.local, &["commit", "-m", "local change"]);

    let rebase_output = Command::new("git")
        .args(["rebase", "origin/main"])
        .current_dir(&env.local)
        .output()
        .expect("run conflicting rebase");
    assert!(
        !rebase_output.status.success(),
        "setup rebase must conflict"
    );
    assert!(
        env.local.join(".git/rebase-merge").exists()
            || env.local.join(".git/rebase-apply").exists(),
        "preexisting rebase state must exist before pull"
    );

    git(&env.local, &["config", "pull.rebase", "true"]);
    let err = pull(&env.local).expect_err("pull with preexisting rebase should fail");
    assert_ne!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert!(
        env.local.join(".git/rebase-merge").exists()
            || env.local.join(".git/rebase-apply").exists(),
        "preexisting rebase state must not be aborted by pull"
    );
}

#[test]
fn pull_unreachable_remote_does_not_misclassify_as_conflict() {
    let env = setup_clone_with_upstream();
    fs::remove_dir_all(&env.bare).expect("remove bare remote");

    let err = pull(&env.local).expect_err("unreachable remote should fail");
    assert_ne!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
}

#[test]
fn detect_pull_conflict_state_ignores_non_merge_rebase_operation_states() {
    let env = setup_clone_with_upstream();
    let git_dir = resolve_git_dir(&env.local).expect("resolve git dir");
    assert_eq!(git_dir, env.local.join(".git"));
    assert_eq!(detect_pull_conflict_state(&env.local), Ok(None));

    let cherry_pick_head = git_dir.join("CHERRY_PICK_HEAD");
    fs::write(&cherry_pick_head, "0123456789abcdef\n").expect("write CHERRY_PICK_HEAD");
    assert_eq!(
        detect_operation_state(&git_dir),
        GitOperationState::CherryPickInProgress
    );
    assert_eq!(detect_pull_conflict_state(&env.local), Ok(None));
    fs::remove_file(&cherry_pick_head).expect("remove CHERRY_PICK_HEAD");

    let revert_head = git_dir.join("REVERT_HEAD");
    fs::write(&revert_head, "0123456789abcdef\n").expect("write REVERT_HEAD");
    assert_eq!(
        detect_operation_state(&git_dir),
        GitOperationState::RevertInProgress
    );
    assert_eq!(detect_pull_conflict_state(&env.local), Ok(None));
    fs::remove_file(&revert_head).expect("remove REVERT_HEAD");

    let sequencer_dir = git_dir.join("sequencer");
    fs::create_dir_all(&sequencer_dir).expect("create sequencer dir");
    assert_eq!(
        detect_operation_state(&git_dir),
        GitOperationState::SequencerInProgress
    );
    assert_eq!(detect_pull_conflict_state(&env.local), Ok(None));
    fs::remove_dir_all(&sequencer_dir).expect("remove sequencer dir");
}

#[test]
fn pull_without_upstream_runs_conflict_abort_wrapper_and_preserves_preexisting_state() {
    let env = setup_clone_with_upstream();
    git(&env.local, &["checkout", "-b", "feature/no-upstream"]);
    let git_dir = resolve_git_dir(&env.local).expect("resolve git dir");
    fs::write(git_dir.join("MERGE_HEAD"), "0123456789abcdef\n").expect("write MERGE_HEAD");

    let err = pull(&env.local).expect_err("pull without upstream should fail");
    assert_ne!(error_message(&err), PULL_ABORTED_DUE_TO_CONFLICT);
    assert!(
        git_dir.join("MERGE_HEAD").exists(),
        "preexisting MERGE_HEAD must remain on fallback git pull branch"
    );
}

#[test]
fn pull_without_upstream_conflict_aborts_and_returns_conflict_reason() {
    let env = setup_clone_with_upstream();
    git(
        &env.local,
        &["config", "--unset-all", "remote.origin.fetch"],
    );
    git(&env.local, &["config", "pull.rebase", "false"]);
    assert_eq!(
        git_output(&env.local, &["config", "--get", "branch.main.remote"]),
        "origin"
    );
    assert_eq!(
        git_output(&env.local, &["config", "--get", "branch.main.merge"]),
        "refs/heads/main"
    );
    assert!(
        resolve_primary_upstream(&env.local)
            .expect("resolve primary upstream")
            .is_none(),
        "branch without tracking fetch refspec must take bare git pull branch"
    );

    write_file(&env.other_clone, "shared.txt", "remote-change\n");
    git(&env.other_clone, &["add", "shared.txt"]);
    git(&env.other_clone, &["commit", "-m", "remote change"]);
    git(&env.other_clone, &["push"]);

    write_file(&env.local, "shared.txt", "local-change\n");
    git(&env.local, &["add", "shared.txt"]);
    git(&env.local, &["commit", "-m", "local change"]);
    let head_before = git_output(&env.local, &["rev-parse", "HEAD"]);

    let err = pull(&env.local).expect_err("bare git pull conflict should return aborted error");
    match err {
        GitCommandError::Failed { message, .. } => {
            assert_eq!(message, PULL_ABORTED_DUE_TO_CONFLICT);
        }
        other => panic!("expected GitCommandError::Failed, got {other:?}"),
    }
    assert_eq!(git_output(&env.local, &["rev-parse", "HEAD"]), head_before);
    assert!(
        !env.local.join(".git/MERGE_HEAD").exists(),
        "MERGE_HEAD must be cleaned up after abort"
    );
    assert!(
        git_output(&env.local, &["status", "--porcelain"]).is_empty(),
        "worktree must remain clean after abort"
    );
    assert_eq!(
        fs::read_to_string(env.local.join("shared.txt")).expect("read shared.txt"),
        "local-change\n"
    );
}

#[test]
fn resolve_git_dir_handles_linked_worktree_absolute_git_dir() {
    let env = setup_clone_with_upstream();
    let wt_dir = env._temp_dir.path().join("linked-wt");
    git(
        &env.local,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            wt_dir.to_string_lossy().as_ref(),
        ],
    );

    let resolved = resolve_git_dir(&wt_dir).expect("resolve worktree git dir");
    assert!(resolved.is_absolute());
    assert!(resolved.exists());
    assert!(!resolved.starts_with(&wt_dir));
    assert!(resolved.ends_with("linked-wt"));
    assert_eq!(detect_pull_conflict_state(&wt_dir), Ok(None));

    let head = git_output(&wt_dir, &["rev-parse", "HEAD"]);
    let merge_head = resolved.join("MERGE_HEAD");
    fs::write(&merge_head, format!("{head}\n")).expect("write MERGE_HEAD");
    assert_eq!(
        detect_pull_conflict_state(&wt_dir),
        Ok(Some(GitOperationState::MergeInProgress))
    );
    fs::remove_file(&merge_head).expect("remove MERGE_HEAD");
}

struct ConflictTestEnv {
    bare: PathBuf,
    local: PathBuf,
    other_clone: PathBuf,
    _temp_dir: tempfile::TempDir,
}

fn setup_clone_with_upstream() -> ConflictTestEnv {
    let temp_dir = tempdir().expect("temp dir");
    let seed = temp_dir.path().join("seed");
    let bare = temp_dir.path().join("remote.git");
    let local = temp_dir.path().join("local");
    let other_clone = temp_dir.path().join("other");

    fs::create_dir_all(&seed).expect("create seed dir");
    git(&seed, &["init"]);
    git(&seed, &["config", "user.email", "redwhisk@example.test"]);
    git(&seed, &["config", "user.name", "RedWhisk Test"]);
    git(&seed, &["checkout", "-b", "main"]);
    write_file(&seed, "base.txt", "base\n");
    git(&seed, &["add", "base.txt"]);
    git(&seed, &["commit", "-m", "initial"]);

    git(
        temp_dir.path(),
        &[
            "clone",
            "--bare",
            seed.to_string_lossy().as_ref(),
            bare.to_string_lossy().as_ref(),
        ],
    );
    git(
        temp_dir.path(),
        &[
            "clone",
            bare.to_string_lossy().as_ref(),
            local.to_string_lossy().as_ref(),
        ],
    );
    git(
        temp_dir.path(),
        &[
            "clone",
            bare.to_string_lossy().as_ref(),
            other_clone.to_string_lossy().as_ref(),
        ],
    );

    git(&local, &["config", "user.email", "redwhisk@example.test"]);
    git(&local, &["config", "user.name", "RedWhisk Test"]);
    git(
        &other_clone,
        &["config", "user.email", "redwhisk@example.test"],
    );
    git(&other_clone, &["config", "user.name", "RedWhisk Test"]);

    ConflictTestEnv {
        bare,
        local,
        other_clone,
        _temp_dir: temp_dir,
    }
}

fn error_message(err: &GitCommandError) -> &str {
    match err {
        GitCommandError::Failed { message, .. }
        | GitCommandError::OutputInvalid { message, .. } => message,
    }
}

fn write_file(repo_dir: &Path, relative_path: &str, contents: &str) {
    fs::write(repo_dir.join(relative_path), contents).expect("write file");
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

fn git_output(repo_dir: &Path, args: &[&str]) -> String {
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
    String::from_utf8_lossy(&output.stdout)
        .trim_end_matches(['\r', '\n'])
        .to_string()
}
