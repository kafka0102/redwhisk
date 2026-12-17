use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::params;

use super::workspace::SessionWorkspaceService;
use super::workspace_commands::delete_code_workspace_worktree_with_service;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::session_workspace::ProjectWorkspaceInput;

fn git(root: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn delete_code_workspace_worktree_invalidates_skill_cache_only_on_success() {
    let temp = tempfile::tempdir().expect("temp dir");
    let repo_root = temp.path().join("repo");
    let wt_target = temp.path().join("worktrees").join("wt-del");
    let wt_sibling = temp.path().join("worktrees").join("wt-keep");
    fs::create_dir_all(&repo_root).expect("mkdir");
    git(&repo_root, &["init"]);
    git(&repo_root, &["config", "user.email", "t@example.com"]);
    git(&repo_root, &["config", "user.name", "T"]);
    fs::write(repo_root.join("README.md"), "base\n").expect("write");
    git(&repo_root, &["add", "README.md"]);
    git(&repo_root, &["commit", "-m", "init"]);
    git(&repo_root, &["branch", "-M", "main"]);
    git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            "wt-del",
            wt_target.to_string_lossy().as_ref(),
            "main",
        ],
    );
    git(
        &repo_root,
        &[
            "worktree",
            "add",
            "-b",
            "wt-keep",
            wt_sibling.to_string_lossy().as_ref(),
            "main",
        ],
    );

    let repo_canon = repo_root
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    let target_canon = wt_target
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    let sibling_canon = wt_sibling
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();

    let conn = rusqlite::Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'p1', ?1, 0, 0)",
        params![repo_canon],
    )
    .unwrap();

    let skills = AgentSkillIndex::default();
    skills.replace_project(1, vec![]);
    skills.replace_worktree(1, &target_canon, vec![]);
    skills.replace_worktree(1, &sibling_canon, vec![]);

    let svc = SessionWorkspaceService::new(
        ProjectRepository::new(&conn),
        AgentSessionRepository::new(&conn),
    );
    let err = delete_code_workspace_worktree_with_service(
        svc,
        ProjectWorkspaceInput {
            project_id: 1,
            session_id: None,
            workspace_path: Some(repo_canon.clone()),
            limit: None,
            offset: None,
            directory_path: None,
        },
        &skills,
    )
    .expect_err("deleting project root must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert!(skills.contains_worktree(1, &target_canon));

    let svc = SessionWorkspaceService::new(
        ProjectRepository::new(&conn),
        AgentSessionRepository::new(&conn),
    );
    delete_code_workspace_worktree_with_service(
        svc,
        ProjectWorkspaceInput {
            project_id: 1,
            session_id: None,
            workspace_path: Some(target_canon.clone()),
            limit: None,
            offset: None,
            directory_path: None,
        },
        &skills,
    )
    .expect("delete linked worktree should succeed");

    assert!(!Path::new(&target_canon).exists());
    assert!(!skills.contains_worktree(1, &target_canon));
    assert!(skills.contains_worktree(1, &sibling_canon));
    assert!(skills.contains_project(1));
}
