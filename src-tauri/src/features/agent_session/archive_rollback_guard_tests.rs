use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::completion::use_case::CompletionFlow;
use crate::features::issue::IssueService;
use crate::git::operation_state::GitOperationState;
use crate::git::status::GitSnapshot;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_stream::AgentTimelineItem;
use crate::types::completion_attempt::CompletionAttemptOption;
use crate::types::issue::IssueStatus;

use super::async_archive::{
    build_issue_plain_archive_path, build_standalone_plain_archive_path,
    stage_json_session_archive_sync,
};
use super::async_archive_tests::{timeline_env, write_envelopes};
use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};
use super::ArchiveRollbackGuard;

fn write_msg(path: &Path, session_id: i64, msg_id: &str, text: &str) {
    let item = AgentTimelineItem::AssistantMessage {
        text: text.to_string().into(),
        message_id: Some(msg_id.into()),
        subagent_id: None,
    };
    write_envelopes(path, &[timeline_env(session_id, 1, item)]);
}

fn assert_restored(runtime_path: &Path, staged_path: &Path, expected_bytes: &[u8], ctx: &str) {
    assert!(
        runtime_path.is_file(),
        "{ctx}: original runtime log must be restored"
    );
    assert_eq!(
        fs::read(runtime_path).expect("read restored runtime"),
        expected_bytes,
        "{ctx}: restored bytes must match original"
    );
    assert!(
        !staged_path.exists(),
        "{ctx}: staged archive must be removed after rollback"
    );
}

fn stage_fixture(
    data_dir: &Path,
    name: &str,
    session_id: i64,
    issue_num: i64,
    seq: i64,
) -> (
    PathBuf,
    PathBuf,
    Vec<u8>,
    super::log_path::IssueSessionArchive,
) {
    let runtime = data_dir.join(format!("session-logs/runtime/project-1/{name}.jsonl"));
    write_msg(&runtime, session_id, "m1", name);
    let bytes = fs::read(&runtime).expect("read fixture bytes");
    let staged_str = build_issue_plain_archive_path(data_dir, 1, issue_num, seq).expect("staged");
    let archive = stage_json_session_archive_sync(
        staged_str.clone(),
        runtime.to_string_lossy().as_ref(),
        session_id,
        "json",
    )
    .expect("stage fixture");
    (runtime, PathBuf::from(staged_str), bytes, archive)
}

fn insert_issue_with_session(
    conn: &rusqlite::Connection,
    issue_id: i64,
    issue_number: i64,
    status: &str,
    session_id: i64,
    session_number: i64,
    session_status: &str,
    closed_at: Option<i64>,
    log_path: &str,
) {
    conn.execute(
        "INSERT INTO issues (
            id, project_id, number, title, description, status,
            created_at, updated_at, del
        ) VALUES (?1, 1, ?2, 'Guard test issue', '', ?3, 1, 1, 0)",
        params![issue_id, issue_number, status],
    )
    .expect("insert issue");
    seed_standalone_session(
        conn,
        session_id,
        session_number,
        Some(issue_id),
        session_status,
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        log_path,
        closed_at,
        0,
    );
}

#[test]
fn archive_rollback_guard_drop_replace_and_defuse_behavior() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");

    // 1a. 未 defuse 时 Drop 自动迁回原 runtime_log_path。
    let (rt_drop, staged_drop, bytes_drop, arch_drop) =
        stage_fixture(&data_dir, "guard-drop", 951, 71, 1);
    let guard_drop = ArchiveRollbackGuard::new(Some(arch_drop));
    assert!(guard_drop.as_ref().is_some());
    drop(guard_drop);
    assert_restored(&rt_drop, &staged_drop, &bytes_drop, "drop without defuse");

    // 1b. defuse 后 Drop 不回滚，staged 保留且原路径不出现。
    let (rt_defuse, staged_defuse, bytes_defuse, arch_defuse) =
        stage_fixture(&data_dir, "guard-defuse", 952, 72, 1);
    let guard_defuse = ArchiveRollbackGuard::new(Some(arch_defuse));
    let taken = guard_defuse.defuse();
    assert!(taken.is_some());
    assert!(
        !rt_defuse.exists(),
        "defused guard must not restore runtime"
    );
    assert_eq!(
        fs::read(&staged_defuse).expect("read staged after defuse"),
        bytes_defuse
    );

    // 1c. replace 会立即回滚旧值，并在 Drop 时回滚新值。
    let (rt_old, staged_old, bytes_old, arch_old) =
        stage_fixture(&data_dir, "guard-old", 953, 73, 1);
    let (rt_new, staged_new, bytes_new, arch_new) =
        stage_fixture(&data_dir, "guard-new", 954, 74, 1);
    let mut guard_replace = ArchiveRollbackGuard::new(Some(arch_old));
    guard_replace.replace(Some(arch_new));
    assert_restored(&rt_old, &staged_old, &bytes_old, "replace old archive");
    assert!(
        !rt_new.exists() && staged_new.is_file(),
        "new archive must remain staged until guard drops"
    );
    drop(guard_replace);
    assert_restored(
        &rt_new,
        &staged_new,
        &bytes_new,
        "drop replaced new archive",
    );
}

