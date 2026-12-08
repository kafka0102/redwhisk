use super::*;

use std::fs;
use std::process::Command;

use rusqlite::params;

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;

#[test]
fn delete_worktree_removes_directory_and_branch() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_root = temp_dir.path().join("repo");
    let worktree_path = temp_dir.path().join("worktrees").join("issue-del");
    init_base_repo(&repo_root);
    git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            "issue-del",
            worktree_path.to_string_lossy().as_ref(),
            "main",
        ],
    );

    let worktree_canonical = canonical(&worktree_path);
    let repo_canonical = canonical(&repo_root);
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    service
        .delete_worktree(workspace_input(1, worktree_canonical.clone()))
        .expect("delete worktree");

    assert!(!Path::new(&worktree_canonical).exists());
    let branches = Command::new("git")
        .args(["branch", "--list", "issue-del"])
        .current_dir(&repo_root)
        .output()
        .expect("list branch");
    assert!(String::from_utf8_lossy(&branches.stdout).trim().is_empty());
}

#[test]
fn delete_worktree_rejects_project_root() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_root = temp_dir.path().join("repo");
    init_base_repo(&repo_root);

    let repo_canonical = canonical(&repo_root);
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    let error = service
        .delete_worktree(workspace_input(1, repo_canonical))
        .expect_err("should reject project root");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some("cannotDeleteProjectRoot"));
}

#[test]
fn delete_worktree_rejects_running_turn() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_root = temp_dir.path().join("repo");
    let worktree_path = temp_dir.path().join("worktrees").join("issue-run");
    init_base_repo(&repo_root);
    git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            "issue-run",
            worktree_path.to_string_lossy().as_ref(),
            "main",
        ],
    );

    let worktree_canonical = canonical(&worktree_path);
    let repo_canonical = canonical(&repo_root);
    let connection = open_db_with_project(&repo_canonical);
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del
             ) VALUES (
               100, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1,
               '', '', 0
             )",
            [],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, workspace_path, workspace_branch,
               is_turn_running, del
             ) VALUES (
               1, 1, 1, 100, 'running', 'none',
               ?1, 'codex', '', '/tmp/s.log',
               1000, 1000, ?1, 'issue-run',
               1, 0
             )",
            params![&worktree_canonical],
        )
        .expect("insert running session");

    let service = make_service(&connection);
    let error = service
        .delete_worktree(workspace_input(1, worktree_canonical.clone()))
        .expect_err("should reject running turn");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some("worktreeHasRunningTurn"));
    assert!(Path::new(&worktree_canonical).exists());
}

