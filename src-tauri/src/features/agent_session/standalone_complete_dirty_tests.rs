use std::fs;
use std::path::Path;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::git::worktree::create_worktree_for_branch;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, git_head, seed_json_worktree_session,
    seed_standalone_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};

#[test]
fn complete_standalone_worktree_handles_dirty_prompt_auto_commit_skip_and_cancel() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");
    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-dirty-10", "main")
        .expect("create worktree");
    fs::write(Path::new(&created.workspace_path).join("wip.txt"), "wip\n").expect("write wip");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    let runtime_log = temp.path().join("runtime-dirty.jsonl");
    fs::write(&runtime_log, "").expect("write runtime");
    seed_standalone_session(
        &db.connection,
        63,
        10,
        None,
        "running",
        "json",
        WorkspaceMode::Worktree,
        &created.workspace_path,
        Some(&created.workspace_path),
        Some(&created.workspace_branch),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &runtime_log.to_string_lossy(),
        None,
        0,
    );

    let registry = AgentSessionRegistry::new();
    let prompt_res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(63),
            &pty,
            &registry,
            None,
        )
        .expect("dirty prompt");
    assert_eq!(
        prompt_res.action,
        CompleteIssueFlowAction::PromptDirtyDecision
    );
    assert_eq!(prompt_res.workspace_branch.as_deref(), Some("rw-dirty-10"));
    assert_eq!(prompt_res.target_branch.as_deref(), Some("main"));
    assert!(!prompt_res.drifted);

    let err_not_running = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                ..default_complete_input(63)
            },
            &pty,
            &registry,
            None,
        )
        .expect_err("auto commit without running handle must fail");
    assert_eq!(
        err_not_running.reason.as_deref(),
        Some("notRunningForInject")
    );

    let handle = Arc::new(FakeCompleteHandle::new(None));
    registry.register(1, 63, handle.clone());
    let head = git_head(Path::new(&created.workspace_path));
    let waiting_res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                ..default_complete_input(63)
            },
            &pty,
            &registry,
            None,
        )
        .expect("auto commit injects prompt");
    assert_eq!(
        waiting_res.action,
        CompleteIssueFlowAction::WaitingAutoCommit
    );
    assert_eq!(waiting_res.head_before.as_deref(), Some(head.as_str()));
    assert_eq!(handle.messages.lock().expect("lock").len(), 1);

    let cancel_dirty = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::Cancel),
                ..default_complete_input(63)
            },
            &pty,
            &registry,
            None,
        )
        .expect("cancel dirty");
    assert_eq!(cancel_dirty.action, CompleteIssueFlowAction::Cancelled);

    let cancel_after = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                continue_after_commit: Some(false),
                ..default_complete_input(63)
            },
            &pty,
            &registry,
            None,
        )
        .expect("cancel after commit");
    assert_eq!(cancel_after.action, CompleteIssueFlowAction::Cancelled);

    let skip_res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::Skip),
                ..default_complete_input(63)
            },
            &pty,
            &registry,
            None,
        )
        .expect("skip dirty completes");
    assert_eq!(skip_res.action, CompleteIssueFlowAction::Completed);
    assert!(skip_res.worktree_cleaned);
    assert!(!Path::new(&created.workspace_path).exists());
}