#[test]
fn standalone_complete_mark_completed_error_rolls_back_staged_archive() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempfile::tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");

    let rt = data_dir.join("session-logs/runtime/project-1/standalone-guard-961.jsonl");
    write_msg(&rt, 961, "s1", "standalone-mark-err");
    let original_bytes = fs::read(&rt).expect("read original runtime");
    seed_standalone_session(
        &db.connection,
        961,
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
            "CREATE TRIGGER fail_standalone_mark_completed
             BEFORE UPDATE ON agent_sessions
             WHEN NEW.log_path != OLD.log_path
             BEGIN SELECT RAISE(ABORT, 'injected standalone mark completed failure'); END;",
        )
        .expect("create update trigger");

    let err = service(&db.connection)
        .complete_standalone_agent_session(
            &data_dir,
            default_complete_input(961),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect_err("mark_completed trigger must fail completion");
    assert!(
        format!("{err:?}").contains("injected standalone mark completed failure"),
        "unexpected error: {err:?}"
    );
    let staged = PathBuf::from(build_standalone_plain_archive_path(&data_dir, 1, 1).expect("sp"));
    assert_restored(
        &rt,
        &staged,
        &original_bytes,
        "standalone mark_completed Err",
    );
}

#[test]
fn issue_service_complete_from_review_and_without_review_roll_back_on_mid_tx_errors() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    let issue_svc = IssueService::new(
        IssueRepository::new(&db.connection),
        ProjectRepository::new(&db.connection),
    );

    // 3a. complete_issue_from_review_in_transaction 在 insert_issue_action_in_transaction 返回 Err。
    let rt_review = data_dir.join("session-logs/runtime/project-1/issue-review-971.jsonl");
    write_msg(&rt_review, 971, "r1", "review-action-err");
    let bytes_review = fs::read(&rt_review).expect("read review runtime");
    insert_issue_with_session(
        &db.connection,
        71,
        71,
        "review",
        971,
        1,
        "running",
        None,
        rt_review.to_string_lossy().as_ref(),
    );
    db.connection
        .execute_batch(
            "CREATE TRIGGER fail_issue_action_insert
             BEFORE INSERT ON issue_actions
             BEGIN SELECT RAISE(ABORT, 'injected issue action failure'); END;",
        )
        .expect("create issue_actions trigger");

    let tx_review = db.connection.unchecked_transaction().expect("tx review");
    let err_review = issue_svc
        .complete_issue_from_review_in_transaction(&tx_review, 1, 71, 971)
        .err()
        .expect("issue action trigger must fail review completion");
    drop(tx_review);
    assert!(
        format!("{err_review:?}").contains("injected issue action failure"),
        "unexpected review error: {err_review:?}"
    );
    let staged_review =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 71, 1).expect("sr"));
    assert_restored(
        &rt_review,
        &staged_review,
        &bytes_review,
        "complete_issue_from_review insert_issue_action Err",
    );

    // 3b. complete_issue_without_review_in_transaction（活跃会话）在 insert_session_event_in_transaction 返回 Err。
    let rt_no_rev_open = data_dir.join("session-logs/runtime/project-1/issue-norev-972.jsonl");
    write_msg(&rt_no_rev_open, 972, "n1", "norev-session-event-err");
    let bytes_no_rev_open = fs::read(&rt_no_rev_open).expect("read norev open runtime");
    insert_issue_with_session(
        &db.connection,
        72,
        72,
        "planning",
        972,
        2,
        "running",
        None,
        rt_no_rev_open.to_string_lossy().as_ref(),
    );
    db.connection
        .execute_batch(
            "DROP TRIGGER fail_issue_action_insert;
             CREATE TRIGGER fail_session_event_insert
             BEFORE INSERT ON session_events
             BEGIN SELECT RAISE(ABORT, 'injected session event failure'); END;",
        )
        .expect("swap triggers");

    let tx_open = db.connection.unchecked_transaction().expect("tx open");
    let err_open = issue_svc
        .complete_issue_without_review_in_transaction(
            &tx_open,
            1,
            72,
            IssueStatus::Planning,
            Some(972),
        )
        .err()
        .expect("session event trigger must fail without-review completion");
    drop(tx_open);
    assert!(
        format!("{err_open:?}").contains("injected session event failure"),
        "unexpected open error: {err_open:?}"
    );
    let staged_open =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 72, 2).expect("so"));
    assert_restored(
        &rt_no_rev_open,
        &staged_open,
        &bytes_no_rev_open,
        "complete_issue_without_review insert_session_event Err",
    );

    // 3c. complete_issue_without_review_in_transaction（已关闭会话分支）在 insert_issue_action_in_transaction 返回 Err。
    let rt_no_rev_closed = data_dir.join("session-logs/runtime/project-1/issue-norev-973.jsonl");
    write_msg(&rt_no_rev_closed, 973, "n2", "norev-closed-action-err");
    let bytes_no_rev_closed = fs::read(&rt_no_rev_closed).expect("read norev closed runtime");
    insert_issue_with_session(
        &db.connection,
        73,
        73,
        "planning",
        973,
        3,
        "closed",
        Some(100),
        rt_no_rev_closed.to_string_lossy().as_ref(),
    );
    db.connection
        .execute_batch(
            "DROP TRIGGER fail_session_event_insert;
             CREATE TRIGGER fail_issue_action_insert
             BEFORE INSERT ON issue_actions
             BEGIN SELECT RAISE(ABORT, 'injected issue action failure'); END;",
        )
        .expect("restore issue_actions trigger");

    let tx_closed = db.connection.unchecked_transaction().expect("tx closed");
    let err_closed = issue_svc
        .complete_issue_without_review_in_transaction(
            &tx_closed,
            1,
            73,
            IssueStatus::Planning,
            Some(973),
        )
        .err()
        .expect("issue action trigger must fail closed without-review completion");
    drop(tx_closed);
    assert!(
        format!("{err_closed:?}").contains("injected issue action failure"),
        "unexpected closed error: {err_closed:?}"
    );
    let staged_closed =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 73, 3).expect("sc"));
    assert_restored(
        &rt_no_rev_closed,
        &staged_closed,
        &bytes_no_rev_closed,
        "complete_issue_without_review closed branch insert_issue_action Err",
    );
}