#[test]
fn map_push_error_maps_manual_sync_reason() {
    use crate::git::command::GitCommandError;
    use crate::git::remote::PUSH_REQUIRES_MANUAL_SYNC;

    let mapped = map_push_error(GitCommandError::Failed {
        command: "git push".to_string(),
        message: PUSH_REQUIRES_MANUAL_SYNC.to_string(),
    });
    assert_eq!(mapped.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(mapped.reason.as_deref(), Some(PUSH_REQUIRES_MANUAL_SYNC));
}

#[test]
fn map_push_error_falls_back_to_git_command_failed() {
    use crate::git::command::GitCommandError;

    let mapped = map_push_error(GitCommandError::Failed {
        command: "git push".to_string(),
        message: "network down".to_string(),
    });
    assert_eq!(mapped.reason.as_deref(), Some("gitCommandFailed"));
}

#[test]
fn map_pull_error_maps_conflict_reason() {
    use crate::git::command::GitCommandError;
    use crate::git::remote::PULL_ABORTED_DUE_TO_CONFLICT;

    let mapped = map_pull_error(GitCommandError::Failed {
        command: "git pull".to_string(),
        message: PULL_ABORTED_DUE_TO_CONFLICT.to_string(),
    });
    assert_eq!(mapped.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        mapped.message,
        "Pull had conflicts and was aborted. The worktree is clean."
    );
    assert_eq!(mapped.reason.as_deref(), Some(PULL_ABORTED_DUE_TO_CONFLICT));
    assert!(mapped.details.is_none());
}

#[test]
fn map_pull_error_falls_back_to_git_command_failed() {
    use crate::git::command::GitCommandError;

    let mapped = map_pull_error(GitCommandError::Failed {
        command: "git pull".to_string(),
        message: "network down".to_string(),
    });
    assert_eq!(mapped.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(mapped.reason.as_deref(), Some("gitCommandFailed"));
    assert!(mapped.details.is_some());

    let invalid_utf8 = map_pull_error(GitCommandError::OutputInvalid {
        command: "git pull".to_string(),
        message: "invalid utf-8".to_string(),
    });
    assert_eq!(invalid_utf8.reason.as_deref(), Some("gitOutputNotUtf8"));
}

#[test]
fn pull_conflict_aborts_and_returns_conflict_command_error() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let seed = temp_dir.path().join("seed");
    let bare = temp_dir.path().join("remote.git");
    let local = temp_dir.path().join("local");
    let other = temp_dir.path().join("other");

    init_base_repo(&seed);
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
            other.to_string_lossy().as_ref(),
        ],
    );
    configure_git_user(&local);
    configure_git_user(&other);

    fs::write(other.join("README.md"), "remote-change\n").expect("write other");
    git(&other, &["add", "README.md"]);
    git(&other, &["commit", "-m", "remote change"]);
    git(&other, &["push"]);

    fs::write(local.join("README.md"), "local-change\n").expect("write local");
    git(&local, &["add", "README.md"]);
    git(&local, &["commit", "-m", "local change"]);
    git(&local, &["config", "pull.rebase", "false"]);

    let repo_canonical = canonical(&local);
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    let error = service
        .pull(workspace_input(1, repo_canonical))
        .expect_err("pull conflict must return CommandError");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some("pullAbortedDueToConflict"));
    assert!(error.details.is_none());
    assert!(!local.join(".git/MERGE_HEAD").exists());
    let status = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&local)
        .output()
        .expect("git status");
    assert!(String::from_utf8_lossy(&status.stdout).trim().is_empty());
}

#[test]
fn pull_rejects_linked_worktree() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_root = temp_dir.path().join("repo");
    let worktree_path = temp_dir.path().join("worktrees").join("issue-pull");
    init_base_repo(&repo_root);
    git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            "issue-pull",
            worktree_path.to_string_lossy().as_ref(),
            "main",
        ],
    );

    let worktree_canonical = canonical(&worktree_path);
    let repo_canonical = canonical(&repo_root);
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    let error = service
        .pull(workspace_input(1, worktree_canonical))
        .expect_err("pull should reject worktree");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some("remoteOpsRequireProjectRoot"));
}

fn init_base_repo(repo_root: &Path) {
    fs::create_dir_all(repo_root).expect("create repo dir");
    git(repo_root, &["init"]);
    configure_git_user(repo_root);
    fs::write(repo_root.join("README.md"), "base\n").expect("write");
    git(repo_root, &["add", "README.md"]);
    git(repo_root, &["commit", "-m", "base"]);
    git(repo_root, &["branch", "-M", "main"]);
}

fn configure_git_user(root: &Path) {
    git(root, &["config", "user.email", "test@example.com"]);
    git(root, &["config", "user.name", "Test User"]);
}

fn canonical(path: &Path) -> String {
    path.canonicalize()
        .expect("canonicalize")
        .to_string_lossy()
        .to_string()
}

fn open_db_with_project(repo_canonical: &str) -> rusqlite::Connection {
    let connection = rusqlite::Connection::open_in_memory().expect("open db");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrate");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p1', ?1, 0, 0)",
            params![repo_canonical],
        )
        .expect("insert project");
    connection
}

fn make_service(connection: &rusqlite::Connection) -> SessionWorkspaceService<'_> {
    SessionWorkspaceService::new(
        ProjectRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

fn workspace_input(project_id: i64, workspace_path: String) -> ProjectWorkspaceInput {
    ProjectWorkspaceInput {
        project_id,
        session_id: None,
        workspace_path: Some(workspace_path),
        limit: None,
        offset: None,
        directory_path: None,
    }
}

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}
