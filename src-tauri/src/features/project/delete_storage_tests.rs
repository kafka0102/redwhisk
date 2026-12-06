use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::params;
use tempfile::tempdir;

use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::project::ProjectService;

fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("run git");
        assert!(out.status.success(), "git {args:?} failed");
    };
    run(&["init"]);
    run(&["config", "user.email", "redwhisk@example.test"]);
    run(&["config", "user.name", "RedWhisk Test"]);
    fs::write(repo_dir.join("README.md"), "keep me\n").expect("write readme");
    run(&["add", "README.md"]);
    run(&["commit", "-m", "initial"]);
}

#[test]
fn delete_project_in_data_dir_cleans_storage_and_never_touches_repo_path() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let repo_dir = temp.path().join("user-repo");
    create_git_repo(&repo_dir);

    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");

    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'ProjectOne', ?1, 1, 1)",
            params![repo_dir.to_string_lossy().to_string()],
        )
        .expect("insert project 1");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (2, 'ProjectTwo', '/tmp/other', 1, 1)",
            [],
        )
        .expect("insert project 2");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert profile");

    // 含一条正常会话 (11) 与一条已软删会话 (12)
    for (sid, del) in [(11, 0), (12, 1)] {
        database
            .connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, issue_id, title, agent_profile_id, provider_session_id,
                   status, attention, working_dir, command_snapshot, prompt_snapshot,
                   workspace_mode, target_branch, workspace_branch, workspace_path,
                   origin_branch, worktree_owner, log_path, number,
                   list_inserted_at, last_active_at, started_at, closed_at, del
                 ) VALUES (
                   ?1, 1, NULL, 'S', 101, 'p',
                   'closed', 'none', ?2, 'codex', '',
                   'current_branch', NULL, NULL, NULL,
                   NULL, 'external', '/tmp/l', ?1,
                   1, 2, 1, 3, ?3
                 )",
                params![sid, repo_dir.to_string_lossy().to_string(), del],
            )
            .expect("insert session");
    }

    let p1_runtime = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .join("r.jsonl");
    let p1_archive = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1")
        .join("a.log");
    let p1_replay = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .join("rep.log");
    let p2_runtime = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-2")
        .join("keep.jsonl");
    let s11_att = data_dir
        .join("agent-attachments")
        .join("11")
        .join("active.png");
    let s12_att = data_dir
        .join("agent-attachments")
        .join("12")
        .join("deleted.png");
    let p2_att = data_dir
        .join("agent-attachments")
        .join("99")
        .join("keep.png");

    for path in [
        &p1_runtime,
        &p1_archive,
        &p1_replay,
        &p2_runtime,
        &s11_att,
        &s12_att,
        &p2_att,
    ] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"x").expect("write");
    }
    drop(database);

    ProjectService::delete_project_in_data_dir(&data_dir, 1).expect("delete project");

    assert!(!data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .exists());
    assert!(!data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1")
        .exists());
    assert!(!data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .exists());
    assert!(!data_dir.join("agent-attachments").join("11").exists());
    assert!(!data_dir.join("agent-attachments").join("12").exists());
    assert!(p2_runtime.is_file());
    assert!(p2_att.is_file());

    // 严格校验用户本地 Git 仓库与文件未被触碰
    assert!(repo_dir.is_dir(), "repo_path must never be deleted");
    assert_eq!(
        fs::read_to_string(repo_dir.join("README.md")).expect("read repo readme"),
        "keep me\n"
    );
}
