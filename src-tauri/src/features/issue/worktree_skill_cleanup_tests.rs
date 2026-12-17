use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::params;

use super::commands::delete_issue_worktree_and_invalidate_skills;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::issue::DeleteIssueWorktreeInput;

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
fn delete_issue_worktree_invalidates_skill_cache_only_on_success() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let repo_root = temp.path().join("repo");
    let wt_dir = temp.path().join("worktrees").join("issue-1");
    fs::create_dir_all(&data_dir).expect("mkdir data");
    fs::create_dir_all(&repo_root).expect("mkdir repo");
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
            "issue-1",
            wt_dir.to_string_lossy().as_ref(),
            "main",
        ],
    );

    let repo_canon = repo_root
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .to_string();
    let wt_canon = wt_dir.canonicalize().unwrap().to_string_lossy().to_string();

    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'p1', ?1, 1, 1)",
            params![repo_canon],
        )
        .unwrap();
    db.connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Issue 1', '', 'running', 1, 1, 0)",
            [],
        )
        .unwrap();
    db.connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode)
             VALUES (1, 'Codex', 'codex', 'codex', 'global', NULL, 'full-access', 1, '', '', 0, 'json')",
            [],
        )
        .unwrap();
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, issue_id, number, agent_profile_id, status, attention,
               working_dir, workspace_mode, workspace_branch, workspace_path, worktree_owner,
               command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del,
               display_mode, is_turn_running
             ) VALUES (
               1, 1, 10, 1, 1, 'running', 'none',
               ?1, 'worktree', 'issue-1', ?1, 'redwhisk',
               'codex', 'go', '/tmp/s1.log', 1, 1, 0, 'json', 1
             )",
            params![wt_canon],
        )
        .unwrap();

    let skills = AgentSkillIndex::default();
    skills.replace_worktree(1, &wt_canon, vec![]);
    skills.replace_worktree(1, "/tmp/other-wt", vec![]);

    // running turn 拒绝删除时不得提前清理技能缓存
    let err = delete_issue_worktree_and_invalidate_skills(
        data_dir.clone(),
        DeleteIssueWorktreeInput {
            project_id: 1,
            issue_id: 10,
        },
        &skills,
    )
    .expect_err("running turn must block delete_issue_worktree");
    assert_eq!(err.reason.as_deref(), Some("worktreeHasRunningTurn"));
    assert!(skills.contains_worktree(1, &wt_canon));

    // 会话结束后再删除，应删除 worktree 并精准移除对应技能缓存
    db.connection
        .execute(
            "UPDATE agent_sessions SET status = 'closed', is_turn_running = 0 WHERE id = 1",
            [],
        )
        .unwrap();
    drop(db);

    let res = delete_issue_worktree_and_invalidate_skills(
        data_dir,
        DeleteIssueWorktreeInput {
            project_id: 1,
            issue_id: 10,
        },
        &skills,
    )
    .expect("delete_issue_worktree should succeed");
    assert!(res.deleted);
    assert_eq!(res.workspace_path.as_deref(), Some(wt_canon.as_str()));
    assert!(!skills.contains_worktree(1, &wt_canon));
    assert!(skills.contains_worktree(1, "/tmp/other-wt"));
}
