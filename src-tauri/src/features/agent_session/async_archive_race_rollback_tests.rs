use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::IssueService;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_stream::AgentTimelineItem;

use super::async_archive::{
    build_issue_plain_archive_path, build_standalone_plain_archive_path,
    enqueue_async_json_archive_compression, register_active_archive_for_test,
    rollback_staged_or_temp_archive, run_async_json_archive_compression_now,
    stage_json_session_archive_sync,
};
use super::async_archive_tests::{timeline_env, write_envelopes};
use super::log_path::IssueSessionArchive;
use super::session_log_gc::{run_session_log_gc_with_cas_hook, SessionLogBudgetConfig};
use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};

fn test_now() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_003_600)
}

fn write_msg(path: &Path, session_id: i64, msg_id: &str, text: String) {
    let item = AgentTimelineItem::AssistantMessage {
        text: text.into(),
        message_id: Some(msg_id.into()),
        subagent_id: None,
    };
    write_envelopes(path, &[timeline_env(session_id, 1, item)]);
}

fn seed_closed(conn: &rusqlite::Connection, session_id: i64, num: i64, log_path: &str) {
    seed_standalone_session(
        conn,
        session_id,
        num,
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
        Some(100),
        0,
    );
}

#[test]
fn gc_holding_guard_blocks_concurrent_async_archive_enqueue_and_keeps_gz() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let plain = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 61, 1).expect("p"));
    write_msg(&plain, 601, "a1", "gc-held".into());
    seed_closed(&db.connection, 601, 1, plain.to_string_lossy().as_ref());

    let plain_str = plain.to_string_lossy().to_string();
    let (mut saw_hook, mut enqueue_ok, mut run_now) = (false, true, Ok(true));
    let (mut before, mut after) = (Vec::new(), Vec::new());

    let report = run_session_log_gc_with_cas_hook(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        test_now(),
        |_id, _src, target| {
            saw_hook = true;
            before = fs::read(target).expect("gc gz must exist before cas");
            enqueue_ok =
                enqueue_async_json_archive_compression(&data_dir, 601, 1, &plain_str, None);
            run_now = run_async_json_archive_compression_now(&data_dir, 601, 1, &plain_str, None);
            after = fs::read(target).expect("gc gz must remain intact");
        },
    );
    assert!(saw_hook && report.compressed_archives == 1);
    assert!(
        !enqueue_ok,
        "async archive enqueue must be rejected while GC holds guard"
    );
    assert_eq!(run_now.expect("run_now"), false);
    assert_eq!(after, before);

    // 持守卫且尚无 .gz 时，不会生成竞争 .gz。
    let pre_gz = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 62, 1).expect("p2"));
    write_msg(&pre_gz, 602, "a2", "no-race-gz".into());
    let _guard = register_active_archive_for_test(&pre_gz).expect("hold guard");
    let pre_gz_str = pre_gz.to_string_lossy().to_string();
    assert!(!enqueue_async_json_archive_compression(
        &data_dir,
        602,
        1,
        &pre_gz_str,
        None
    ));
    assert!(
        !run_async_json_archive_compression_now(&data_dir, 602, 1, &pre_gz_str, None)
            .expect("run_now skipped")
    );
    assert!(!PathBuf::from(format!("{pre_gz_str}.gz")).exists());
}

#[test]
fn gc_skips_legacy_plain_candidate_registered_after_snapshot() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let first = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 71, 1).expect("a"));
    write_msg(&first, 701, "a1", "x".repeat(256));
    let second = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 72, 1).expect("b"));
    write_msg(&second, 702, "a2", "small".into());
    seed_closed(&db.connection, 701, 1, first.to_string_lossy().as_ref());
    seed_closed(&db.connection, 702, 2, second.to_string_lossy().as_ref());

    let mut held_guard = None;
    let report = run_session_log_gc_with_cas_hook(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        test_now(),
        |session_id, _src, _target| {
            if session_id == 701 {
                held_guard = register_active_archive_for_test(&second);
            }
        },
    );
    assert!(held_guard.is_some());
    assert_eq!(report.compressed_archives, 1);
    assert!(
        second.is_file(),
        "candidate registered after snapshot must remain uncompressed"
    );
    assert!(!PathBuf::from(format!("{}.gz", second.display())).exists());
}