#[test]
fn complete_standalone_worktree_supports_ignore_dirty_continue_after_commit_and_tui_auto_commit() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    // 1. ignore_dirty = Some(true) without dirty_decision discards and merges.
    let wt_ignore =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-ignore-1", "main").expect("wt");
    fs::write(
        Path::new(&wt_ignore.workspace_path).join("wip.txt"),
        "wip\n",
    )
    .expect("w");
    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "tui");
    let log1 = temp.path().join("ignore.log");
    fs::write(&log1, "").expect("w");
    seed_standalone_session(
        &db.connection,
        66,
        19,
        None,
        "stopped",
        "tui",
        WorkspaceMode::Worktree,
        &wt_ignore.workspace_path,
        Some(&wt_ignore.workspace_path),
        Some("rw-ignore-1"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log1.to_string_lossy(),
        Some(10),
        0,
    );
    let registry = AgentSessionRegistry::new();
    let ignored = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                ignore_dirty: Some(true),
                ..default_complete_input(66)
            },
            &pty,
            &registry,
            None,
        )
        .expect("ignore_dirty completes");
    assert_eq!(ignored.action, CompleteIssueFlowAction::Completed);
    assert!(ignored.worktree_cleaned);

    // 2. TUI auto-commit injects via PTY and continue_after_commit = Some(true) completes.
    let wt_tui =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-tui-commit", "main").expect("wt");
    fs::write(Path::new(&wt_tui.workspace_path).join("tui.txt"), "t\n").expect("w");
    let sleep_script = temp.path().join("sleep-tui.sh");
    super::tui_start_tests::write_sleep_script(&sleep_script);
    let log2 = temp.path().join("tui-commit.log");
    fs::write(&log2, "").expect("w");
    seed_standalone_session(
        &db.connection,
        67,
        20,
        None,
        "running",
        "tui",
        WorkspaceMode::Worktree,
        &wt_tui.workspace_path,
        Some(&wt_tui.workspace_path),
        Some("rw-tui-commit"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log2.to_string_lossy(),
        None,
        0,
    );
    let pending = pty
        .spawn_pending(&crate::agent::pty_session_manager::PtySpawnRequest {
            mode: crate::agent::pty_session_manager::PtyCommandMode::InteractiveRun,
            command: sleep_script.to_string_lossy().to_string(),
            working_dir: wt_tui.workspace_path.clone(),
            log_path: log2.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 100,
            startup_check_interval_ms: 25,
            extra_env: Vec::new(),
        })
        .expect("spawn");
    pty.register_for_project(1, 67, pending, |_| {})
        .expect("reg");

    let waiting = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                ..default_complete_input(67)
            },
            &pty,
            &registry,
            None,
        )
        .expect("tui auto commit waits");
    assert_eq!(waiting.action, CompleteIssueFlowAction::WaitingAutoCommit);

    super::tui_start_tests::run_git(Path::new(&wt_tui.workspace_path), &["add", "tui.txt"]);
    super::tui_start_tests::run_git(
        Path::new(&wt_tui.workspace_path),
        &["commit", "-m", "feat: tui"],
    );
    let continued = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                continue_after_commit: Some(true),
                ..default_complete_input(67)
            },
            &pty,
            &registry,
            None,
        )
        .expect("continue after commit completes");
    assert_eq!(continued.action, CompleteIssueFlowAction::Completed);
    assert!(continued.worktree_cleaned);
}

#[test]
fn complete_standalone_auto_commit_with_continue_after_commit_skips_waiting_on_dirty() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    // 1. External dirty worktree: AutoCommit + continue_after_commit = Some(true)
    //    must NOT return WaitingAutoCommit or re-inject prompt; advances to ConfirmWorktreeCleanup.
    let ext_wt =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-cont", "main").expect("ext wt");
    fs::write(
        Path::new(&ext_wt.workspace_path).join("still.txt"),
        "dirty\n",
    )
    .expect("write");

    let rw_wt =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-cont", "main").expect("rw wt");
    commit_worktree_file(
        Path::new(&rw_wt.workspace_path),
        "committed.txt",
        "ok\n",
        "feat: committed",
    );
    fs::write(
        Path::new(&rw_wt.workspace_path).join("untracked.tmp"),
        "dirty\n",
    )
    .expect("write");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        168,
        28,
        "running",
        &ext_wt.workspace_path,
        Some("ext-cont"),
        WorktreeOwner::External,
        0,
    );
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        169,
        29,
        "running",
        &rw_wt.workspace_path,
        Some("rw-cont"),
        WorktreeOwner::Redwhisk,
        0,
    );

    let registry = AgentSessionRegistry::new();
    let ext_handle = Arc::new(FakeCompleteHandle::new(None));
    let rw_handle = Arc::new(FakeCompleteHandle::new(None));
    registry.register(1, 168, ext_handle.clone());
    registry.register(1, 169, rw_handle.clone());

    let ext_res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                continue_after_commit: Some(true),
                ..default_complete_input(168)
            },
            &pty,
            &registry,
            None,
        )
        .expect("external continues to cleanup confirm");
    assert_eq!(
        ext_res.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert!(ext_res.ignore_dirty);
    assert!(ext_handle.messages.lock().expect("lock").is_empty());

    // 2. RedWhisk dirty worktree: AutoCommit + continue_after_commit = Some(true)
    //    must NOT retrigger WaitingAutoCommit or PromptDirtyDecision; advances into merge.
    let rw_blocked = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                continue_after_commit: Some(true),
                ..default_complete_input(169)
            },
            &pty,
            &registry,
            None,
        )
        .expect("redwhisk reaches merge without re-waiting");
    assert_eq!(rw_blocked.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        rw_blocked.merge_block_reason.as_deref(),
        Some("workspace_worktree_dirty")
    );
    assert!(rw_blocked.ignore_dirty);
    assert!(rw_handle.messages.lock().expect("lock").is_empty());
}
