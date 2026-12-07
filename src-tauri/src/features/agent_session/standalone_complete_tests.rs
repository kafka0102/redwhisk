use std::fs;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::pty_session_manager::{PtyCommandMode, PtySpawnRequest};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::{AgentSessionStatus, WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::DetectStandaloneAgentCommitCompletionInput;
use crate::types::errors::CommandErrorCode;
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::log_path::{build_standalone_archive_log_path, is_archived_issue_log_path};
use super::standalone_complete_test_support::{
    default_complete_input, seed_standalone_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty, write_sleep_script,
};

#[test]
fn complete_standalone_agent_session_rejects_issue_linked_and_already_completed_sessions() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "tui");

    seed_standalone_session(
        &db.connection,
        50,
        1,
        Some(11),
        "stopped",
        "tui",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &temp.path().join("issue.log").to_string_lossy(),
        Some(100),
        0,
    );

    let err_linked = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(50),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect_err("issue-linked session must reject complete_standalone_agent_session");
    assert_eq!(
        err_linked.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        err_linked.reason.as_deref(),
        Some("standaloneSessionRequired")
    );

    let archive_path =
        build_standalone_archive_log_path(temp.path(), 1, 2).expect("standalone archive path");
    fs::write(&archive_path, "already archived\n").expect("write archive");
    seed_standalone_session(
        &db.connection,
        51,
        2,
        None,
        "closed",
        "tui",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &archive_path,
        Some(200),
        0,
    );

    let err_completed = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(51),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect_err(
            "completed archived standalone session must reject complete_standalone_agent_session",
        );
    assert_eq!(
        err_completed.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        err_completed.reason.as_deref(),
        Some("standaloneSessionAlreadyCompleted")
    );
}

#[test]
fn detect_standalone_agent_commit_completion_rejects_missing_or_issue_linked_sessions() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");

    let err_missing = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 9999,
                head_before: "abc".to_string(),
                actual_path: None,
            },
            &AgentSessionRegistry::new(),
        )
        .expect_err("missing session must reject detect_standalone_agent_commit_completion");
    assert_eq!(err_missing.code, CommandErrorCode::IssueNotFound);
    assert_eq!(err_missing.reason.as_deref(), Some("sessionNotFound"));

    seed_standalone_session(
        &db.connection,
        52,
        3,
        Some(11),
        "running",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &temp.path().join("issue2.log").to_string_lossy(),
        None,
        1,
    );
    let err_linked = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 52,
                head_before: "abc".to_string(),
                actual_path: None,
            },
            &AgentSessionRegistry::new(),
        )
        .expect_err("issue-linked session must reject detect_standalone_agent_commit_completion");
    assert_eq!(
        err_linked.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        err_linked.reason.as_deref(),
        Some("standaloneSessionRequired")
    );

    let archive_path =
        build_standalone_archive_log_path(temp.path(), 1, 4).expect("standalone archive path");
    fs::write(&archive_path, "done\n").expect("write archive");
    seed_standalone_session(
        &db.connection,
        53,
        4,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &archive_path,
        Some(200),
        0,
    );
    let err_completed = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 53,
                head_before: "abc".to_string(),
                actual_path: None,
            },
            &AgentSessionRegistry::new(),
        )
        .expect_err(
            "completed standalone session must reject detect_standalone_agent_commit_completion",
        );
    assert_eq!(
        err_completed.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        err_completed.reason.as_deref(),
        Some("standaloneSessionAlreadyCompleted")
    );
}

