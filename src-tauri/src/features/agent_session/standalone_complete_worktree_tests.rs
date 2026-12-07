use std::fs;
use std::path::Path;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::git::worktree::create_worktree_for_branch;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::DetectStandaloneAgentCommitCompletionInput;
use crate::types::issue::DetectAgentCommitCompletionOutcome;
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::standalone_complete_test_support::{
    default_complete_input, git_dir_path, git_head, seed_json_worktree_session,
    seed_standalone_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

#[test]
fn detect_standalone_agent_commit_completion_covers_all_four_outcomes() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");
    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-detect-1", "main")
        .expect("create worktree");
    let wt_path = Path::new(&created.workspace_path);
    let head_before = git_head(wt_path);

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    let runtime_log = temp.path().join("runtime-detect.jsonl");
    fs::write(&runtime_log, "").expect("write runtime");
    seed_standalone_session(
        &db.connection,
        70,
        11,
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
        1,
    );

    let registry = AgentSessionRegistry::new();
    let no_commit = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 70,
                head_before: head_before.clone(),
                actual_path: None,
            },
            &registry,
        )
        .expect("detect no commit");
    assert_eq!(
        no_commit.outcome,
        DetectAgentCommitCompletionOutcome::NoCommitDetected
    );

    fs::write(wt_path.join("uncommitted.txt"), "dirty\n").expect("write dirty");
    db.connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0 WHERE id = 70",
            [],
        )
        .expect("end turn");
    let finished_dirty = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 70,
                head_before: head_before.clone(),
                actual_path: Some(created.workspace_path.clone()),
            },
            &registry,
        )
        .expect("detect finished dirty");
    assert_eq!(
        finished_dirty.outcome,
        DetectAgentCommitCompletionOutcome::CommitTurnFinishedDirty
    );

    let wt_git_dir = git_dir_path(wt_path);
    fs::write(wt_git_dir.join("MERGE_HEAD"), format!("{head_before}\n")).expect("write MERGE_HEAD");
    let git_blocked = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 70,
                head_before: head_before.clone(),
                actual_path: None,
            },
            &registry,
        )
        .expect("detect git op blocked");
    assert_eq!(
        git_blocked.outcome,
        DetectAgentCommitCompletionOutcome::GitOperationBlocked
    );
    fs::remove_file(wt_git_dir.join("MERGE_HEAD")).expect("remove MERGE_HEAD");

    run_git(wt_path, &["add", "uncommitted.txt"]);
    run_git(wt_path, &["commit", "-m", "feat: commit"]);
    let new_head = git_head(wt_path);
    let detected = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 70,
                head_before,
                actual_path: None,
            },
            &registry,
        )
        .expect("detect commit");
    assert_eq!(
        detected.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(detected.head.as_deref(), Some(new_head.as_str()));

    // 5. Fallback to handle.last_known_cwd() when actual_path is None and differs from workspace_path.
    let wt_other = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-detect-other", "main")
        .expect("create other worktree");
    let other_path = Path::new(&wt_other.workspace_path);
    let other_head_before = git_head(other_path);
    fs::write(other_path.join("cwd.txt"), "cwd\n").expect("write cwd");
    run_git(other_path, &["add", "cwd.txt"]);
    run_git(other_path, &["commit", "-m", "feat: cwd commit"]);
    let other_head_after = git_head(other_path);
    registry.register(
        1,
        70,
        Arc::new(FakeCompleteHandle::new(Some(
            wt_other.workspace_path.clone(),
        ))),
    );
    let cwd_detected = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 70,
                head_before: other_head_before,
                actual_path: None,
            },
            &registry,
        )
        .expect("detect commit via last_known_cwd");
    assert_eq!(
        cwd_detected.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(
        cwd_detected.head.as_deref(),
        Some(other_head_after.as_str())
    );
}

