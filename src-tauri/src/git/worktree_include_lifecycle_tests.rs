use std::fs;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;

use super::worktree::{
    branch_exists, create_worktree_for_branch, create_worktree_for_issue,
    recreate_issue_worktree_from_base, restore_worktree_for_branch,
};

#[test]
fn create_worktree_for_issue_copies_gitignored_files_for_immediate_setup_read() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_root = temp_dir.path().join("worktrees");
    init_git_repo(&repo_dir);

    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\n.env.local\n"),
            (
                ".worktreeinclude",
                ".env\n.env.local\ntracked.txt\nuntracked.txt\n",
            ),
            ("tracked.txt", "tracked-base\n"),
        ],
        "initial",
    );
    write_rel(&repo_dir, ".env", "API_KEY=issue-secret\n");
    write_rel(&repo_dir, ".env.local", "LOCAL_FLAG=1\n");
    write_rel(&repo_dir, "tracked.txt", "tracked-dirty\n");
    write_rel(&repo_dir, "untracked.txt", "untracked-plain\n");

    let created = create_worktree_for_issue(&repo_dir, &worktree_root, 12, "main")
        .expect("create worktree for issue");
    let worktree_dir = Path::new(&created.workspace_path);

    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read copied .env"),
        "API_KEY=issue-secret\n"
    );
    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env.local")).expect("read copied .env.local"),
        "LOCAL_FLAG=1\n"
    );
    assert_eq!(
        fs::read_to_string(worktree_dir.join("tracked.txt")).expect("read tracked.txt"),
        "tracked-base\n"
    );
    assert!(!worktree_dir.join("untracked.txt").exists());
    assert_eq!(git_output(worktree_dir, &["status", "--porcelain"]), "");
    assert_eq!(
        read_via_setup_shell(worktree_dir, ".env"),
        "API_KEY=issue-secret\n"
    );
}

#[test]
fn create_worktree_for_branch_copies_gitignored_files_for_standalone_session() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_root = temp_dir.path().join("worktrees");
    init_git_repo(&repo_dir);

    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\nsecrets/\n"),
            (".worktreeinclude", ".env\nsecrets/**\ntracked.txt\n"),
            ("tracked.txt", "tracked-base\n"),
        ],
        "initial",
    );
    write_rel(&repo_dir, ".env", "SESSION_TOKEN=standalone\n");
    write_rel(&repo_dir, "secrets/dev.key", "dev-key-123\n");
    write_rel(&repo_dir, "untracked.txt", "untracked-plain\n");

    let created =
        create_worktree_for_branch(&repo_dir, &worktree_root, "session-1-redwhisk", "main")
            .expect("create worktree for standalone session");
    let worktree_dir = Path::new(&created.workspace_path);

    assert_eq!(created.workspace_branch, "session-1-redwhisk");
    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read copied .env"),
        "SESSION_TOKEN=standalone\n"
    );
    assert_eq!(
        fs::read_to_string(worktree_dir.join("secrets/dev.key")).expect("read copied secret"),
        "dev-key-123\n"
    );
    assert!(!worktree_dir.join("untracked.txt").exists());
    assert_eq!(git_output(worktree_dir, &["status", "--porcelain"]), "");
    assert_eq!(
        read_via_setup_shell(worktree_dir, ".env"),
        "SESSION_TOKEN=standalone\n"
    );
}

#[test]
fn restore_worktree_for_branch_copies_when_directory_missing() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_root = temp_dir.path().join("worktrees");
    init_git_repo(&repo_dir);

    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\n.env.local\n"),
            (".worktreeinclude", ".env\n.env.local\n"),
            ("base.txt", "base\n"),
        ],
        "initial",
    );
    write_rel(&repo_dir, ".env", "RESTORE_KEY=from-repo\n");
    write_rel(&repo_dir, ".env.local", "LOCAL_KEY=from-repo\n");

    let created = create_worktree_for_issue(&repo_dir, &worktree_root, 16, "main")
        .expect("create initial worktree");
    let worktree_dir = Path::new(&created.workspace_path);
    fs::remove_dir_all(worktree_dir).expect("simulate deleted worktree directory");
    assert!(!worktree_dir.exists());

    restore_worktree_for_branch(&repo_dir, worktree_dir, &created.workspace_branch)
        .expect("restore missing worktree");

    assert!(worktree_dir.is_dir());
    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read restored .env"),
        "RESTORE_KEY=from-repo\n"
    );
    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env.local")).expect("read restored .env.local"),
        "LOCAL_KEY=from-repo\n"
    );
    assert_eq!(git_output(worktree_dir, &["status", "--porcelain"]), "");
}

