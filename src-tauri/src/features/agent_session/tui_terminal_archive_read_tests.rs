use std::fs;
use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use crate::agent::pty_session_manager::PtySessionManager;
use crate::db::connection::Database;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_terminal::{
    ReadAgentSessionTerminalInput, ReadAgentSessionTerminalResult,
};
use crate::types::errors::CommandError;

use super::super::log_path::build_issue_archive_log_path;
use super::super::standalone_complete_test_support::seed_standalone_session;
use super::super::tui_start_tests::{open_db, seed_project_issue_profile, service};
use super::is_archive_snapshot_path;

fn build_large_jsonl(byte_target: usize) -> (String, String, String) {
    let first_line = "{\"turn\":1,\"role\":\"user\",\"text\":\"archive-first-line\"}\n".to_string();
    let last_line =
        "{\"turn\":999,\"role\":\"assistant\",\"text\":\"archive-last-line\"}\n".to_string();
    let pad = "p".repeat(1_024);
    let mut content = first_line.clone();
    let mut idx = 2;
    while content.len() < byte_target {
        content.push_str(&format!(
            "{{\"turn\":{idx},\"role\":\"assistant\",\"text\":\"{pad}\"}}\n"
        ));
        idx += 1;
    }
    content.push_str(&last_line);
    (content, first_line, last_line)
}

fn seed_session_with_paths(
    conn: &Connection,
    session_id: i64,
    number: i64,
    log_path: &str,
    runtime_log_path: Option<&str>,
) {
    seed_standalone_session(
        conn,
        session_id,
        number,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        log_path,
        Some(200),
        0,
    );
    if let Some(runtime_path) = runtime_log_path {
        conn.execute(
            "UPDATE agent_sessions SET runtime_log_path = ?1 WHERE id = ?2",
            params![runtime_path, session_id],
        )
        .expect("set runtime_log_path");
    }
}

fn setup_disk_project(display_mode: &str) -> (TempDir, Database) {
    let temp = tempdir().expect("temp dir");
    let db = open_db(temp.path());
    let repo_dir = temp.path().join("repo");
    fs::create_dir_all(&repo_dir).expect("repo dir");
    seed_project_issue_profile(
        &db.connection,
        &repo_dir.to_string_lossy(),
        "codex",
        display_mode,
    );
    (temp, db)
}

fn read_terminal(
    conn: &Connection,
    session_id: i64,
    max_bytes: Option<usize>,
    source: Option<&str>,
) -> Result<ReadAgentSessionTerminalResult, CommandError> {
    let pty = PtySessionManager::new();
    service(conn).read_agent_session_terminal(
        ReadAgentSessionTerminalInput {
            project_id: 1,
            session_id,
            max_bytes,
            source: source.map(str::to_string),
        },
        &pty,
    )
}

#[test]
fn archive_snapshot_reads_over_512kb_completely_when_max_bytes_omitted() {
    let (temp, db) = setup_disk_project("json");

    let archive_path =
        build_issue_archive_log_path(temp.path(), 1, 11, 1).expect("archive log path");
    let (content, first_line, last_line) = build_large_jsonl(640 * 1024);
    fs::write(&archive_path, content.as_bytes()).expect("write archive log");
    seed_session_with_paths(&db.connection, 10, 1, &archive_path, None);

    let result = read_terminal(&db.connection, 10, None, None).expect("read archive snapshot");

    assert_eq!(result.is_truncated, Some(false));
    assert!(result.snapshot.len() > 512 * 1024);
    assert!(result.snapshot.starts_with(&first_line));
    assert!(result.snapshot.ends_with(&last_line));
    assert_eq!(result.snapshot, content);
}

#[test]
fn runtime_replay_source_keeps_32kb_tail_even_when_path_is_archive_or_runtime() {
    let (temp, db) = setup_disk_project("json");

    let runtime_dir = temp.path().join("session-logs/runtime/project-1");
    fs::create_dir_all(&runtime_dir).expect("runtime dir");
    let runtime_path = runtime_dir.join("runtime-1.jsonl");
    let (runtime_content, first_line, last_line) = build_large_jsonl(96 * 1024);
    fs::write(&runtime_path, runtime_content.as_bytes()).expect("write runtime log");

    let archive_path =
        build_issue_archive_log_path(temp.path(), 1, 11, 1).expect("archive log path");
    fs::write(&archive_path, runtime_content.as_bytes()).expect("write archive log");

    // 1. 常规 runtime 副本 + runtimeReplay -> 仍走 32_768 尾截断。
    seed_session_with_paths(
        &db.connection,
        20,
        2,
        &archive_path,
        Some(&runtime_path.to_string_lossy()),
    );
    let replay_res = read_terminal(&db.connection, 20, None, Some("runtimeReplay"))
        .expect("read runtime replay");
    assert_eq!(replay_res.is_truncated, Some(true));
    assert!(replay_res.snapshot.len() <= 32_768);
    assert!(!replay_res.snapshot.contains(first_line.trim()));
    assert!(replay_res.snapshot.ends_with(&last_line));

    // 2. 隔离锁死 source != Some("runtimeReplay") 子条件：即使 runtime_log_path 指向 archive/，
    //    source="runtimeReplay" 仍不得命中归档全读分支，必须保持 32_768 尾截断。
    seed_session_with_paths(&db.connection, 21, 3, &archive_path, Some(&archive_path));
    let replay_archive_res = read_terminal(&db.connection, 21, None, Some("runtimeReplay"))
        .expect("read runtimeReplay pointing to archive path");
    assert_eq!(replay_archive_res.is_truncated, Some(true));
    assert!(replay_archive_res.snapshot.len() <= 32_768);
    assert!(!replay_archive_res.snapshot.contains(first_line.trim()));

    // 3. runtimeReplay 缺失副本时返回空快照且不退回归档。
    seed_session_with_paths(&db.connection, 22, 4, &archive_path, None);
    let missing_replay = read_terminal(&db.connection, 22, None, Some("runtimeReplay"))
        .expect("read missing runtimeReplay");
    assert_eq!(missing_replay.snapshot, "");
    assert_eq!(missing_replay.is_truncated, Some(false));
}