#[test]
fn complete_standalone_worktree_blocks_on_conflict_target_dirty_and_git_operation() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");
    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-block-1", "main")
        .expect("create worktree");
    let wt_path = Path::new(&created.workspace_path);

    fs::write(wt_path.join("base.txt"), "worktree change\n").expect("write wt");
    run_git(wt_path, &["add", "base.txt"]);
    run_git(wt_path, &["commit", "-m", "wt change"]);
    fs::write(repo_dir.join("base.txt"), "main change\n").expect("write main");
    run_git(&repo_dir, &["add", "base.txt"]);
    run_git(&repo_dir, &["commit", "-m", "main change"]);

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    let runtime_log = temp.path().join("runtime-block.jsonl");
    fs::write(&runtime_log, "").expect("write runtime");
    seed_standalone_session(
        &db.connection,
        71,
        12,
        None,
        "stopped",
        "json",
        WorkspaceMode::Worktree,
        &created.workspace_path,
        Some(&created.workspace_path),
        Some(&created.workspace_branch),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &runtime_log.to_string_lossy(),
        Some(10),
        0,
    );
    let registry = AgentSessionRegistry::new();

    let wt_git_dir = git_dir_path(wt_path);
    let head = git_head(wt_path);
    fs::write(wt_git_dir.join("MERGE_HEAD"), format!("{head}\n")).expect("write MERGE_HEAD");
    let git_op_block = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(71),
            &pty,
            &registry,
            None,
        )
        .expect("git op block");
    assert_eq!(git_op_block.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        git_op_block.merge_block_reason.as_deref(),
        Some("git_operation")
    );
    fs::remove_file(wt_git_dir.join("MERGE_HEAD")).expect("remove MERGE_HEAD");

    fs::write(repo_dir.join("base.txt"), "dirty on target\n").expect("dirty target");
    let target_dirty_block = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(71),
            &pty,
            &registry,
            None,
        )
        .expect("target dirty block");
    assert_eq!(target_dirty_block.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        target_dirty_block.merge_block_reason.as_deref(),
        Some("target_worktree_dirty")
    );
    run_git(&repo_dir, &["checkout", "--", "base.txt"]);

    let conflict_block = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(71),
            &pty,
            &registry,
            None,
        )
        .expect("merge conflict block");
    assert_eq!(conflict_block.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        conflict_block.merge_block_reason.as_deref(),
        Some("merge_conflict")
    );
    assert_eq!(conflict_block.target_branch.as_deref(), Some("main"));
    assert_eq!(
        conflict_block.workspace_branch.as_deref(),
        Some("rw-block-1")
    );
    assert_eq!(
        conflict_block.workspace_path.as_deref(),
        Some(created.workspace_path.as_str())
    );
    assert_eq!(conflict_block.session_id, 71);
}

#[test]
fn detect_standalone_commit_completion_requires_both_idle_turn_and_dirty_workspace() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");
    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-detect-guard", "main")
        .expect("create worktree");
    let wt_path = Path::new(&created.workspace_path);
    let head_before = git_head(wt_path);

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        170,
        30,
        "running",
        &created.workspace_path,
        Some(&created.workspace_branch),
        WorktreeOwner::Redwhisk,
        1,
    );

    let registry = AgentSessionRegistry::new();
    let dirty_file = wt_path.join("wip.txt");
    fs::write(&dirty_file, "wip\n").expect("write dirty");

    // Counterexample 1: is_turn_running = 1, is_clean = false -> NoCommitDetected.
    let running_dirty = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 170,
                head_before: head_before.clone(),
                actual_path: None,
            },
            &registry,
        )
        .expect("running + dirty");
    assert_eq!(
        running_dirty.outcome,
        DetectAgentCommitCompletionOutcome::NoCommitDetected
    );

    // Counterexample 2: is_turn_running = 0, is_clean = true -> NoCommitDetected.
    fs::remove_file(&dirty_file).expect("remove dirty");
    db.connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0 WHERE id = 170",
            [],
        )
        .expect("mark idle");
    let idle_clean = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 170,
                head_before: head_before.clone(),
                actual_path: None,
            },
            &registry,
        )
        .expect("idle + clean");
    assert_eq!(
        idle_clean.outcome,
        DetectAgentCommitCompletionOutcome::NoCommitDetected
    );

    // Positive control: is_turn_running = 0, is_clean = false -> CommitTurnFinishedDirty.
    fs::write(&dirty_file, "wip\n").expect("write dirty");
    let idle_dirty = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 170,
                head_before,
                actual_path: None,
            },
            &registry,
        )
        .expect("idle + dirty");
    assert_eq!(
        idle_dirty.outcome,
        DetectAgentCommitCompletionOutcome::CommitTurnFinishedDirty
    );
}