#[test]
fn evict_over_quota_skips_archive_registered_after_snapshot() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let first = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 81, 1).expect("a"));
    write_msg(&first, 801, "a1", "trigger-hook".into());
    let protected = data_dir.join("session-logs/archive/project-1/protected.jsonl.gz");
    fs::create_dir_all(protected.parent().expect("parent")).expect("mkdir");
    fs::write(&protected, b"protected-gz").expect("write protected");
    seed_closed(&db.connection, 801, 1, first.to_string_lossy().as_ref());
    seed_closed(&db.connection, 802, 2, protected.to_string_lossy().as_ref());

    let mut held_guard = None;
    let report = run_session_log_gc_with_cas_hook(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig {
            max_total_bytes: 0,
            ..SessionLogBudgetConfig::default()
        },
        test_now(),
        |session_id, _src, _target| {
            if session_id == 801 {
                held_guard = register_active_archive_for_test(&protected);
            }
        },
    );
    assert!(held_guard.is_some());
    assert!(
        protected.is_file(),
        "archive registered after snapshot must not be evicted"
    );
    assert_eq!(report.evicted_archive_files, 1);
}

#[test]
fn standalone_complete_db_failure_rolls_back_staged_archive_to_runtime() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempfile::tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");

    let rt = data_dir.join("session-logs/runtime/project-1/standalone-901.jsonl");
    write_msg(&rt, 901, "a1", "restore-me".into());
    let original_bytes = fs::read(&rt).expect("read original runtime");
    seed_standalone_session(
        &db.connection,
        901,
        1,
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
        rt.to_string_lossy().as_ref(),
        Some(100),
        0,
    );
    db.connection
        .execute_batch(
            "CREATE TRIGGER fail_session_closed_event BEFORE INSERT ON session_events
             BEGIN SELECT RAISE(ABORT, 'injected event failure'); END;",
        )
        .expect("create trigger");

    let err = service(&db.connection)
        .complete_standalone_agent_session(
            &data_dir,
            default_complete_input(901),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect_err("injected trigger must fail completion");
    assert!(
        format!("{err:?}").contains("injected event failure"),
        "unexpected error: {err:?}"
    );
    let staged = PathBuf::from(build_standalone_plain_archive_path(&data_dir, 1, 1).expect("sp"));
    assert!(
        rt.is_file(),
        "original runtime log must be restored on rollback"
    );
    assert_eq!(fs::read(&rt).expect("read restored"), original_bytes);
    assert!(
        !staged.exists(),
        "staged plain archive must be moved back on rollback"
    );
}

#[test]
fn issue_archive_update_failure_rolls_back_staged_archive_to_runtime() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let rt_err = data_dir.join("session-logs/runtime/project-1/issue-911.jsonl");
    write_msg(&rt_err, 911, "a1", "issue-err-restore".into());
    let bytes_err = fs::read(&rt_err).expect("read rt_err");
    seed_standalone_session(
        &db.connection,
        911,
        1,
        Some(11),
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        rt_err.to_string_lossy().as_ref(),
        Some(100),
        0,
    );
    let issue = IssueRepository::new(&db.connection)
        .find_by_id(11)
        .expect("find issue")
        .expect("issue 11");
    let session_err = AgentSessionRepository::new(&db.connection)
        .find_by_id(911)
        .expect("find session")
        .expect("session 911");
    let issue_svc = IssueService::new(
        IssueRepository::new(&db.connection),
        ProjectRepository::new(&db.connection),
    );
    db.connection
        .execute_batch(
            "CREATE TRIGGER fail_session_archive_update BEFORE UPDATE ON agent_sessions
             WHEN NEW.log_path != OLD.log_path
             BEGIN SELECT RAISE(ABORT, 'injected archive update failure'); END;",
        )
        .expect("create update trigger");

    let tx = db.connection.unchecked_transaction().expect("tx");
    let err = issue_svc
        .archive_issue_session_in_transaction(&tx, &issue, &session_err)
        .err()
        .expect("update trigger must fail archiving");
    drop(tx);
    assert!(
        format!("{err:?}").contains("injected archive update failure"),
        "unexpected error: {err:?}"
    );
    let staged_err =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, issue.number, 1).expect("p"));
    assert!(rt_err.is_file(), "runtime must be restored on update Err");
    assert_eq!(fs::read(&rt_err).expect("read restored"), bytes_err);
    assert!(!staged_err.exists(), "staged must be moved back on Err");

    let rt_none = data_dir.join("session-logs/runtime/project-1/issue-912.jsonl");
    write_msg(&rt_none, 912, "a2", "issue-none-restore".into());
    let bytes_none = fs::read(&rt_none).expect("read rt_none");
    let mut session_none = session_err;
    session_none.id = 912;
    session_none.number = 2;
    session_none.log_path = rt_none.to_string_lossy().to_string();

    let tx = db.connection.unchecked_transaction().expect("tx2");
    let err_none = issue_svc
        .archive_issue_session_in_transaction(&tx, &issue, &session_none)
        .err()
        .expect("missing session must fail archiving");
    drop(tx);
    assert_eq!(err_none.reason.as_deref(), Some("archiveSessionNotFound"));
    let staged_none =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, issue.number, 2).expect("p2"));
    assert!(
        rt_none.is_file(),
        "runtime must be restored on Ok(None) update"
    );
    assert_eq!(fs::read(&rt_none).expect("read restored2"), bytes_none);
    assert!(
        !staged_none.exists(),
        "staged must be moved back on Ok(None)"
    );
}

