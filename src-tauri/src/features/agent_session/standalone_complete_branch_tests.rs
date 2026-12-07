use std::fs;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::git::worktree::{branch_exists, create_worktree_for_branch};
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, seed_json_worktree_session,
    seed_standalone_session,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

#[allow(clippy::too_many_arguments)]
fn seed_target_session(
    conn: &rusqlite::Connection,
    temp_dir: &Path,
    sid: i64,
    num: i64,
    workspace_path: &str,
    workspace_branch: &str,
    target_branch: Option<&str>,
    origin_branch: Option<&str>,
) {
    let log = temp_dir.join(format!("branch-{sid}.jsonl"));
    fs::write(&log, "").expect("write log");
    seed_standalone_session(
        conn,
        sid,
        num,
        None,
        "stopped",
        "json",
        WorkspaceMode::Worktree,
        workspace_path,
        Some(workspace_path),
        Some(workspace_branch),
        target_branch,
        origin_branch,
        WorktreeOwner::Redwhisk,
        &log.to_string_lossy(),
        Some(10),
        0,
    );
}

#[test]
fn complete_standalone_worktree_prefers_target_branch_over_origin_branch() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    run_git(&repo_dir, &["checkout", "-b", "other"]);
    let worktree_root = temp.path().join("worktrees");
    let created = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-standalone-9", "main")
        .expect("create worktree from main");
    commit_worktree_file(
        Path::new(&created.workspace_path),
        "feature.txt",
        "hi\n",
        "feat: standalone work",
    );

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_target_session(
        &db.connection,
        temp.path(),
        62,
        9,
        &created.workspace_path,
        &created.workspace_branch,
        Some("main"),
        Some("other"),
    );

    let result = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(62),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect("complete worktree into target_branch");
    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    assert!(result.worktree_cleaned);
    assert_eq!(result.target_branch.as_deref(), Some("main"));
    assert!(!Path::new(&created.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, &created.workspace_branch).expect("branch_exists"));

    let main_files = Command::new("git")
        .args(["ls-tree", "-r", "--name-only", "main"])
        .current_dir(&repo_dir)
        .output()
        .expect("ls-tree main");
    assert!(String::from_utf8_lossy(&main_files.stdout).contains("feature.txt"));
    let other_files = Command::new("git")
        .args(["ls-tree", "-r", "--name-only", "other"])
        .current_dir(&repo_dir)
        .output()
        .expect("ls-tree other");
    assert!(!String::from_utf8_lossy(&other_files.stdout).contains("feature.txt"));
}

#[test]
fn complete_standalone_target_branch_fallback_and_missing_worktree_priority() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    run_git(&repo_dir, &["branch", "other"]);
    let worktree_root = temp.path().join("worktrees");

    // 1. target_branch = None and Some("   ") both fall back to origin_branch ("other").
    let wt_none = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-fb-none", "other")
        .expect("wt none");
    commit_worktree_file(
        Path::new(&wt_none.workspace_path),
        "none_target.txt",
        "n\n",
        "feat: none target",
    );
    let wt_blank = create_worktree_for_branch(&repo_dir, &worktree_root, "rw-fb-blank", "other")
        .expect("wt blank");
    commit_worktree_file(
        Path::new(&wt_blank.workspace_path),
        "blank_target.txt",
        "b\n",
        "feat: blank target",
    );

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    for (sid, num, wt, target, file) in [
        (171, 31, &wt_none, None, "none_target.txt"),
        (172, 32, &wt_blank, Some("   "), "blank_target.txt"),
    ] {
        seed_target_session(
            &db.connection,
            temp.path(),
            sid,
            num,
            &wt.workspace_path,
            &wt.workspace_branch,
            target,
            Some("other"),
        );
        let res = service(&db.connection)
            .complete_standalone_agent_session(
                temp.path(),
                default_complete_input(sid),
                &pty,
                &AgentSessionRegistry::new(),
                None,
            )
            .expect("fallback completes into origin_branch");
        assert_eq!(res.action, CompleteIssueFlowAction::Completed);
        assert_eq!(res.target_branch.as_deref(), Some("other"));
        let other_tree = Command::new("git")
            .args(["ls-tree", "-r", "--name-only", "other"])
            .current_dir(&repo_dir)
            .output()
            .expect("ls-tree other");
        assert!(String::from_utf8_lossy(&other_tree.stdout).contains(file));
        assert!(!repo_dir.join(file).exists());
    }

    // 2. Missing RedWhisk worktree priority collision: target_branch ("main") != origin_branch ("other").
    let wt_unmerged_target =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-miss-other-only", "other")
            .expect("wt");
    commit_worktree_file(
        Path::new(&wt_unmerged_target.workspace_path),
        "only_in_other.txt",
        "o\n",
        "feat: only other",
    );
    fs::remove_dir_all(&wt_unmerged_target.workspace_path).expect("remove");
    run_git(&repo_dir, &["checkout", "other"]);
    run_git(&repo_dir, &["merge", "--ff-only", "rw-miss-other-only"]);
    run_git(&repo_dir, &["checkout", "main"]);

    seed_target_session(
        &db.connection,
        temp.path(),
        173,
        33,
        &wt_unmerged_target.workspace_path,
        "rw-miss-other-only",
        Some("main"),
        Some("other"),
    );
    let blocked = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(173),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect("missing checks target_branch main first");
    assert_eq!(blocked.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(blocked.target_branch.as_deref(), Some("main"));

    // Conversely, merged into target_branch ("main") but NOT origin_branch ("other") -> Completed.
    let wt_merged_target =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-miss-main-only", "main")
            .expect("wt");
    commit_worktree_file(
        Path::new(&wt_merged_target.workspace_path),
        "only_in_main.txt",
        "m\n",
        "feat: only main",
    );
    fs::remove_dir_all(&wt_merged_target.workspace_path).expect("remove");
    run_git(&repo_dir, &["merge", "--ff-only", "rw-miss-main-only"]);

    seed_target_session(
        &db.connection,
        temp.path(),
        174,
        34,
        &wt_merged_target.workspace_path,
        "rw-miss-main-only",
        Some("main"),
        Some("other"),
    );
    let completed = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(174),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect("missing merged into target_branch completes");
    assert_eq!(completed.action, CompleteIssueFlowAction::Completed);
    assert_eq!(completed.target_branch.as_deref(), Some("main"));
}

