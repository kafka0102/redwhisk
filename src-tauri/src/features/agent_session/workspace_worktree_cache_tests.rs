use std::fs;
use std::path::PathBuf;

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::workspace::tests::{git, init_git_repo};
use super::workspace::SessionWorkspaceService;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::git::worktree::{cleanup_worktree, create_worktree_for_branch, list_code_workspaces};

struct ServiceFixture {
    _temp: TempDir,
    repo: PathBuf,
    worktrees: PathBuf,
    outside: PathBuf,
    connection: Connection,
}

fn setup_service_fixture() -> ServiceFixture {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktrees = temp.path().join("worktrees");
    let outside = temp.path().join("outside");
    fs::create_dir_all(&repo).expect("create repo dir");
    fs::create_dir_all(&outside).expect("create outside dir");
    init_git_repo(&repo);
    fs::write(repo.join("base.txt"), "base\n").expect("write base");
    git(&repo, &["add", "base.txt"]);
    git(&repo, &["commit", "-m", "initial"]);
    git(&repo, &["branch", "-M", "main"]);

    let connection = Connection::open_in_memory().expect("in-memory db");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p1', ?1, 0, 0)",
            params![repo.to_string_lossy()],
        )
        .expect("insert project");

    ServiceFixture {
        _temp: temp,
        repo,
        worktrees,
        outside,
        connection,
    }
}

fn build_service(connection: &Connection) -> SessionWorkspaceService<'_> {
    SessionWorkspaceService::new(
        ProjectRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

#[test]
fn resolve_workspace_root_rejects_outside_workspace_path() {
    let fixture = setup_service_fixture();
    let service = build_service(&fixture.connection);

    let outside_str = fixture.outside.to_string_lossy().to_string();
    let err = service
        .resolve_workspace_root(1, None, Some(&outside_str))
        .expect_err("outside workspace path must be rejected");
    assert_eq!(err.reason.as_deref(), Some("codeWorkspaceNotFound"));
}

#[test]
fn resolve_workspace_root_rejects_cleaned_up_worktree_within_ttl() {
    let fixture = setup_service_fixture();
    let created = create_worktree_for_branch(&fixture.repo, &fixture.worktrees, "wt-sec", "main")
        .expect("create worktree");
    let service = build_service(&fixture.connection);

    let roots = service
        .list_code_workspace_roots(1)
        .expect("warm cached workspace roots")
        .roots;
    let wt_path = roots
        .iter()
        .find(|root| root.branch == "wt-sec")
        .expect("worktree root present")
        .path
        .clone();

    let resolved = service
        .resolve_workspace_root(1, None, Some(&wt_path))
        .expect("existing worktree should resolve");
    assert_eq!(
        resolved,
        PathBuf::from(&wt_path)
            .canonicalize()
            .expect("canonical wt path")
    );

    cleanup_worktree(
        &fixture.repo,
        &created.workspace_path,
        &created.workspace_branch,
    )
    .expect("cleanup worktree");

    let removed_err = service
        .resolve_workspace_root(1, None, Some(&wt_path))
        .expect_err("cleaned worktree must be rejected immediately within TTL");
    assert_eq!(removed_err.reason.as_deref(), Some("codeWorkspaceNotFound"));
    assert!(!list_code_workspaces(&fixture.repo)
        .expect("fresh worktree list after cleanup")
        .iter()
        .any(|root| root.branch == "wt-sec"));
}
