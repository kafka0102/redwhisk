use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::super::log_path::{build_standalone_archive_log_path, build_standalone_archive_path};
use super::super::standalone_complete_test_support::{
    default_complete_input, seed_standalone_session,
};
use super::super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};
use super::*;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::issue_completion::CompleteIssueFlowAction;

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
    fs::write(path, content).expect("write test file");
}

pub(super) fn create_freelist_pages(connection: &Connection) -> i64 {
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
    assert!(count > 0, "expected freelist_count > 0");
    count
}

pub(super) fn freelist_count(connection: &Connection) -> i64 {
    connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("freelist_count")
}

#[allow(clippy::too_many_arguments)]
pub(super) fn insert_session_row(
    connection: &Connection,
    id: i64,
    number: i64,
    status: &str,
    display_mode: &str,
    provider_session_id: Option<&str>,
    log_path: &Path,
    runtime_log_path: Option<&Path>,
    list_inserted_at: i64,
) {
    let runtime_str = runtime_log_path.map(|p| p.to_string_lossy().to_string());
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, display_mode, del
             ) VALUES (
               ?1, 1, ?2, NULL, 'Standalone', 101, ?3,
               ?4, 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?5, ?6,
               ?7, ?7, ?7, NULL, ?8, 0
             )",
            params![
                id,
                number,
                provider_session_id,
                status,
                log_path.to_string_lossy().to_string(),
                runtime_str,
                list_inserted_at,
                display_mode
            ],
        )
        .expect("insert session row");
}

#[test]
fn managed_session_log_path_rejects_outside_traversal_symlink_and_bucket_mismatch() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let runtime_file = log_file(&data_dir, "runtime", "ok.jsonl");
    let archive_file = log_file(&data_dir, "archive", "arch.log");
    let sibling_bucket = data_dir
        .join("session-logs")
        .join("runtime-evil")
        .join("evil.log");
    let outside_file = temp.path().join("outside.log");
    let root_data_file = data_dir.join("redwhisk.sqlite3");

    for path in [
        &runtime_file,
        &archive_file,
        &sibling_bucket,
        &outside_file,
        &root_data_file,
    ] {
        write_file(path, b"keep");
    }

    let symlink_escape = log_file(&data_dir, "runtime", "escape.log");
    symlink(&outside_file, &symlink_escape).expect("create escape symlink");

    assert!(is_managed_session_log_path(
        &data_dir,
        &runtime_file.to_string_lossy(),
        &["runtime"]
    ));
    let missing_managed = log_file(&data_dir, "replay", "missing.jsonl");
    assert!(is_managed_session_log_path(
        &data_dir,
        &missing_managed.to_string_lossy(),
        &["runtime", "replay"]
    ));

    let traversal_up = log_file(&data_dir, "runtime", "../../../../outside.log");
    let traversal_bucket = log_file(&data_dir, "runtime", "../archive/project-1/arch.log");

    for bad in [
        "",
        "   ",
        outside_file.to_string_lossy().as_ref(),
        sibling_bucket.to_string_lossy().as_ref(),
        root_data_file.to_string_lossy().as_ref(),
        symlink_escape.to_string_lossy().as_ref(),
        traversal_up.to_string_lossy().as_ref(),
        traversal_bucket.to_string_lossy().as_ref(),
        data_dir
            .join("session-logs")
            .join("runtime")
            .to_string_lossy()
            .as_ref(),
    ] {
        assert!(
            !is_managed_session_log_path(&data_dir, bad, &["runtime", "archive", "replay"]),
            "must reject: {bad}"
        );
    }
    assert!(!is_managed_session_log_path(
        &data_dir,
        &archive_file.to_string_lossy(),
        &["runtime"]
    ));

    remove_managed_session_log_file(
        &data_dir,
        Some(&outside_file.to_string_lossy()),
        &["runtime", "archive"],
    );
    remove_managed_session_log_file(
        &data_dir,
        Some(&traversal_up.to_string_lossy()),
        &["runtime", "archive"],
    );
    remove_managed_session_log_file(
        &data_dir,
        Some(&symlink_escape.to_string_lossy()),
        &["runtime", "archive"],
    );
    remove_managed_session_log_file(
        &data_dir,
        Some(&archive_file.to_string_lossy()),
        &["runtime"],
    );
    remove_managed_session_log_file(&data_dir, None, &["runtime"]);
    remove_managed_session_log_file(
        &data_dir,
        Some(&missing_managed.to_string_lossy()),
        &["replay"],
    );
    assert!(outside_file.is_file() && archive_file.is_file());

    remove_managed_session_log_file(
        &data_dir,
        Some(&runtime_file.to_string_lossy()),
        &["runtime"],
    );
    assert!(!runtime_file.exists());

    let old_runtime = log_file(&data_dir, "runtime", "old.log");
    let new_runtime = log_file(&data_dir, "runtime", "new.jsonl");
    write_file(&old_runtime, b"old");
    write_file(&new_runtime, b"new");
    cleanup_replaced_runtime_log(
        &data_dir,
        &old_runtime.to_string_lossy(),
        &old_runtime.to_string_lossy(),
    );
    assert!(old_runtime.is_file());
    cleanup_replaced_runtime_log(
        &data_dir,
        &archive_file.to_string_lossy(),
        &new_runtime.to_string_lossy(),
    );
    assert!(archive_file.is_file());
    cleanup_replaced_runtime_log(
        &data_dir,
        &old_runtime.to_string_lossy(),
        &new_runtime.to_string_lossy(),
    );
    assert!(!old_runtime.exists() && new_runtime.is_file());
}