#[test]
fn complete_standalone_branch_name_override_and_drifted_missing_original_workspace() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let worktree_root = temp.path().join("worktrees");

    // 1. input.branch_name overrides missing session.workspace_branch when not drifted.
    let ext_override =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-override", "main").expect("wt");
    commit_worktree_file(
        Path::new(&ext_override.workspace_path),
        "override.txt",
        "o\n",
        "feat: override",
    );
    let ext_existing =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-real", "main").expect("wt real");
    commit_worktree_file(
        Path::new(&ext_existing.workspace_path),
        "real.txt",
        "r\n",
        "feat: real",
    );

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        184,
        44,
        "stopped",
        &ext_override.workspace_path,
        None,
        WorktreeOwner::External,
        0,
    );
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        186,
        46,
        "stopped",
        &ext_existing.workspace_path,
        Some("ext-real"),
        WorktreeOwner::External,
        0,
    );

    let registry = AgentSessionRegistry::new();
    let blank_branch = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                branch_name: Some("   ".to_string()),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(184)
            },
            &pty,
            &registry,
            None,
        )
        .expect("blank branch blocks");
    assert_eq!(blank_branch.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(blank_branch.workspace_branch, None);

    let merged = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                branch_name: Some("  ext-override  ".to_string()),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(184)
            },
            &pty,
            &registry,
            None,
        )
        .expect("branch_name override completes");
    assert_eq!(merged.action, CompleteIssueFlowAction::Completed);
    assert!(merged.worktree_cleaned);
    assert_eq!(merged.workspace_branch.as_deref(), Some("ext-override"));
    assert!(repo_dir.join("override.txt").is_file());

    let session_wins = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                branch_name: Some("wrong-branch".to_string()),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(186)
            },
            &pty,
            &registry,
            None,
        )
        .expect("session workspace_branch wins over input.branch_name");
    assert_eq!(session_wins.action, CompleteIssueFlowAction::Completed);
    assert_eq!(session_wins.workspace_branch.as_deref(), Some("ext-real"));
    assert!(repo_dir.join("real.txt").is_file());

    // 2. is_standalone_workspace_missing !actual.drifted gate:
    //    original RedWhisk workspace_path is deleted, while actual_path drifted into live worktree.
    let rw_gone =
        create_worktree_for_branch(&repo_dir, &worktree_root, "rw-gone", "main").expect("wt gone");
    commit_worktree_file(
        Path::new(&rw_gone.workspace_path),
        "gone.txt",
        "g\n",
        "feat: gone",
    );
    fs::remove_dir_all(&rw_gone.workspace_path).expect("remove original workspace");
    run_git(&repo_dir, &["merge", "--ff-only", "rw-gone"]);

    let ext_drifted =
        create_worktree_for_branch(&repo_dir, &worktree_root, "ext-drifted-live", "main")
            .expect("wt drifted");
    commit_worktree_file(
        Path::new(&ext_drifted.workspace_path),
        "drifted_live.txt",
        "live\n",
        "feat: drifted live",
    );

    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        185,
        45,
        "running",
        &rw_gone.workspace_path,
        Some("rw-gone"),
        WorktreeOwner::Redwhisk,
        0,
    );

    let confirm = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                actual_path: Some(ext_drifted.workspace_path.clone()),
                ..default_complete_input(185)
            },
            &pty,
            &registry,
            None,
        )
        .expect("drifted into live worktree must not be treated as missing");
    assert_eq!(
        confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert!(confirm.drifted);
    assert_eq!(
        confirm.workspace_branch.as_deref(),
        Some("ext-drifted-live")
    );

    let cleaned = service(&db.connection)
        .complete_standalone_agent_session(
            temp.path(),
            CompleteStandaloneAgentSessionInput {
                actual_path: Some(ext_drifted.workspace_path.clone()),
                worktree_cleanup_decision: Some(true),
                ..default_complete_input(185)
            },
            &pty,
            &registry,
            None,
        )
        .expect("cleanup drifted live");
    assert_eq!(cleaned.action, CompleteIssueFlowAction::Completed);
    assert!(cleaned.worktree_cleaned);
    assert!(!Path::new(&ext_drifted.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "ext-drifted-live").expect("branch_exists"));
    assert!(repo_dir.join("drifted_live.txt").is_file());
}
