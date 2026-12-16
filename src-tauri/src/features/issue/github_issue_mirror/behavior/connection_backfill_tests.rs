use std::fs;
use std::process::Command;

use rusqlite::params;
use tempfile::TempDir;

use crate::db::connection::DATABASE_FILE_NAME;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
use crate::features::issue::commands::sync_project_issues_in_data_dir;
use crate::features::project::ProjectService;
use crate::types::issue_mirror::IssueSyncOutcome;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
};
use crate::types::project_issue_source::{ForgeProvider, IssueSourceMode, IssueSyncScope};

use super::super::board::list_board_issues;
use super::super::forge_process::with_scripted_forge_output;
use super::support::last_sync_error;

fn git_repo(root: &TempDir, name: &str, origin: Option<&str>) -> String {
    let path = root.path().join(name);
    fs::create_dir_all(&path).expect("repo dir");
    assert!(Command::new("git")
        .arg("init")
        .arg(&path)
        .status()
        .expect("git init")
        .success());
    if let Some(origin) = origin {
        assert!(Command::new("git")
            .args([
                "-C",
                path.to_str().expect("path"),
                "remote",
                "add",
                "origin",
                origin
            ])
            .status()
            .expect("git remote")
            .success());
    }
    path.to_string_lossy().to_string()
}

fn open_db(data_dir: &std::path::Path) -> rusqlite::Connection {
    let conn = rusqlite::Connection::open(data_dir.join(DATABASE_FILE_NAME)).expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn
}

fn create_project_with_mode(
    data_dir: &std::path::Path,
    repo_path: String,
    mode: IssueSourceMode,
) -> i64 {
    ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: "seida".to_string(),
            repo_path,
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            completion_action: None,
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: None,
            issue_source: CreateProjectIssueSourceInput {
                issue_source_mode: Some(mode),
                issue_sync_scope: Some(IssueSyncScope::AssignedToMe),
                issue_sync_label: None,
                issue_sync_enabled: Some(true),
                issue_sync_interval_seconds: Some(90),
                issue_writeback_close_on_complete: Some(true),
                issue_writeback_close_on_pr_merge: Some(true),
                issue_writeback_comment: Some(true),
            },
        },
    )
    .expect("create project")
    .id
}

fn count_rows(conn: &rusqlite::Connection, table: &str, project_id: i64) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1");
    conn.query_row(&sql, params![project_id], |row| row.get(0))
        .expect("count")
}

fn read_connection_identity(
    conn: &rusqlite::Connection,
    project_id: i64,
) -> (String, String, String, String) {
    conn.query_row(
        "SELECT provider, host_url, repo_path, auth_status FROM project_forge_connections WHERE project_id = ?1",
        params![project_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .expect("connection")
}

#[test]
fn sync_backfills_missing_forge_connection_for_existing_mixed_github_project() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "seida",
        Some("https://github.com/kafka0102/seida.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Local);

    let conn = open_db(data_dir.path());
    conn.execute(
        "UPDATE projects SET issue_source_mode = 'mixed', issue_sync_scope = 'assigned_to_me', last_issue_sync_error = 'cache_failed' WHERE id = ?1",
        params![project_id],
    )
    .expect("seed seida state");
    assert_eq!(
        count_rows(&conn, "project_forge_connections", project_id),
        0
    );
    assert_eq!(count_rows(&conn, "project_issue_sources", project_id), 0);
    drop(conn);

    let (res, invocations) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync")
    });

    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(invocations.len(), 1);
    assert_eq!(invocations[0].program, "gh");

    let conn = open_db(data_dir.path());
    assert_eq!(last_sync_error(&conn, project_id), None);
    assert_eq!(
        read_connection_identity(&conn, project_id),
        (
            "github".into(),
            "https://github.com".into(),
            "kafka0102/seida".into(),
            "unknown".into()
        )
    );
    let source: (String, String) = conn
        .query_row(
            "SELECT tracker_kind, scope FROM project_issue_sources WHERE project_id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("backfilled source");
    assert_eq!(source, ("github".into(), "kafka0102/seida".into()));
}

#[test]
fn create_project_in_mixed_mode_seeds_forge_connection_and_syncs_immediately() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "seida",
        Some("https://github.com/kafka0102/seida.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Mixed);

    let conn = open_db(data_dir.path());
    assert_eq!(
        count_rows(&conn, "project_forge_connections", project_id),
        1
    );
    assert_eq!(count_rows(&conn, "project_issue_sources", project_id), 1);
    drop(conn);

    let list_json = r#"[{"id":"I_1","number":15,"title":"Remote issue","body":"details","state":"OPEN","updatedAt":"2026-12-16T03:17:01Z","url":"https://github.com/kafka0102/seida/issues/15","assignees":[],"labels":[]}]"#;
    let (res, invocations) = with_scripted_forge_output(
        vec![
            Ok(list_json.to_string()),
            Ok("[]".to_string()),
            Ok("[]".to_string()),
        ],
        || sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync"),
    );

    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(invocations[0].program, "gh");
    let conn = open_db(data_dir.path());
    let issues = list_board_issues(&conn, project_id).expect("board issues");
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].external_number, Some(15));
    assert_eq!(issues[0].title, "Remote issue");
}