#[test]
fn complete_standalone_session_removes_tui_attachments_and_keeps_json_attachments() {
    let (_guard, pty) = test_pty();
    let temp = tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    let data_dir = temp.path().join("data");
    create_git_repo(&repo_dir);
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "tui");

    let tui_rt = log_file(&data_dir, "runtime", "tui-60.log");
    let tui_att = att_file(&data_dir, 60, "tui.png");
    let json_rt = log_file(&data_dir, "runtime", "json-61.jsonl");
    let json_att = att_file(&data_dir, 61, "json.png");
    write_file(&tui_rt, b"tui final output\r\n");
    write_file(&tui_att, b"png");
    write_file(&json_rt, b"");
    write_file(&json_att, b"png");

    seed_standalone_session(
        &db.connection,
        60,
        1,
        None,
        "stopped",
        "tui",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &tui_rt.to_string_lossy(),
        Some(100),
        0,
    );
    seed_standalone_session(
        &db.connection,
        61,
        2,
        None,
        "stopped",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &json_rt.to_string_lossy(),
        Some(100),
        0,
    );

    let registry = AgentSessionRegistry::new();
    let res_tui = service(&db.connection)
        .complete_standalone_agent_session(
            &data_dir,
            default_complete_input(60),
            &pty,
            &registry,
            None,
        )
        .expect("complete tui standalone");
    assert_eq!(res_tui.action, CompleteIssueFlowAction::Completed);
    let tui_archive = build_standalone_archive_log_path(&data_dir, 1, 1).expect("tui archive");
    assert!(Path::new(&tui_archive).is_file() && !tui_rt.exists());
    assert!(
        !tui_att.parent().expect("att").exists(),
        "tui attachments must be deleted"
    );

    let res_json = service(&db.connection)
        .complete_standalone_agent_session(
            &data_dir,
            default_complete_input(61),
            &pty,
            &registry,
            None,
        )
        .expect("complete json standalone");
    assert_eq!(res_json.action, CompleteIssueFlowAction::Completed);
    super::super::async_archive::wait_for_async_archives_for_test();
    let json_archive =
        build_standalone_archive_path(&data_dir, 1, 2, "json").expect("json archive");
    assert!(Path::new(&json_archive).is_file() && !json_rt.exists());
    assert!(json_att.is_file(), "json attachments must be preserved");

    let outside = temp.path().join("outside-rt.log");
    let traversal = log_file(&data_dir, "runtime", "../../../../outside-rt.log");
    write_file(&outside, b"keep");
    cleanup_completed_session_storage(
        &data_dir,
        99,
        "json",
        &outside.to_string_lossy(),
        &json_archive,
    );
    cleanup_completed_session_storage(
        &data_dir,
        99,
        "json",
        &traversal.to_string_lossy(),
        &json_archive,
    );
    cleanup_completed_session_storage(&data_dir, 99, "json", &json_archive, &json_archive);
    assert!(outside.is_file() && Path::new(&json_archive).is_file());
}

