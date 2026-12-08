//! 独立 Agent Session 的 `open_original_agent_session` 与 `compute_original_session_unavailable_reason` 隔离测试。

use std::ffi::OsString;
use std::fs;

use rusqlite::params;

use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::features::agent_session::log_path::build_standalone_archive_log_path;
use crate::features::agent_session::original_session::compute_original_session_unavailable_reason;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_original::OriginalSessionUnavailableReason;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::IssueStatus;

use super::original_session_tests::{
    call_open, seed_session, wait_for_probe, write_probe_sleep_script, SeedSpec, ShellGuard,
    ARCHIVE_BODY,
};
use super::tui_start_tests::{open_db, service, test_pty};

#[test]
fn open_original_agent_session_allows_completed_archived_standalone_session() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let _shell = ShellGuard::set("/bin/sh");
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("worktree");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let script = temp.path().join("codex");
    let probe = temp.path().join("probe-standalone.txt");
    write_probe_sleep_script(&script, &probe);
    let db = open_db(temp.path());
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let cmd = script.to_string_lossy().to_string();
    let mut spec = SeedSpec::completed(&repo, &ws, "codex", &cmd, Some("thread-standalone"));
    spec.issue_status = None;
    let seed = seed_session(&db.connection, spec);
    let standalone_archive =
        build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive path");
    fs::write(&standalone_archive, ARCHIVE_BODY).expect("write standalone archive");
    db.connection
        .execute(
            "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
            params![standalone_archive, seed.session_id],
        )
        .expect("update standalone archive path");

    let registry = ProjectTerminalRegistry::new();
    let result = call_open(
        &service(&db.connection),
        temp.path(),
        seed.session_id,
        &registry,
        &pty,
    )
    .expect("completed archived standalone session should open original");

    assert!(!result.used_fallback_dir);
    assert_eq!(result.working_dir, ws);
    assert_eq!(
        result.launch_command,
        format!("{cmd} resume thread-standalone")
    );
    let output = wait_for_probe(&probe);
    assert!(output.contains("ARGS=resume thread-standalone"));
    let _ = pty.kill(result.terminal_session_id);
}

#[test]
fn open_original_agent_session_rejects_unarchived_closed_and_stopped_standalone_sessions() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("worktree");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let registry = ProjectTerminalRegistry::new();

    // Case 1: Closed + runtime 日志路径（TUI exit 0 但未完成归档）应被拒。
    let case_runtime_dir = temp.path().join("case-runtime-closed");
    fs::create_dir_all(&case_runtime_dir).expect("case runtime");
    let db_runtime = open_db(&case_runtime_dir);
    let mut runtime_spec = SeedSpec::completed(&repo, &ws, "codex", "codex", Some("thread-rt"));
    runtime_spec.issue_status = None;
    let runtime_seed = seed_session(&db_runtime.connection, runtime_spec);
    let runtime_log = case_runtime_dir.join("session-logs/runtime/project-1/s1.log");
    fs::create_dir_all(runtime_log.parent().expect("parent")).expect("dir");
    fs::write(&runtime_log, "ok").expect("write");
    db_runtime
        .connection
        .execute(
            "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
            params![
                runtime_log.to_string_lossy().as_ref(),
                runtime_seed.session_id
            ],
        )
        .expect("update log");
    let err = call_open(
        &service(&db_runtime.connection),
        &case_runtime_dir,
        runtime_seed.session_id,
        &registry,
        &pty,
    )
    .expect_err("unarchived closed standalone must be rejected");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("originalSessionRequiresCompletedIssue")
    );

    // Case 2: Stopped 即使路径落在 archive/ 下（status != Closed）也应被拒。
    let case_stopped_dir = temp.path().join("case-stopped");
    fs::create_dir_all(&case_stopped_dir).expect("case stopped");
    let db_stopped = open_db(&case_stopped_dir);
    let mut stopped_spec = SeedSpec::completed(&repo, &ws, "codex", "codex", Some("thread-st"));
    stopped_spec.issue_status = None;
    stopped_spec.session_status = "stopped";
    let stopped_seed = seed_session(&db_stopped.connection, stopped_spec);
    let archive_path =
        build_standalone_archive_log_path(&case_stopped_dir, 1, 1).expect("archive path");
    fs::write(&archive_path, ARCHIVE_BODY).expect("write");
    db_stopped
        .connection
        .execute(
            "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
            params![archive_path, stopped_seed.session_id],
        )
        .expect("update log");
    let err = call_open(
        &service(&db_stopped.connection),
        &case_stopped_dir,
        stopped_seed.session_id,
        &registry,
        &pty,
    )
    .expect_err("stopped standalone must be rejected");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("originalSessionRequiresCompletedIssue")
    );
}

#[test]
fn open_original_agent_session_rejects_completed_standalone_missing_session_id() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("worktree");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let db = open_db(temp.path());
    let repo = repo_dir.to_string_lossy().to_string();
    let ws = ws_dir.to_string_lossy().to_string();
    let mut spec = SeedSpec::completed(&repo, &ws, "codex", "codex", None);
    spec.issue_status = None;
    let seed = seed_session(&db.connection, spec);
    let standalone_archive =
        build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive path");
    fs::write(&standalone_archive, ARCHIVE_BODY).expect("write");
    db.connection
        .execute(
            "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
            params![standalone_archive, seed.session_id],
        )
        .expect("update");

    let registry = ProjectTerminalRegistry::new();
    let err = call_open(
        &service(&db.connection),
        temp.path(),
        seed.session_id,
        &registry,
        &pty,
    )
    .expect_err("completed standalone without provider_session_id fails on missingResumeSessionId");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("missingResumeSessionId"));
}

#[test]
fn compute_original_session_unavailable_reason_covers_standalone_and_issue_matrix() {
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    let ws_dir = temp.path().join("ws");
    fs::create_dir_all(&repo_dir).expect("repo");
    fs::create_dir_all(&ws_dir).expect("ws");
    let repo = repo_dir.to_string_lossy();
    let ws = ws_dir.to_string_lossy();

    assert_eq!(
        compute_original_session_unavailable_reason(
            None,
            true,
            &AgentType::Codex,
            Some("c-1"),
            Some(&ws),
            &ws,
            &repo,
        ),
        None
    );
    assert_eq!(
        compute_original_session_unavailable_reason(
            None,
            true,
            &AgentType::Codex,
            None,
            Some(&ws),
            &ws,
            &repo,
        ),
        Some(OriginalSessionUnavailableReason::MissingSessionId)
    );
    assert_eq!(
        compute_original_session_unavailable_reason(
            None,
            true,
            &AgentType::DeepSeek,
            Some("ds-1"),
            Some(&ws),
            &ws,
            &repo,
        ),
        Some(OriginalSessionUnavailableReason::TuiResumeNotSupported)
    );
    assert_eq!(
        compute_original_session_unavailable_reason(
            None,
            false,
            &AgentType::DeepSeek,
            None,
            Some(&ws),
            &ws,
            &repo,
        ),
        None
    );
    assert_eq!(
        compute_original_session_unavailable_reason(
            Some(&IssueStatus::Completed),
            false,
            &AgentType::Codex,
            None,
            Some(&ws),
            &ws,
            &repo,
        ),
        Some(OriginalSessionUnavailableReason::MissingSessionId)
    );
}
