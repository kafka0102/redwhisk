use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::service::IssueService;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::cleanup_backlog_session_storage;
use crate::types::issue::{AdvanceIssueStatusInput, DeleteIssueInput, IssueStatus};

pub(super) fn log_file(data_dir: &Path, bucket: &str, name: &str) -> PathBuf {
    data_dir
        .join("session-logs")
        .join(bucket)
        .join("project-1")
        .join(name)
}

pub(super) fn att_file(data_dir: &Path, session_id: i64, name: &str) -> PathBuf {
    data_dir
        .join("agent-attachments")
        .join(session_id.to_string())
        .join(name)
}

pub(super) fn write_file(path: &Path, content: &[u8]) {
    fs::create_dir_all(path.parent().expect("parent dir")).expect("create parent dir");
    fs::write(path, content).expect("write file");
}

fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    for args in [
        &["init"][..],
        &["config", "user.email", "redwhisk@example.test"],
        &["config", "user.name", "RedWhisk Test"],
    ] {
        let out = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("git");
        assert!(out.status.success());
    }
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write base");
    let add = Command::new("git")
        .args(["add", "base.txt"])
        .current_dir(repo_dir)
        .output()
        .expect("git add");
    assert!(add.status.success());
    let commit = Command::new("git")
        .args(["commit", "-m", "initial"])
        .current_dir(repo_dir)
        .output()
        .expect("git commit");
    assert!(commit.status.success());
}

pub(super) fn open_disk_fixture() -> (TempDir, PathBuf, PathBuf, Database) {
    let temp = tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    let data_dir = temp.path().join("data");
    create_git_repo(&repo_dir);
    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_dir.to_string_lossy().to_string()],
        )
        .expect("insert project");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
             VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
            [],
        )
        .expect("insert profile");
    (temp, repo_dir, data_dir, db)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn seed_issue_and_session(
    conn: &Connection,
    issue_id: i64,
    issue_number: i64,
    issue_status: &str,
    session_id: i64,
    session_number: i64,
    session_status: &str,
    display_mode: &str,
    repo_dir: &Path,
    log_path: &Path,
    runtime_log_path: Option<&Path>,
) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
         VALUES (?1, 1, ?2, ?3, '', ?4, '[]', 1, 1, 0)",
        params![issue_id, issue_number, format!("Issue {issue_id}"), issue_status],
    )
    .expect("insert issue");
    let rt_str = runtime_log_path.map(|p| p.to_string_lossy().to_string());
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           workspace_mode, target_branch, workspace_branch, workspace_path,
           origin_branch, worktree_owner, log_path, runtime_log_path,
           list_inserted_at, last_active_at, started_at, closed_at, display_mode, del
         ) VALUES (
           ?1, 1, ?2, ?3, NULL, 101, 'thread-issue',
           ?4, 'none', ?5, 'codex', '',
           'current_branch', NULL, NULL, NULL,
           NULL, 'external', ?6, ?7,
           1, 2, 1, NULL, ?8, 0
         )",
        params![
            session_id,
            session_number,
            issue_id,
            session_status,
            repo_dir.to_string_lossy().to_string(),
            log_path.to_string_lossy().to_string(),
            rt_str,
            display_mode
        ],
    )
    .expect("insert session");
}

fn create_freelist_pages(connection: &Connection) -> i64 {
    connection
        .execute_batch("CREATE TABLE __vacuum_pad (payload BLOB);")
        .expect("create pad");
    for _ in 0..80 {
        connection
            .execute(
                "INSERT INTO __vacuum_pad (payload) VALUES (zeroblob(4096))",
                [],
            )
            .expect("pad");
    }
    connection
        .execute_batch("DROP TABLE __vacuum_pad;")
        .expect("drop pad");
    let count = freelist_count(connection);
    assert!(count > 0);
    count
}

fn freelist_count(connection: &Connection) -> i64 {
    connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("freelist_count")
}

pub(super) fn issue_service(conn: &Connection) -> IssueService<'_> {
    IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn))
}

#[test]
fn transition_issue_to_backlog_cleans_logs_attachments_and_reclaims_pages() {
    let (temp, repo_dir, data_dir, db) = open_disk_fixture();
    let run_log = log_file(&data_dir, "runtime", "s-11.log");
    let run_rt = log_file(&data_dir, "replay", "s-11-rt.jsonl");
    let run_att = att_file(&data_dir, 11, "shot.png");
    let stop_log = log_file(&data_dir, "runtime", "s-12.jsonl");
    let stop_rt = log_file(&data_dir, "replay", "s-12-rt.jsonl");
    let stop_att = att_file(&data_dir, 12, "shot.png");
    let sibling_att = att_file(&data_dir, 99, "keep.png");
    let outside_log = temp.path().join("outside-backlog.log");

    for path in [
        &run_log,
        &run_rt,
        &run_att,
        &stop_log,
        &stop_rt,
        &stop_att,
        &sibling_att,
        &outside_log,
    ] {
        write_file(path, b"payload");
    }

    seed_issue_and_session(
        &db.connection,
        1,
        1,
        "running",
        11,
        1,
        "running",
        "tui",
        &repo_dir,
        &run_log,
        Some(&run_rt),
    );
    seed_issue_and_session(
        &db.connection,
        2,
        2,
        "review",
        12,
        2,
        "stopped",
        "json",
        &repo_dir,
        &stop_log,
        Some(&stop_rt),
    );
    let missing_log = log_file(&data_dir, "runtime", "missing-13.log");
    seed_issue_and_session(
        &db.connection,
        3,
        3,
        "review",
        13,
        3,
        "stopped",
        "tui",
        &repo_dir,
        &missing_log,
        None,
    );

    let freelist_before = create_freelist_pages(&db.connection);
    let svc = issue_service(&db.connection);
    for issue_id in [1, 2, 3] {
        svc.advance_issue_status(AdvanceIssueStatusInput {
            project_id: 1,
            issue_id,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        })
        .expect("rollback to backlog");
    }

    assert!(!run_log.exists() && !run_rt.exists() && !run_att.parent().expect("att").exists());
    assert!(!stop_log.exists() && !stop_rt.exists() && !stop_att.parent().expect("att").exists());
    assert!(sibling_att.is_file());
    assert!(freelist_count(&db.connection) < freelist_before);

    let traversal = log_file(&data_dir, "runtime", "../../../../outside-backlog.log");
    cleanup_backlog_session_storage(
        &data_dir,
        888,
        Some(&outside_log.to_string_lossy()),
        Some(&traversal.to_string_lossy()),
    );
    assert!(outside_log.is_file() && sibling_att.is_file());
}

#[test]
fn delete_issue_reclaims_incremental_pages() {
    let (_temp, repo_dir, data_dir, db) = open_disk_fixture();
    let log = log_file(&data_dir, "archive", "del-41.log");
    write_file(&log, b"archive");
    seed_issue_and_session(
        &db.connection,
        41,
        41,
        "completed",
        41,
        41,
        "closed",
        "tui",
        &repo_dir,
        &log,
        None,
    );

    let freelist_before = create_freelist_pages(&db.connection);
    issue_service(&db.connection)
        .delete_issue(DeleteIssueInput {
            project_id: 1,
            issue_id: 41,
            sync_delete_host: false,
        })
        .expect("delete issue");
    assert!(freelist_count(&db.connection) < freelist_before);
}