#[test]
fn cleanup_session_storage_preserves_unmanaged_files_inside_session_logs_dir() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let evil_bucket_file = data_dir
        .join("session-logs")
        .join("runtime-evil")
        .join("evil.log");
    let stray_file = data_dir.join("session-logs").join("stray.log");
    let archive_file = log_file(&data_dir, "archive", "done.log");
    write_file(&evil_bucket_file, b"keep-evil");
    write_file(&stray_file, b"keep-stray");
    write_file(&archive_file, b"keep-archive");

    cleanup_completed_session_storage(
        &data_dir,
        101,
        "json",
        &evil_bucket_file.to_string_lossy(),
        &archive_file.to_string_lossy(),
    );
    cleanup_completed_session_storage(
        &data_dir,
        102,
        "json",
        &stray_file.to_string_lossy(),
        &archive_file.to_string_lossy(),
    );
    cleanup_backlog_session_storage(
        &data_dir,
        103,
        Some(&stray_file.to_string_lossy()),
        Some(&evil_bucket_file.to_string_lossy()),
    );

    assert!(
        evil_bucket_file.is_file(),
        "unmanaged sibling bucket under session-logs must be preserved"
    );
    assert!(
        stray_file.is_file(),
        "stray file directly under session-logs must be preserved"
    );
    assert!(archive_file.is_file());
}

#[test]
fn cleanup_session_storage_preserves_main_database_file_in_data_dir() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db_file = data_dir.join("redwhisk.sqlite3");
    let archive_file = log_file(&data_dir, "archive", "done.log");
    write_file(&db_file, b"sqlite-main-db");
    write_file(&archive_file, b"keep-archive");

    cleanup_completed_session_storage(
        &data_dir,
        104,
        "json",
        &db_file.to_string_lossy(),
        &archive_file.to_string_lossy(),
    );
    assert!(
        db_file.is_file(),
        "cleanup_completed_session_storage must never delete redwhisk.sqlite3"
    );

    cleanup_backlog_session_storage(
        &data_dir,
        105,
        Some(&db_file.to_string_lossy()),
        Some(&db_file.to_string_lossy()),
    );
    assert!(
        db_file.is_file(),
        "cleanup_backlog_session_storage must never delete redwhisk.sqlite3"
    );
}

#[test]
fn managed_session_log_path_rejects_empty_and_whitespace_buckets() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let stray_file = data_dir.join("session-logs").join("stray.log");
    write_file(&stray_file, b"keep-stray");

    assert!(
        !is_managed_session_log_path(&data_dir, &stray_file.to_string_lossy(), &[""]),
        "empty bucket name must not resolve to session-logs root"
    );
    assert!(
        !is_managed_session_log_path(&data_dir, &stray_file.to_string_lossy(), &["   "]),
        "whitespace-only bucket name must be rejected"
    );

    remove_managed_session_log_file(&data_dir, Some(&stray_file.to_string_lossy()), &[""]);
    assert!(
        stray_file.is_file(),
        "empty bucket filter must not delete stray files under session-logs"
    );

    #[cfg(unix)]
    {
        let whitespace_file = data_dir.join("session-logs").join("   ").join("evil.log");
        write_file(&whitespace_file, b"keep-whitespace");

        assert!(
            !is_managed_session_log_path(&data_dir, &whitespace_file.to_string_lossy(), &["   "]),
            "whitespace-only bucket name must not manage files in a whitespace directory"
        );

        remove_managed_session_log_file(
            &data_dir,
            Some(&whitespace_file.to_string_lossy()),
            &["   "],
        );
        assert!(
            whitespace_file.is_file(),
            "whitespace-only bucket filter must not delete files under whitespace directory"
        );
    }
}

#[test]
fn cleanup_completed_session_storage_preserves_archive_when_runtime_aliases_same_file() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let archive_file = log_file(&data_dir, "archive", "done.log");
    write_file(&archive_file, b"archived-content");

    let sep = std::path::MAIN_SEPARATOR;
    let runtime_alias_str = format!(
        "{}{sep}.{sep}done.log",
        archive_file.parent().expect("archive parent").display()
    );
    let archive_str = archive_file.to_string_lossy().to_string();
    assert_ne!(runtime_alias_str, archive_str);

    cleanup_completed_session_storage(&data_dir, 106, "json", &runtime_alias_str, &archive_str);

    assert!(
        archive_file.is_file(),
        "archive file must not be deleted when runtime_path resolves to the same canonical path"
    );
}