#[test]
fn non_archive_runtime_path_keeps_32kb_tail_when_max_bytes_omitted() {
    let (temp, db) = setup_disk_project("tui");

    let runtime_dir = temp.path().join("session-logs/runtime/project-1");
    fs::create_dir_all(&runtime_dir).expect("runtime dir");
    let runtime_path = runtime_dir.join("active.log");
    let (content, first_line, last_line) = build_large_jsonl(96 * 1024);
    fs::write(&runtime_path, content.as_bytes()).expect("write runtime log");

    seed_session_with_paths(&db.connection, 30, 5, &runtime_path.to_string_lossy(), None);
    let result = read_terminal(&db.connection, 30, None, None).expect("read runtime log");

    assert_eq!(result.is_truncated, Some(true));
    assert!(result.snapshot.len() <= 32_768);
    assert!(!result.snapshot.contains(first_line.trim()));
    assert!(result.snapshot.ends_with(&last_line));
}

#[test]
fn archive_path_respects_explicit_max_bytes_probe_and_line_aligned_limit() {
    let (temp, db) = setup_disk_project("json");

    let archive_path =
        build_issue_archive_log_path(temp.path(), 1, 11, 1).expect("archive log path");
    let mut lines = String::new();
    for idx in 1..=20 {
        lines.push_str(&format!(
            "{{\"turn\":{idx},\"role\":\"assistant\",\"text\":\"line-body-{idx:02}-中文\"}}\n"
        ));
    }
    fs::write(&archive_path, lines.as_bytes()).expect("write archive");
    seed_session_with_paths(&db.connection, 40, 6, &archive_path, None);

    // 探活 maxBytes=1 必须透传且保持 <= 1 字节。
    let probe = read_terminal(&db.connection, 40, Some(1), None).expect("probe maxBytes=1");
    assert_eq!(probe.is_truncated, Some(true));
    assert!(probe.snapshot.len() <= 1);

    // 显式小上限必须透传并按整行对齐截断。
    let bounded = read_terminal(&db.connection, 40, Some(200), None).expect("read maxBytes=200");
    assert_eq!(bounded.is_truncated, Some(true));
    assert!(bounded.snapshot.len() <= 200);
    assert!(!bounded.snapshot.is_empty());
    for line in bounded.snapshot.lines() {
        serde_json::from_str::<serde_json::Value>(line)
            .expect("bounded archive line must be valid JSON");
    }

    // 归档路径为目录时应映射为 terminalSnapshotReadFailed。
    let dir_log = Path::new(&archive_path).parent().expect("archive dir");
    seed_session_with_paths(&db.connection, 41, 8, &dir_log.to_string_lossy(), None);
    let err = read_terminal(&db.connection, 41, None, None)
        .expect_err("directory archive path must fail");
    assert_eq!(err.reason.as_deref(), Some("terminalSnapshotReadFailed"));
}

#[test]
fn in_memory_db_and_data_dir_path_gating_for_archive_snapshot() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path();
    let archive_inside = build_issue_archive_log_path(data_dir, 1, 11, 1).expect("archive path");
    let runtime_inside = data_dir.join("session-logs/runtime/project-1/run.log");
    let outside_archive = temp
        .path()
        .join("other/session-logs/archive/project-1/a.log");
    fs::create_dir_all(runtime_inside.parent().expect("parent")).expect("create runtime dir");
    fs::create_dir_all(outside_archive.parent().expect("parent")).expect("create outside dir");

    assert!(is_archive_snapshot_path(Some(data_dir), &archive_inside));
    assert!(!is_archive_snapshot_path(
        Some(data_dir),
        &runtime_inside.to_string_lossy()
    ));
    assert!(!is_archive_snapshot_path(
        Some(data_dir),
        &outside_archive.to_string_lossy()
    ));

    assert!(is_archive_snapshot_path(
        None,
        "/mem/session-logs/archive/project-1/a.log"
    ));
    assert!(is_archive_snapshot_path(
        None,
        "C:\\mem\\session-logs\\archive\\project-1\\a.log"
    ));
    assert!(!is_archive_snapshot_path(
        None,
        "/mem/session-logs/../session-logs/archive/a.log"
    ));
    assert!(!is_archive_snapshot_path(
        None,
        "/mem/archive/session-logs/a.log"
    ));
    assert!(!is_archive_snapshot_path(
        None,
        "/mem/session-logs/runtime/a.log"
    ));
    assert!(!is_archive_snapshot_path(None, ""));

    // 内存库无磁盘路径（connection.path() 为空）时仍能识别 session-logs/archive 并完整读取 >512 KB 文件。
    let mem_conn = Connection::open_in_memory().expect("open in-memory db");
    MigrationRunner::default().run(&mem_conn).expect("migrate");
    seed_project_issue_profile(&mem_conn, "/tmp/mem-repo", "codex", "json");
    let (content, first_line, last_line) = build_large_jsonl(600 * 1024);
    fs::write(&archive_inside, content.as_bytes()).expect("write archive for mem db");
    seed_session_with_paths(&mem_conn, 50, 7, &archive_inside, None);

    let mem_res = read_terminal(&mem_conn, 50, None, None).expect("read archive from mem db");
    assert_eq!(mem_res.is_truncated, Some(false));
    assert!(mem_res.snapshot.starts_with(&first_line));
    assert!(mem_res.snapshot.ends_with(&last_line));
}
