use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use super::bind_standalone_worktree_to_issue;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::git::worktree_list::find_linked_worktree;
use crate::types::agent_session::{AgentSessionRecord, WorktreeOwner};

struct BindFixture {
    _root: TempDir,
    repo_path: String,
    wt_path: String,
    conn: Connection,
}

fn run_git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

impl BindFixture {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let repo_dir: PathBuf = root.path().join("repo");
        fs::create_dir_all(&repo_dir).expect("create repo dir");
        run_git(&repo_dir, &["init", "-b", "main"]);
        run_git(&repo_dir, &["config", "user.name", "Test"]);
        run_git(&repo_dir, &["config", "user.email", "t@redwhisk.local"]);
        run_git(&repo_dir, &["commit", "--allow-empty", "-m", "init"]);

        let wt_dir = root.path().join("wt-standalone");
        let wt_path = wt_dir.to_string_lossy().to_string();
        let repo_path = repo_dir.to_string_lossy().to_string();
        run_git(
            &repo_dir,
            &["worktree", "add", "-b", "feat/standalone", &wt_path],
        );

        let conn = Connection::open_in_memory().expect("open memory db");
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .expect("enable foreign keys");
        MigrationRunner::default()
            .run(&conn)
            .expect("run migrations");
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![&repo_path],
        )
        .expect("insert project");
        conn.execute_batch(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Issue 10', '', 'backlog', '[]', 1, 1, 0);
             INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (1, 'Claude', 'claude', 'claude', 'global', NULL, 'full-access', 1, '', '', 'json', 0);",
        )
        .expect("seed issue and profile");

        Self {
            _root: root,
            repo_path,
            wt_path,
            conn,
        }
    }

    fn insert_standalone_session(&self, ws_path: &str, owner: WorktreeOwner) -> AgentSessionRecord {
        self.conn
            .execute(
                "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention,
                    working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode,
                    workspace_branch, target_branch, workspace_path, worktree_owner, session_kind,
                    last_active_at, started_at, del)
                 VALUES (100, 1, NULL, 1, 1, 'running', 'none', ?1, 'claude', 'hi', '/tmp/s100.log', 'worktree',
                    'feat/standalone', 'main', ?1, ?2, 'standalone', 1, 1, 0)",
                params![ws_path, owner.as_str()],
            )
            .expect("insert standalone session");
        AgentSessionRepository::new(&self.conn)
            .find_by_id(100)
            .expect("query session")
            .expect("session exists")
    }
}

#[test]
fn bind_standalone_worktree_to_issue_registers_redwhisk_linked_worktree() {
    let fixture = BindFixture::new();
    let session = fixture.insert_standalone_session(&fixture.wt_path, WorktreeOwner::Redwhisk);

    bind_standalone_worktree_to_issue(&fixture.conn, &fixture.repo_path, 1, 10, &session)
        .expect("bind standalone redwhisk linked worktree");

    let row = WorktreeRefcountRepository::new(&fixture.conn)
        .find_by_workspace_path(&fixture.wt_path)
        .expect("query managed_worktrees")
        .expect("managed_worktrees row should be created");
    assert_eq!(row.issue_id, Some(10));
    assert_eq!(row.worktree_owner, WorktreeOwner::Redwhisk);
    assert_eq!(row.ref_count, 1);

    let total_rows: i64 = fixture
        .conn
        .query_row("SELECT COUNT(*) FROM managed_worktrees", [], |r| r.get(0))
        .expect("count managed_worktrees");
    assert_eq!(total_rows, 1);
}

#[test]
fn bind_standalone_worktree_to_issue_skips_external_owner_even_for_linked_worktree() {
    let fixture = BindFixture::new();
    assert!(
        find_linked_worktree(&fixture.repo_path, &fixture.wt_path)
            .expect("find_linked_worktree")
            .is_some(),
        "precondition [2/2] must hold: path is a real linked worktree"
    );
    let session = fixture.insert_standalone_session(&fixture.wt_path, WorktreeOwner::External);

    bind_standalone_worktree_to_issue(&fixture.conn, &fixture.repo_path, 1, 10, &session)
        .expect("external owner should return Ok(())");

    let found = WorktreeRefcountRepository::new(&fixture.conn)
        .find_by_workspace_path(&fixture.wt_path)
        .expect("query managed_worktrees");
    assert!(
        found.is_none(),
        "external worktree owner must not be registered into managed_worktrees"
    );
}

#[test]
fn bind_standalone_worktree_to_issue_skips_non_linked_dir_even_for_redwhisk_owner() {
    let fixture = BindFixture::new();
    assert!(Path::new(&fixture.repo_path).is_dir());
    assert!(
        find_linked_worktree(&fixture.repo_path, &fixture.repo_path)
            .expect("find_linked_worktree")
            .is_none(),
        "precondition [2/2] must be false: main repo root is not a linked worktree"
    );
    let session = fixture.insert_standalone_session(&fixture.repo_path, WorktreeOwner::Redwhisk);

    bind_standalone_worktree_to_issue(&fixture.conn, &fixture.repo_path, 1, 10, &session)
        .expect("non-linked directory should return Ok(())");

    let found = WorktreeRefcountRepository::new(&fixture.conn)
        .find_by_workspace_path(&fixture.repo_path)
        .expect("query managed_worktrees");
    assert!(
        found.is_none(),
        "non-linked directory must not be registered into managed_worktrees"
    );
}