#[test]
fn rollback_staged_or_temp_archive_handles_staged_collision_temp_and_empty_cases() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");

    // 2a. staged 迁移后回滚恢复原 runtime_log_path（含父目录重建），且删除 staged 归档。
    let rt_dir = data_dir.join("session-logs/runtime/project-1");
    let orig_rt = rt_dir.join("s-2a.jsonl");
    fs::create_dir_all(&rt_dir).expect("mkdir rt");
    fs::write(&orig_rt, b"{\"kind\":\"ok\"}\n").expect("write orig");
    let staged_path = build_issue_plain_archive_path(&data_dir, 1, 92, 1).expect("sp");
    let staged = stage_json_session_archive_sync(
        staged_path.clone(),
        orig_rt.to_string_lossy().as_ref(),
        921,
        "json",
    )
    .expect("stage");
    assert_eq!(staged.runtime_path, staged.archive_path);
    assert_eq!(
        staged.staged_from_runtime_path.as_deref(),
        Some(orig_rt.to_string_lossy().as_ref())
    );
    fs::remove_dir_all(&rt_dir).expect("remove parent dir");
    rollback_staged_or_temp_archive(&staged);
    assert_eq!(
        fs::read(&orig_rt).expect("read orig"),
        b"{\"kind\":\"ok\"}\n"
    );
    assert!(!PathBuf::from(&staged_path).exists());

    // 2b. 原 runtime_log_path 已存在外部新建文件时，回滚不得覆盖。
    let rt_col = rt_dir.join("s-2b.jsonl");
    fs::write(&rt_col, b"old-content").expect("write old");
    let staged_col_path = build_issue_plain_archive_path(&data_dir, 1, 93, 1).expect("sp2");
    let staged_col = stage_json_session_archive_sync(
        staged_col_path.clone(),
        rt_col.to_string_lossy().as_ref(),
        922,
        "json",
    )
    .expect("stage2");
    fs::write(&rt_col, b"external-new").expect("write new");
    rollback_staged_or_temp_archive(&staged_col);
    assert_eq!(fs::read(&rt_col).expect("read collision"), b"external-new");
    assert!(PathBuf::from(&staged_col_path).is_file());

    // 2c. 非 staged 临时归档（runtime_path != archive_path）删除 archive_path、保留 runtime_path。
    let temp_rt = rt_dir.join("s-2c.jsonl");
    let temp_arch = data_dir.join("session-logs/archive/project-1/s-2c.log");
    fs::create_dir_all(temp_arch.parent().expect("parent")).expect("mkdir arch");
    fs::write(&temp_rt, b"rt").expect("write rt");
    fs::write(&temp_arch, b"arch").expect("write arch");
    rollback_staged_or_temp_archive(&IssueSessionArchive {
        session_id: 923,
        display_mode: "tui".to_string(),
        archive_path: temp_arch.to_string_lossy().to_string(),
        runtime_path: temp_rt.to_string_lossy().to_string(),
        staged_from_runtime_path: None,
        latest_output: None,
    });
    assert!(temp_rt.is_file() && !temp_arch.exists());

    // 2d. 源缺失写空文件场景（staged_from_runtime_path == None 且 runtime_path == archive_path）为 no-op。
    let missing_rt = rt_dir.join("missing.jsonl");
    let empty_path = build_issue_plain_archive_path(&data_dir, 1, 94, 1).expect("sp3");
    let empty = stage_json_session_archive_sync(
        empty_path.clone(),
        missing_rt.to_string_lossy().as_ref(),
        924,
        "json",
    )
    .expect("stage missing");
    assert_eq!(empty.staged_from_runtime_path, None);
    assert_eq!(empty.runtime_path, empty.archive_path);
    rollback_staged_or_temp_archive(&empty);
    assert!(PathBuf::from(&empty_path).is_file() && !missing_rt.exists());
}