#[test]
fn completion_flow_transaction_rolls_back_staged_archive_on_issue_action_error() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let rt = data_dir.join("session-logs/runtime/project-1/flow-981.jsonl");
    write_msg(&rt, 981, "f1", "flow-action-err");
    let bytes = fs::read(&rt).expect("read flow runtime");
    insert_issue_with_session(
        &db.connection,
        81,
        81,
        "review",
        981,
        1,
        "running",
        None,
        rt.to_string_lossy().as_ref(),
    );
    let issue = IssueRepository::new(&db.connection)
        .find_by_id(81)
        .expect("find issue")
        .expect("issue 81");
    let session = AgentSessionRepository::new(&db.connection)
        .find_by_id(981)
        .expect("find session")
        .expect("session 981");
    let issue_svc = IssueService::new(
        IssueRepository::new(&db.connection),
        ProjectRepository::new(&db.connection),
    );
    db.connection
        .execute_batch(
            "CREATE TRIGGER fail_flow_issue_action
             BEFORE INSERT ON issue_actions
             BEGIN SELECT RAISE(ABORT, 'injected flow issue action failure'); END;",
        )
        .expect("create flow trigger");

    let snapshot = GitSnapshot {
        head: "deadbeef".to_string(),
        status_porcelain: String::new(),
        changed_files: vec![],
        operation_state: GitOperationState::None,
        is_clean: true,
    };
    let err = CompletionFlow::new(&issue_svc)
        .complete_issue_flow_transaction(
            &issue,
            &session,
            &snapshot,
            CompletionAttemptOption::CompleteManual,
            None,
            None,
            false,
            false,
        )
        .expect_err("flow issue action trigger must fail transaction");
    assert!(
        format!("{err:?}").contains("injected flow issue action failure"),
        "unexpected flow error: {err:?}"
    );
    let staged = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 81, 1).expect("sf"));
    assert_restored(
        &rt,
        &staged,
        &bytes,
        "complete_issue_flow_transaction insert_issue_action Err",
    );
}