#[test]
fn complete_standalone_current_branch_archives_and_closes_running_and_stopped_sessions() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    fs::write(repo_dir.join("dirty.txt"), "dirty\n").expect("write dirty");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "tui");

    let sleep_script = temp.path().join("sleep.sh");
    write_sleep_script(&sleep_script);
    let runtime_running = temp.path().join("runtime-running.log");
    fs::write(&runtime_running, "❯ fix bug\r\nDone fix.\r\n").expect("write runtime");

    seed_standalone_session(
        &db.connection,
        60,
        7,
        None,
        "running",
        "tui",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &runtime_running.to_string_lossy(),
        None,
        1,
    );
    let pending = pty
        .spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::InteractiveRun,
            command: sleep_script.to_string_lossy().to_string(),
            working_dir: repo_dir.to_string_lossy().to_string(),
            log_path: runtime_running.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 100,
            startup_check_interval_ms: 25,
            extra_env: Vec::new(),
        })
        .expect("spawn pending pty");
    pty.register_for_project(1, 60, pending, |_| {})
        .expect("register pty");

    let registry = AgentSessionRegistry::new();
    let handle = Arc::new(FakeCompleteHandle::new(None));
    registry.register(1, 60, handle.clone());

    let terminal_registry = ProjectTerminalRegistry::new();
    let temp_term = ProjectTerminalService::spawn_temporary_terminal_command(
        temp.path(),
        1,
        Some(60),
        "Temp".to_string(),
        repo_dir.to_string_lossy().to_string(),
        sleep_script.to_string_lossy().to_string(),
        sleep_script.to_string_lossy().to_string(),
        Vec::new(),
        &terminal_registry,
        &pty,
    )
    .expect("spawn temp terminal");

    let result = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(60),
            &pty,
            &registry,
            Some(&terminal_registry),
        )
        .expect("complete running standalone current_branch");
    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    assert!(!result.worktree_cleaned);
    let expected_archive =
        build_standalone_archive_log_path(temp.path(), 1, 7).expect("archive path");
    assert_eq!(
        result.archive_log_path.as_deref(),
        Some(expected_archive.as_str())
    );
    assert!(Path::new(&expected_archive).is_file());
    assert!(!runtime_running.exists(), "runtime log must be deleted");
    assert!(!pty.contains(60));
    assert!(!pty.contains(temp_term.session_id));
    assert_eq!(handle.shutdowns.load(Ordering::SeqCst), 1);

    let updated = AgentSessionRepository::new(&db.connection)
        .find_by_id(60)
        .expect("query")
        .expect("exists");
    assert_eq!(updated.status, AgentSessionStatus::Closed);
    assert_eq!(updated.log_path, expected_archive);
    assert!(is_archived_issue_log_path(temp.path(), &updated.log_path));
    let event_reason: String = db
        .connection
        .query_row(
            "SELECT json_extract(payload_json, '$.reason') FROM session_events WHERE session_id = 60 AND event_type = 'session_closed'",
            [],
            |row| row.get(0),
        )
        .expect("session_closed event");
    assert_eq!(event_reason, "standalone_session_completed");

    // Verify stopped session preserves closed_at and archives.
    let runtime_stopped = temp.path().join("runtime-stopped.log");
    fs::write(&runtime_stopped, "stopped output\r\n").expect("write stopped");
    seed_standalone_session(
        &db.connection,
        61,
        8,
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
        &runtime_stopped.to_string_lossy(),
        Some(555),
        0,
    );
    let stopped_res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(61),
            &pty,
            &registry,
            None,
        )
        .expect("complete stopped standalone");
    assert_eq!(stopped_res.action, CompleteIssueFlowAction::Completed);
    let stopped_row = AgentSessionRepository::new(&db.connection)
        .find_by_id(61)
        .expect("query")
        .expect("exists");
    assert_eq!(stopped_row.status, AgentSessionStatus::Closed);
    assert_eq!(stopped_row.closed_at, Some(555));
    assert!(!runtime_stopped.exists());

    // Verify crashed and unarchived closed sessions also complete without error.
    for (sid, num, status, closed_at) in [
        (64, 17, "crashed", Some(666)),
        (65, 18, "closed", Some(777)),
    ] {
        let log = temp.path().join(format!("runtime-{sid}.log"));
        fs::write(&log, "output\r\n").expect("write");
        seed_standalone_session(
            &db.connection,
            sid,
            num,
            None,
            status,
            "tui",
            WorkspaceMode::CurrentBranch,
            &repo_dir.to_string_lossy(),
            None,
            None,
            None,
            None,
            WorktreeOwner::External,
            &log.to_string_lossy(),
            closed_at,
            0,
        );
        let res = service(&db.connection)
            .complete_standalone_agent_session(
                temp.path(),
                default_complete_input(sid),
                &pty,
                &registry,
                None,
            )
            .expect("complete crashed or unarchived closed");
        assert_eq!(res.action, CompleteIssueFlowAction::Completed);
        assert!(!log.exists());
    }
}
