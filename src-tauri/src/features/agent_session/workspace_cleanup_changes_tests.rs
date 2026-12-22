use std::fs;
use std::path::PathBuf;

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::workspace::tests::{git, init_git_repo};
use super::workspace::SessionWorkspaceService;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::git::worktree::create_worktree_for_branch;
use crate::git::worktree_cleanup_state::begin_worktree_cleanup;
use crate::types::session_workspace::{ProjectWorkspaceInput, WorkspaceChangeKind};

struct CleanupChangesFixture {
    _temp: TempDir,
    worktree_path: PathBuf,
    connection: Connection,
}

fn setup_fixture() -> CleanupChangesFixture {
    let temp = tempdir().expect("tempdir");
    let repo = temp.path().join("repo");
    let worktrees = temp.path().join("worktrees");
    fs::create_dir_all(&repo).expect("create repo dir");
    init_git_repo(&repo);
    fs::write(repo.join("tracked.txt"), "hello\n").expect("write tracked");
    git(&repo, &["add", "tracked.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    git(&repo, &["branch", "-M", "main"]);

    let created = create_worktree_for_branch(&repo, &worktrees, "issue-148", "main")
        .expect("create worktree");
    let worktree_path = PathBuf::from(&created.workspace_path);
    // 模拟 `git worktree remove --force` 执行到一半：tracked 文件先被删掉，目录与 .git 仍在
    fs::remove_file(worktree_path.join("tracked.txt")).expect("remove tracked file");

    let repo_canonical = repo
        .canonicalize()
        .expect("canonical repo")
        .to_string_lossy()
        .to_string();
    let wt_canonical = worktree_path
        .canonicalize()
        .expect("canonical worktree")
        .to_string_lossy()
        .to_string();

    let connection = Connection::open_in_memory().expect("in-memory db");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p1', ?1, 0, 0)",
            params![&repo_canonical],
        )
        .expect("insert project");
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
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (1, 1, 148, 'itremoteservice', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, workspace_mode,
               workspace_path, workspace_branch, worktree_owner, log_path,
               last_active_at, started_at, del
             ) VALUES (
               1, 1, 159, 1, 100, 'running', 'none',
               ?1, 'codex', '', 'worktree',
               ?1, 'issue-148', 'redwhisk', '/tmp/s1.log',
               1, 1, 0
             )",
            params![&wt_canonical],
        )
        .expect("insert session");

    CleanupChangesFixture {
        _temp: temp,
        worktree_path,
        connection,
    }
}

fn build_service(connection: &Connection) -> SessionWorkspaceService<'_> {
    SessionWorkspaceService::new(
        ProjectRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

fn session_input() -> ProjectWorkspaceInput {
    ProjectWorkspaceInput {
        project_id: 1,
        session_id: Some(1),
        workspace_path: None,
        directory_path: None,
        limit: None,
        offset: None,
    }
}

#[test]
fn get_changes_returns_empty_while_worktree_cleanup_guard_is_held() {
    let fixture = setup_fixture();
    let service = build_service(&fixture.connection);

    let before = service
        .get_changes(session_input())
        .expect("changes without guard");
    assert_eq!(before.files.len(), 1);
    assert_eq!(before.files[0].kind, WorkspaceChangeKind::Deleted);

    let guard = begin_worktree_cleanup(&fixture.worktree_path);
    let during = service
        .get_changes(session_input())
        .expect("changes during cleanup guard");
    assert!(
        during.files.is_empty(),
        "expected empty files during worktree cleanup, got {:?}",
        during.files
    );
    assert!(during.branch_sync.is_none());

    // 守卫释放但目录仍在（模拟 cleanup_worktree 失败回退）：恢复正常读取
    drop(guard);
    let after_rollback = service
        .get_changes(session_input())
        .expect("changes after guard dropped");
    assert_eq!(after_rollback.files.len(), 1);
    assert_eq!(after_rollback.files[0].kind, WorkspaceChangeKind::Deleted);

    // 目录彻底删除后返回 repoPathInaccessible 且带 WorkspaceRoot detail
    fs::remove_dir_all(&fixture.worktree_path).expect("remove worktree dir");
    let err = service
        .get_changes(session_input())
        .expect_err("removed worktree should fail");
    assert_eq!(err.reason.as_deref(), Some("repoPathInaccessible"));
    let details = serde_json::to_value(&err.details).expect("serialize details");
    assert!(details.as_array().is_some_and(|items| items
        .iter()
        .any(|detail| detail.get("@type").and_then(|v| v.as_str()) == Some("WorkspaceRoot"))));
}
