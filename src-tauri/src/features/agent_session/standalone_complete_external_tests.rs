use std::fs;
use std::path::Path;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::git::worktree::{branch_exists, create_worktree_for_branch};
use crate::types::agent_session::WorktreeOwner;
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, seed_json_worktree_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

#[test]
fn complete_standalone_handles_external_worktree_and_missing_redwhisk_worktree() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let ext_keep =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-keep", "main").expect("wt");
    let ext_clean =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-clean", "main").expect("wt");
    commit_worktree_file(
        Path::new(&ext_clean.workspace_path),
        "ext.txt",
        "ext\n",
        "ext commit",
    );
    let wt_origin =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-origin", "main").expect("wt");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        72,
        13,
        "stopped",
        &ext_keep.workspace_path,
        Some(&ext_keep.workspace_branch),
        WorktreeOwner::External,
        0,
    );
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        73,
        14,
        "running",
        &wt_origin.workspace_path,
        Some(&wt_origin.workspace_branch),
        WorktreeOwner::Redwhisk,
        0,
    );

    let registry = AgentSessionRegistry::new();
    let confirm = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(72),
            &pty,
            &registry,
            None,
        )
        .expect("confirm external");
    assert_eq!(
        confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );

    let kept = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                worktree_cleanup_decision: Some(false),
                ..default_complete_input(72)
            },
            &pty,
            &registry,
            None,
        )
        .expect("keep external");
    assert_eq!(kept.action, CompleteIssueFlowAction::Completed);
    assert!(!kept.worktree_cleaned);
    assert!(Path::new(&ext_keep.workspace_path).exists());

    let drifted_handle = Arc::new(FakeCompleteHandle::new(Some(
        ext_clean.workspace_path.clone(),
    )));
    registry.register(1, 73, drifted_handle);
    let drifted_confirm = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(73),
            &pty,
            &registry,
            None,
        )
        .expect("drifted treated as external");
    assert!(drifted_confirm.drifted);
    assert_eq!(
        drifted_confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert_eq!(
        drifted_confirm.workspace_branch.as_deref(),
        Some("ext-clean")
    );
    let cleaned = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(73)
            },
            &pty,
            &registry,
            None,
        )
        .expect("clean external drifted");
    assert_eq!(cleaned.action, CompleteIssueFlowAction::Completed);
    assert!(cleaned.worktree_cleaned);
    assert!(!Path::new(&ext_clean.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "ext-clean").expect("branch_exists"));

    let missing_wt = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-missing", "main")
        .expect("missing wt");
    commit_worktree_file(
        Path::new(&missing_wt.workspace_path),
        "unmerged.txt",
        "u\n",
        "unmerged",
    );
    fs::remove_dir_all(&missing_wt.workspace_path).expect("remove dir");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        74,
        15,
        "stopped",
        &missing_wt.workspace_path,
        Some("rw-missing"),
        WorktreeOwner::Redwhisk,
        0,
    );
    let blocked_missing = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(74),
            &pty,
            &registry,
            None,
        )
        .expect("missing unmerged blocks");
    assert_eq!(blocked_missing.action, CompleteIssueFlowAction::Blocked);

    run_git(&repo_dir, &["merge", "--ff-only", "rw-missing"]);
    let completed_missing = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(74),
            &pty,
            &registry,
            None,
        )
        .expect("missing merged completes");
    assert_eq!(completed_missing.action, CompleteIssueFlowAction::Completed);
    assert!(!completed_missing.worktree_cleaned);
}