#[test]
fn backfill_preserves_existing_ready_connection_and_login() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "seida",
        Some("https://github.com/kafka0102/seida.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Local);

    let conn = open_db(data_dir.path());
    conn.execute(
        "UPDATE projects SET issue_source_mode = 'mixed' WHERE id = ?1",
        params![project_id],
    )
    .expect("mixed mode");
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, login, auth_status,
            cli_installed, cli_authenticated, checked_at
         ) VALUES (?1, 'github', 'https://github.com', 'kafka0102/seida', 'kafka0102', 'ready', 1, 1, 999)",
        params![project_id],
    )
    .expect("seed ready connection");
    drop(conn);

    let (res, _) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync")
    });
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);

    let conn = open_db(data_dir.path());
    let row: (String, Option<String>, i64, i64) = conn
        .query_row(
            "SELECT auth_status, login, cli_installed, cli_authenticated FROM project_forge_connections WHERE project_id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .expect("connection kept");
    assert_eq!(row, ("ready".into(), Some("kafka0102".into()), 1, 1));
}

#[test]
fn backfill_replaces_incomplete_connection_and_rejects_blank_seed_inputs() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "seida",
        Some("https://github.com/kafka0102/seida.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Local);

    let conn = open_db(data_dir.path());
    let repo_store = ProjectIssueSourceRepository::new(&conn);
    assert!(!repo_store
        .seed_connection_identity_if_missing(
            project_id,
            ForgeProvider::Github,
            "   ",
            "kafka0102/seida",
            1
        )
        .expect("blank host"));
    assert!(!repo_store
        .seed_connection_identity_if_missing(
            project_id,
            ForgeProvider::Github,
            "https://github.com",
            "   ",
            1
        )
        .expect("blank repo"));
    assert_eq!(
        count_rows(&conn, "project_forge_connections", project_id),
        0
    );

    conn.execute(
        "UPDATE projects SET issue_source_mode = 'mixed' WHERE id = ?1",
        params![project_id],
    )
    .expect("mixed mode");
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, auth_status, cli_installed, cli_authenticated, checked_at
         ) VALUES (?1, 'github', 'https://github.com', '   ', 'unknown', 0, 0, 1)",
        params![project_id],
    )
    .expect("incomplete repo_path");
    drop(conn);

    let (res, _) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync")
    });
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    let conn = open_db(data_dir.path());
    assert_eq!(
        read_connection_identity(&conn, project_id),
        (
            "github".into(),
            "https://github.com".into(),
            "kafka0102/seida".into(),
            "unknown".into()
        )
    );
}

#[test]
fn sync_backfills_gitlab_subgroup_connection_from_remote() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "subgroup-repo",
        Some("https://gitlab.example.com/group/sub/repo.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Local);

    let conn = open_db(data_dir.path());
    conn.execute(
        "UPDATE projects SET issue_source_mode = 'mixed' WHERE id = ?1",
        params![project_id],
    )
    .expect("mixed mode");
    drop(conn);

    let (res, invocations) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync")
    });
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(invocations.len(), 1);
    assert_eq!(invocations[0].program, "glab");

    let conn = open_db(data_dir.path());
    assert_eq!(
        read_connection_identity(&conn, project_id),
        (
            "gitlab".into(),
            "https://gitlab.example.com".into(),
            "group/sub/repo".into(),
            "unknown".into()
        )
    );
}

#[test]
fn sync_without_forge_remote_still_returns_cache_failed() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(
        &repos,
        "bitbucket",
        Some("https://bitbucket.org/acme/app.git"),
    );
    let project_id = create_project_with_mode(data_dir.path(), repo, IssueSourceMode::Mixed);

    let conn = open_db(data_dir.path());
    assert_eq!(
        count_rows(&conn, "project_forge_connections", project_id),
        0
    );
    drop(conn);

    let (res, invocations) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        sync_project_issues_in_data_dir(data_dir.path(), project_id).expect("sync")
    });
    assert_eq!(res.outcome, IssueSyncOutcome::CacheFailed);
    assert!(invocations.is_empty());

    let conn = open_db(data_dir.path());
    assert_eq!(
        last_sync_error(&conn, project_id).as_deref(),
        Some("cache_failed")
    );
    assert_eq!(
        count_rows(&conn, "project_forge_connections", project_id),
        0
    );
}