#[test]
fn restore_worktree_for_branch_existing_dir_early_return_does_not_copy_or_overwrite() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_root = temp_dir.path().join("worktrees");
    init_git_repo(&repo_dir);

    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\n.env.local\n"),
            (".worktreeinclude", ".env\n.env.local\n"),
            ("base.txt", "base\n"),
        ],
        "initial",
    );
    write_rel(&repo_dir, ".env", "RESTORE_KEY=initial\n");

    let created =
        create_worktree_for_issue(&repo_dir, &worktree_root, 17, "main").expect("create worktree");
    let worktree_dir = Path::new(&created.workspace_path);

    // 已有目录内保留自定义 .env，且不存在 .env.local；主仓补入更新后的 .env 与 .env.local。
    write_rel(worktree_dir, ".env", "RESTORE_KEY=keep-existing\n");
    write_rel(&repo_dir, ".env", "RESTORE_KEY=repo-updated\n");
    write_rel(&repo_dir, ".env.local", "LOCAL_KEY=should-not-backfill\n");

    restore_worktree_for_branch(&repo_dir, worktree_dir, &created.workspace_branch)
        .expect("early return on existing worktree directory");

    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read existing .env"),
        "RESTORE_KEY=keep-existing\n"
    );
    assert!(!worktree_dir.join(".env.local").exists());
}

#[test]
fn recreate_issue_worktree_from_base_copies_via_branch_worktreeinclude_fallback() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_dir = temp_dir.path().join("worktrees").join("issue-24-redwhisk");
    init_git_repo(&repo_dir);

    // 主仓当前所在 main 分支仅有 .gitignore，没有 .worktreeinclude。
    commit_files(
        &repo_dir,
        &[(".gitignore", ".env\n"), ("base.txt", "main-base\n")],
        "main initial",
    );
    git(&repo_dir, &["checkout", "-b", "feat-base"]);
    commit_files(
        &repo_dir,
        &[
            (".worktreeinclude", ".env\n"),
            ("base-only.txt", "from-feat-base\n"),
        ],
        "feat-base adds worktreeinclude",
    );
    git(&repo_dir, &["checkout", "main"]);
    assert!(!repo_dir.join(".worktreeinclude").exists());

    write_rel(&repo_dir, ".env", "BASE_ENV=recreated\n");

    recreate_issue_worktree_from_base(&repo_dir, &worktree_dir, "issue-24-redwhisk", "feat-base")
        .expect("recreate worktree from base");

    assert!(worktree_dir.is_dir());
    assert_eq!(
        fs::read_to_string(worktree_dir.join("base-only.txt")).expect("read base-only.txt"),
        "from-feat-base\n"
    );
    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read copied .env via fallback"),
        "BASE_ENV=recreated\n"
    );
    assert_eq!(git_output(&worktree_dir, &["status", "--porcelain"]), "");
}

#[test]
fn recreate_issue_worktree_from_base_existing_dir_early_return_does_not_copy_or_overwrite() {
    let temp_dir = tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("redwhisk");
    let worktree_dir = temp_dir.path().join("worktrees").join("issue-25-redwhisk");
    init_git_repo(&repo_dir);

    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\n.env.local\n"),
            (".worktreeinclude", ".env\n.env.local\n"),
            ("base.txt", "base\n"),
        ],
        "initial",
    );
    write_rel(&repo_dir, ".env", "REPO_ENV=should-not-overwrite\n");
    write_rel(&repo_dir, ".env.local", "REPO_LOCAL=should-not-copy\n");
    write_rel(&worktree_dir, ".env", "KEEP=existing\n");

    recreate_issue_worktree_from_base(&repo_dir, &worktree_dir, "issue-25-redwhisk", "main")
        .expect("early return on existing directory");

    assert_eq!(
        fs::read_to_string(worktree_dir.join(".env")).expect("read preserved .env"),
        "KEEP=existing\n"
    );
    assert!(!worktree_dir.join(".env.local").exists());
    assert!(!branch_exists(&repo_dir, "issue-25-redwhisk").expect("check branch absence"));
}

fn init_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    git(repo_dir, &["checkout", "-b", "main"]);
}

fn commit_files(repo_dir: &Path, files: &[(&str, &str)], message: &str) {
    for (rel_path, content) in files {
        write_rel(repo_dir, rel_path, content);
    }
    let mut args = vec!["add"];
    args.extend(files.iter().map(|(rel_path, _)| *rel_path));
    git(repo_dir, &args);
    git(repo_dir, &["commit", "-m", message]);
}

fn write_rel(root: &Path, rel_path: &str, content: &str) {
    let target = root.join(rel_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(target, content).expect("write file");
}

fn read_via_setup_shell(worktree_dir: &Path, rel_path: &str) -> String {
    #[cfg(unix)]
    let output = Command::new("/bin/sh")
        .args(["-c", &format!("cat '{rel_path}'")])
        .current_dir(worktree_dir)
        .output()
        .expect("run setup shell command");
    #[cfg(windows)]
    let output = Command::new("cmd")
        .args(["/C", &format!("type {rel_path}")])
        .current_dir(worktree_dir)
        .output()
        .expect("run setup shell command");
    assert!(
        output.status.success(),
        "setup shell failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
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
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}
