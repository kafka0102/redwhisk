use std::fs;
use std::path::Path;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::git::worktree::create_worktree_for_branch;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, DetectStandaloneAgentCommitCompletionInput,
};
use crate::types::issue::DetectAgentCommitCompletionOutcome;
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, git_head, seed_standalone_session,
    FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};

#[test]
fn detect_standalone_commit_completion_path_fallback_chain_levels() {
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let head_base = git_head(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let wt_working =
        create_worktree_for_branch(&repo_dir, &worktree_root, "wt-working", "main").expect("wt1");
    let wt_workspace =
        create_worktree_for_branch(&repo_dir, &worktree_root, "wt-workspace", "main").expect("wt2");
    let wt_cwd =
        create_worktree_for_branch(&repo_dir, &worktree_root, "wt-cwd", "main").expect("wt3");
    let wt_actual =
        create_worktree_for_branch(&repo_dir, &worktree_root, "wt-actual", "main").expect("wt4");

    let head_working =
        commit_worktree_file(Path::new(&wt_working.workspace_path), "f1.txt", "1\n", "c1");
    let head_workspace = commit_worktree_file(
        Path::new(&wt_workspace.workspace_path),
        "f2.txt",
        "2\n",
        "c2",
    );
    let head_cwd = commit_worktree_file(Path::new(&wt_cwd.workspace_path), "f3.txt", "3\n", "c3");
    let head_actual =
        commit_worktree_file(Path::new(&wt_actual.workspace_path), "f4.txt", "4\n", "c4");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    let log1 = temp.path().join("path-1.jsonl");
    let log2 = temp.path().join("path-2.jsonl");
    fs::write(&log1, "").expect("w1");
    fs::write(&log2, "").expect("w2");

    seed_standalone_session(
        &db.connection,
        180,
        40,
        None,
        "running",
        "json",
        WorkspaceMode::Worktree,
        &wt_working.workspace_path,
        Some(&wt_workspace.workspace_path),
        Some("wt-workspace"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log1.to_string_lossy(),
        None,
        0,
    );
    let registry = AgentSessionRegistry::new();
    registry.register(
        1,
        180,
        Arc::new(FakeCompleteHandle::new(Some(wt_cwd.workspace_path.clone()))),
    );

    // Level 1: input.actual_path > last_known_cwd > workspace_path > working_dir.
    let lvl1 = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 180,
                head_before: head_cwd.clone(),
                actual_path: Some(wt_actual.workspace_path.clone()),
            },
            &registry,
        )
        .expect("level 1");
    assert_eq!(
        lvl1.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(lvl1.head.as_deref(), Some(head_actual.as_str()));

    // Level 2: whitespace actual_path falls back to last_known_cwd (> workspace_path > working_dir).
    let lvl2 = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 180,
                head_before: head_workspace.clone(),
                actual_path: Some("   ".to_string()),
            },
            &registry,
        )
        .expect("level 2");
    assert_eq!(
        lvl2.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(lvl2.head.as_deref(), Some(head_cwd.as_str()));

    // Level 3: whitespace last_known_cwd falls back to workspace_path (> working_dir).
    registry.register(
        1,
        180,
        Arc::new(FakeCompleteHandle::new(Some("   ".to_string()))),
    );
    let lvl3 = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 180,
                head_before: head_working.clone(),
                actual_path: None,
            },
            &registry,
        )
        .expect("level 3");
    assert_eq!(
        lvl3.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(lvl3.head.as_deref(), Some(head_workspace.as_str()));

    // Level 4: whitespace workspace_path (and None) falls back to working_dir.
    seed_standalone_session(
        &db.connection,
        181,
        41,
        None,
        "running",
        "json",
        WorkspaceMode::Worktree,
        &wt_working.workspace_path,
        Some("   "),
        None,
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log2.to_string_lossy(),
        None,
        0,
    );
    let lvl4 = service(&db.connection)
        .detect_standalone_agent_commit_completion(
            temp.path(),
            DetectStandaloneAgentCommitCompletionInput {
                project_id: 1,
                session_id: 181,
                head_before: head_base,
                actual_path: None,
            },
            &registry,
        )
        .expect("level 4");
    assert_eq!(
        lvl4.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    assert_eq!(lvl4.head.as_deref(), Some(head_working.as_str()));
}

#[test]
fn complete_standalone_execution_path_fallback_chain_levels() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    let wt_working =
        create_worktree_for_branch(&repo_dir, &worktree_root, "exec-working", "main").expect("wt1");
    let wt_workspace =
        create_worktree_for_branch(&repo_dir, &worktree_root, "exec-workspace", "main")
            .expect("wt2");
    let wt_cwd =
        create_worktree_for_branch(&repo_dir, &worktree_root, "exec-cwd", "main").expect("wt3");
    let wt_actual =
        create_worktree_for_branch(&repo_dir, &worktree_root, "exec-actual", "main").expect("wt4");

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    let log1 = temp.path().join("exec-1.jsonl");
    let log2 = temp.path().join("exec-2.jsonl");
    fs::write(&log1, "").expect("w1");
    fs::write(&log2, "").expect("w2");

    seed_standalone_session(
        &db.connection,
        182,
        42,
        None,
        "running",
        "json",
        WorkspaceMode::Worktree,
        &wt_working.workspace_path,
        Some(&wt_workspace.workspace_path),
        Some("exec-workspace"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log1.to_string_lossy(),
        None,
        0,
    );
    let registry = AgentSessionRegistry::new();
    registry.register(
        1,
        182,
        Arc::new(FakeCompleteHandle::new(Some(wt_cwd.workspace_path.clone()))),
    );

    // Level 1: only wt_actual is dirty; lower levels are clean.
    let actual_dirty = Path::new(&wt_actual.workspace_path).join("d1.txt");
    fs::write(&actual_dirty, "d\n").expect("w");
    let res1 = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                actual_path: Some(wt_actual.workspace_path.clone()),
                ..default_complete_input(182)
            },
            &pty,
            &registry,
            None,
        )
        .expect("level 1");
    assert_eq!(res1.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert_eq!(
        res1.actual_path.as_deref(),
        Some(wt_actual.workspace_path.as_str())
    );
    assert_eq!(res1.workspace_branch.as_deref(), Some("exec-actual"));
    assert!(res1.drifted);
    fs::remove_file(&actual_dirty).expect("rm");

    // Level 2: whitespace actual_path falls back to last_known_cwd (only wt_cwd dirty).
    let cwd_dirty = Path::new(&wt_cwd.workspace_path).join("d2.txt");
    fs::write(&cwd_dirty, "d\n").expect("w");
    let res2 = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                actual_path: Some("   ".to_string()),
                ..default_complete_input(182)
            },
            &pty,
            &registry,
            None,
        )
        .expect("level 2");
    assert_eq!(res2.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert_eq!(
        res2.actual_path.as_deref(),
        Some(wt_cwd.workspace_path.as_str())
    );
    assert_eq!(res2.workspace_branch.as_deref(), Some("exec-cwd"));
    assert!(res2.drifted);
    fs::remove_file(&cwd_dirty).expect("rm");

    // Level 3: whitespace last_known_cwd falls back to workspace_path (only wt_workspace dirty).
    registry.register(
        1,
        182,
        Arc::new(FakeCompleteHandle::new(Some("   ".to_string()))),
    );
    let ws_dirty = Path::new(&wt_workspace.workspace_path).join("d3.txt");
    fs::write(&ws_dirty, "d\n").expect("w");
    let res3 = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(182),
            &pty,
            &registry,
            None,
        )
        .expect("level 3");
    assert_eq!(res3.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert_eq!(
        res3.actual_path.as_deref(),
        Some(wt_workspace.workspace_path.as_str())
    );
    assert!(!res3.drifted);
    fs::remove_file(&ws_dirty).expect("rm");

    // Level 4: whitespace workspace_path (and None) falls back to working_dir (only wt_working dirty).
    let work_dirty = Path::new(&wt_working.workspace_path).join("d4.txt");
    fs::write(&work_dirty, "d\n").expect("w");
    seed_standalone_session(
        &db.connection,
        183,
        43,
        None,
        "running",
        "json",
        WorkspaceMode::Worktree,
        &wt_working.workspace_path,
        Some("   "),
        Some("exec-working"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log2.to_string_lossy(),
        None,
        0,
    );
    let res4 = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(183),
            &pty,
            &registry,
            None,
        )
        .expect("level 4");
    assert_eq!(res4.action, CompleteIssueFlowAction::PromptDirtyDecision);
    assert_eq!(
        res4.actual_path.as_deref(),
        Some(wt_working.workspace_path.as_str())
    );
    assert!(!res4.drifted);
}
