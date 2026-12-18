use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use crate::db::migrations::MigrationRunner;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::types::agent_session::WorktreeOwner;
use crate::types::issue_completion::CompleteIssueFlowInput;

pub(super) fn setup_worktree_env(
    remote_url: &str,
    branch: &str,
    confirm: bool,
) -> (TempDir, PathBuf, PathBuf, Connection) {
    let temp = tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    let worktree_dir = temp.path().join("worktrees").join(branch);
    create_git_repo(&repo_dir, remote_url);
    git(
        &repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            branch,
            worktree_dir.to_string_lossy().as_ref(),
            "main",
        ],
    );
    git(&repo_dir, &["checkout", "-b", "other"]);
    fs::write(repo_dir.join("base.txt"), "dirty main\n").unwrap();
    let conn = setup_database_at_data_dir(
        &temp.path().join("data"),
        &repo_dir,
        &worktree_dir,
        "main",
        "main",
        confirm,
    );
    conn.execute(
        "UPDATE agent_sessions SET workspace_branch = ?1 WHERE id = 30",
        params![branch],
    )
    .unwrap();
    (temp, repo_dir, worktree_dir, conn)
}

pub(super) fn default_input(issue_id: i64) -> CompleteIssueFlowInput {
    CompleteIssueFlowInput {
        project_id: 1,
        issue_id,
        ignore_dirty: None,
        dirty_decision: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
    }
}

pub(super) fn setup_database_at_data_dir(
    data_dir: &Path,
    repo_dir: &Path,
    worktree_dir: &Path,
    target_branch: &str,
    origin_branch: &str,
    confirm: bool,
) -> Connection {
    fs::create_dir_all(data_dir).expect("create data dir");
    let conn = Connection::open(data_dir.join("redwhisk.db")).expect("open disk db");
    seed_completion_db(
        conn,
        repo_dir,
        worktree_dir,
        target_branch,
        origin_branch,
        confirm,
    )
}

pub(super) fn setup_database(
    repo_dir: &Path,
    worktree_dir: &Path,
    target_branch: &str,
    origin_branch: &str,
    confirm: bool,
) -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    seed_completion_db(
        conn,
        repo_dir,
        worktree_dir,
        target_branch,
        origin_branch,
        confirm,
    )
}

fn seed_completion_db(
    conn: Connection,
    repo_dir: &Path,
    worktree_dir: &Path,
    target_branch: &str,
    origin_branch: &str,
    confirm: bool,
) -> Connection {
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, confirm_completion_action, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, ?2, 1, 1)",
        params![repo_dir.to_string_lossy().to_string(), i64::from(confirm)],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
         VALUES (16, 1, 16, 'Issue 16', '', 'review', '[]', 1, 1, 0)",
        [],
    )
    .expect("issue");
    let wt_str = worktree_dir.to_string_lossy().to_string();
    let log_str = repo_dir.join("session.log").to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           workspace_mode, target_branch, workspace_branch, workspace_path,
           origin_branch, worktree_owner, log_path,
           list_inserted_at, last_active_at, started_at, closed_at, del
         ) VALUES (
           30, 1, 7, 16, NULL, 101, 'thread-16',
           'running', 'none', ?1, 'codex', '',
           'worktree', ?2, 'issue-16', ?1,
           ?3, 'redwhisk', ?4,
           1, 2, 1, NULL, 0
         )",
        params![wt_str, target_branch, origin_branch, log_str],
    )
    .expect("session");
    conn
}

pub(super) fn register_lease(
    conn: &Connection,
    session_id: i64,
    worktree_dir: &Path,
    branch: &str,
    owner: WorktreeOwner,
) {
    let tx = conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: Some(16),
            workspace_path: &worktree_dir.to_string_lossy(),
            workspace_branch: Some(branch),
            target_branch: Some("main"),
            worktree_owner: owner,
            session_id,
            now_ms: 100,
        },
    )
    .expect("lease");
    tx.commit().expect("commit");
}

pub(super) fn create_git_repo(repo_dir: &Path, remote_url: &str) {
    fs::create_dir_all(repo_dir).expect("repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    git(repo_dir, &["checkout", "-b", "main"]);
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write");
    git(repo_dir, &["add", "base.txt"]);
    git(repo_dir, &["commit", "-m", "initial"]);
    git(repo_dir, &["remote", "add", "origin", remote_url]);
}

pub(super) fn git(repo_dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&out.stderr)
    );
}

pub(super) struct NoForgeCliEnvGuard {
    _pin: crate::agent::command_detector::TestInteractiveShellPathGuard,
    original_path: Option<std::ffi::OsString>,
    _temp: TempDir,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl NoForgeCliEnvGuard {
    pub(super) fn enter() -> Self {
        let lock = crate::agent::test_support::pty_test_lock();
        let original_path = std::env::var_os("PATH");
        let temp = tempdir().expect("temp dir for no-forge PATH");
        let orig_dirs: Vec<PathBuf> = match original_path.as_ref() {
            Some(path) => std::env::split_paths(path).collect(),
            None => Vec::new(),
        };
        let mut filtered_dirs: Vec<PathBuf> = orig_dirs
            .iter()
            .filter(|dir| !dir.as_os_str().is_empty())
            .filter(|dir| !["gh", "glab"].iter().any(|cli| dir.join(cli).is_file()))
            .cloned()
            .collect();
        let missing_bins: Vec<&str> = ["git", "sh"]
            .into_iter()
            .filter(|cmd| !filtered_dirs.iter().any(|dir| dir.join(cmd).is_file()))
            .collect();
        if !missing_bins.is_empty() {
            let bin_dir = temp.path().join("bin");
            fs::create_dir_all(&bin_dir).expect("create isolated bin dir");
            for cmd in missing_bins {
                if let Some(src) = orig_dirs
                    .iter()
                    .map(|dir| dir.join(cmd))
                    .find(|candidate| candidate.is_file())
                {
                    #[cfg(unix)]
                    std::os::unix::fs::symlink(&src, bin_dir.join(cmd))
                        .expect("symlink binary into isolated bin");
                }
            }
            filtered_dirs.insert(0, bin_dir);
        }
        let isolated_path = std::env::join_paths(&filtered_dirs).expect("join isolated PATH");
        std::env::set_var("PATH", &isolated_path);
        let pin =
            crate::agent::command_detector::pin_test_interactive_shell_path(Some(isolated_path));
        assert!(
            !crate::git::forge::cli_is_installed("gh"),
            "gh must not be visible under NoForgeCliEnvGuard"
        );
        assert!(
            !crate::git::forge::cli_is_installed("glab"),
            "glab must not be visible under NoForgeCliEnvGuard"
        );
        Self {
            _pin: pin,
            original_path,
            _temp: temp,
            _lock: lock,
        }
    }
}

impl Drop for NoForgeCliEnvGuard {
    fn drop(&mut self) {
        match self.original_path.take() {
            Some(path) => std::env::set_var("PATH", path),
            None => std::env::remove_var("PATH"),
        }
    }
}

pub(super) fn git_out(repo_dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(out.status.success(), "git {} failed", args.join(" "));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}