#[test]
fn complete_standalone_dirty_external_worktree_skip_then_cleanup_and_keep() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let ext_cleanup =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-dirty-clean", "main")
            .expect("wt");
    commit_worktree_file(
        Path::new(&ext_cleanup.workspace_path),
        "ext_done.txt",
        "done\n",
        "feat: ext commit",
    );
    fs::write(
        Path::new(&ext_cleanup.workspace_path).join("wip_ext.tmp"),
        "dirty\n",
    )
    .expect("write dirty");

    let ext_keep = create_worktree_for_branch(&repo_dir, &worktree_root, "ext-dirty-keep", "main")
        .expect("wt keep");
    let keep_dirty_file = Path::new(&ext_keep.workspace_path).join("keep_me.tmp");
    fs::write(&keep_dirty_file, "keep\n").expect("write keep dirty");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        175,
        25,
        "stopped",
        &ext_cleanup.workspace_path,
        Some("ext-dirty-clean"),
        WorktreeOwner::External,
        0,
    );
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        176,
        26,
        "stopped",
        &ext_keep.workspace_path,
        Some("ext-dirty-keep"),
        WorktreeOwner::External,
        0,
    );

    let registry = AgentSessionRegistry::new();
    let prompt = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(175),
            &pty,
            &registry,
            None,
        )
        .expect("dirty external prompts");
    assert_eq!(prompt.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert!(!prompt.ignore_dirty);

    let confirm = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::Skip),
                ..default_complete_input(175)
            },
            &pty,
            &registry,
            None,
        )
        .expect("skip dirty external advances to cleanup confirm");
    assert_eq!(
        confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert!(confirm.ignore_dirty);

    let completed = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                ignore_dirty: Some(confirm.ignore_dirty),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(175)
            },
            &pty,
            &registry,
            None,
        )
        .expect("forwarded ignore_dirty discards dirty and cleans");
    assert_eq!(completed.action, CompleteIssueFlowAction::Completed);
    assert!(completed.worktree_cleaned);
    assert!(completed.ignore_dirty);
    assert!(!Path::new(&ext_cleanup.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "ext-dirty-clean").expect("branch_exists"));
    assert!(repo_dir.join("ext_done.txt").is_file());
    assert!(!repo_dir.join("wip_ext.tmp").exists());

    let prompt_keep = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(176),
            &pty,
            &registry,
            None,
        )
        .expect("dirty external 2 prompts");
    assert_eq!(
        prompt_keep.action,
        CompleteIssueFlowAction::PromptDirtyDecision
    );
    let kept = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                worktree_cleanup_decision: Some(false),
                ..default_complete_input(176)
            },
            &pty,
            &registry,
            None,
        )
        .expect("external cleanup false skips dirty and preserves worktree");
    assert_eq!(kept.action, CompleteIssueFlowAction::Completed);
    assert!(!kept.worktree_cleaned);
    assert!(Path::new(&ext_keep.workspace_path).exists());
    assert!(keep_dirty_file.is_file());
}

#[test]
fn complete_standalone_dirty_drifted_worktree_continue_after_commit_preserves_ignore_dirty() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let rw_wt =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-orig", "main").expect("orig wt");
    let drifted_wt = create_worktree_for_branch(&repo_dir, &worktree_root, "ext-drifted", "main")
        .expect("drifted wt");
    fs::write(
        Path::new(&drifted_wt.workspace_path).join("code.txt"),
        "v1\n",
    )
    .expect("write code");
    fs::write(
        Path::new(&drifted_wt.workspace_path).join("temp.tmp"),
        "scratch\n",
    )
    .expect("write temp");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        177,
        27,
        "running",
        &rw_wt.workspace_path,
        Some("rw-orig"),
        WorktreeOwner::Redwhisk,
        0,
    );

    let registry = AgentSessionRegistry::new();
    registry.register(
        1,
        177,
        Arc::new(FakeCompleteHandle::new(Some(
            drifted_wt.workspace_path.clone(),
        ))),
    );

    let waiting = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                ..default_complete_input(177)
            },
            &pty,
            &registry,
            None,
        )
        .expect("auto commit waits");
    assert_eq!(waiting.action, CompleteIssueFlowAction::WaitingAutoCommit);
    assert!(waiting.drifted);
    assert!(!waiting.ignore_dirty);

    // Agent commits code.txt while leaving temp.tmp untracked (still dirty).
    commit_worktree_file(
        Path::new(&drifted_wt.workspace_path),
        "code.txt",
        "v1\n",
        "feat: partial commit",
    );

    let confirm = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                continue_after_commit: Some(true),
                ..default_complete_input(177)
            },
            &pty,
            &registry,
            None,
        )
        .expect("continue after commit on dirty drifted advances to cleanup");
    assert_eq!(
        confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert!(confirm.drifted);
    assert!(confirm.ignore_dirty);
    assert_eq!(confirm.workspace_branch.as_deref(), Some("ext-drifted"));

    let completed = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                ignore_dirty: Some(confirm.ignore_dirty),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(177)
            },
            &pty,
            &registry,
            None,
        )
        .expect("cleanup with ignore_dirty succeeds");
    assert_eq!(completed.action, CompleteIssueFlowAction::Completed);
    assert!(completed.worktree_cleaned);
    assert!(completed.ignore_dirty);
    assert!(!Path::new(&drifted_wt.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "ext-drifted").expect("branch_exists"));
    assert!(repo_dir.join("code.txt").is_file());
    assert!(!repo_dir.join("temp.tmp").exists());
}

#[test]
fn complete_standalone_dirty_redwhisk_cannot_bypass_with_cleanup_false() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let rw_wt = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-dirty-guard", "main")
        .expect("rw wt");
    let dirty_file = Path::new(&rw_wt.workspace_path).join("uncommitted.txt");
    fs::write(&dirty_file, "dirty\n").expect("write dirty");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        178,
        28,
        "stopped",
        &rw_wt.workspace_path,
        Some("rw-dirty-guard"),
        WorktreeOwner::Redwhisk,
        0,
    );

    let res = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                worktree_cleanup_decision: Some(false),
                ..default_complete_input(178)
            },
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect("redwhisk with cleanup false must still prompt dirty");
    assert_eq!(res.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert!(!res.ignore_dirty);
    assert!(dirty_file.is_file());
}
