use std::fs;
use std::path::Path;
use std::sync::Arc;

use tempfile::tempdir;

use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::materialization::fallback_manifest::{
    allocate_and_register_fallback_paths, worktree_manifests_dir,
};
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::git::worktree::{branch_exists, create_worktree_for_branch};
use crate::types::agent_session::{ManagedWorktreeStatus, WorktreeOwner};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

use super::standalone_complete_no_commit_tests::{complete_standalone, register_standalone_lease};
use super::standalone_complete_test_support::{
    default_complete_input, git_dir_path, git_head, seed_json_worktree_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

#[test]
fn complete_standalone_no_commit_external_and_drifted_confirm_keep_or_direct_clean() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let root = temp.path().join("worktrees");

    let ext_keep = create_worktree_for_branch(&repo_dir, &root, "ext-keep", "main").unwrap();
    let ext_del = create_worktree_for_branch(&repo_dir, &root, "ext-del", "main").unwrap();
    let rw_origin = create_worktree_for_branch(&repo_dir, &root, "rw-origin", "main").unwrap();
    let drifted = create_worktree_for_branch(&repo_dir, &root, "drifted-zero", "main").unwrap();

    run_git(&repo_dir, &["checkout", "-b", "other"]);
    fs::write(repo_dir.join("base.txt"), "main dirty\n").unwrap();

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    for (sid, num, st, wt, branch, owner) in [
        (
            101,
            1,
            "stopped",
            &ext_keep.workspace_path,
            "ext-keep",
            WorktreeOwner::External,
        ),
        (
            102,
            2,
            "running",
            &ext_del.workspace_path,
            "ext-del",
            WorktreeOwner::External,
        ),
        (
            103,
            3,
            "running",
            &rw_origin.workspace_path,
            "rw-origin",
            WorktreeOwner::Redwhisk,
        ),
    ] {
        seed_json_worktree_session(
            &db.connection,
            temp.path(),
            sid,
            num,
            st,
            wt,
            Some(branch),
            owner,
            0,
        );
    }
    register_standalone_lease(
        &db.connection,
        102,
        &ext_del.workspace_path,
        "ext-del",
        WorktreeOwner::External,
    );

    let reg = AgentSessionRegistry::new();
    let svc = service(&db.connection);

    // 1. External 保留：先 ConfirmWorktreeCleanup，传 false 返回 worktree_cleaned=false 且保留盘面。
    let c1 = complete_standalone(&svc, temp.path(), default_complete_input(101), &pty, &reg);
    assert_eq!(c1.action, CompleteIssueFlowAction::ConfirmWorktreeCleanup);
    assert!(!c1.worktree_cleaned);
    let keep_in = CompleteStandaloneAgentSessionInput {
        worktree_cleanup_decision: Some(false),
        ..default_complete_input(101)
    };
    let kept = complete_standalone(&svc, temp.path(), keep_in, &pty, &reg);
    assert_eq!(kept.action, CompleteIssueFlowAction::Completed);
    assert!(!kept.worktree_cleaned);
    assert!(Path::new(&ext_keep.workspace_path).is_dir());
    assert!(branch_exists(&repo_dir, "ext-keep").unwrap());

    // 2. External 确认清理：免合并直清（主仓脏不阻断），返回 worktree_cleaned=true 且标记 'cleaned'。
    let del_in = CompleteStandaloneAgentSessionInput {
        worktree_cleanup_decision: Some(true),
        ..default_complete_input(102)
    };
    let del = complete_standalone(&svc, temp.path(), del_in, &pty, &reg);
    assert_eq!(del.action, CompleteIssueFlowAction::Completed);
    assert!(del.worktree_cleaned);
    assert!(!Path::new(&ext_del.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "ext-del").unwrap());
    let managed = WorktreeRefcountRepository::new(&db.connection)
        .find_by_workspace_path(&ext_del.workspace_path)
        .unwrap()
        .unwrap();
    assert_eq!(managed.status, ManagedWorktreeStatus::Cleaned);

    // 3. 漂移零提交 worktree：先 ConfirmWorktreeCleanup(drifted=true)，传 true 直清漂移目录与分支。
    let handle = Arc::new(FakeCompleteHandle::new(Some(
        drifted.workspace_path.clone(),
    )));
    reg.register(1, 103, handle);
    let drifted_confirm =
        complete_standalone(&svc, temp.path(), default_complete_input(103), &pty, &reg);
    assert!(drifted_confirm.drifted);
    assert_eq!(
        drifted_confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    let drifted_in = CompleteStandaloneAgentSessionInput {
        worktree_cleanup_decision: Some(true),
        ..default_complete_input(103)
    };
    let drifted_cleaned = complete_standalone(&svc, temp.path(), drifted_in, &pty, &reg);
    assert_eq!(drifted_cleaned.action, CompleteIssueFlowAction::Completed);
    assert!(drifted_cleaned.worktree_cleaned);
    assert!(!Path::new(&drifted.workspace_path).exists());
    assert!(!branch_exists(&repo_dir, "drifted-zero").unwrap());
    assert_eq!(
        fs::read_to_string(repo_dir.join("base.txt")).unwrap(),
        "main dirty\n"
    );
}

#[test]
fn complete_standalone_no_commit_preserves_git_op_lease_and_skill_guard() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let root = temp.path().join("worktrees");
    let wt = create_worktree_for_branch(&repo_dir, &root, "rw-guard", "main").unwrap();
    let wt_path = Path::new(&wt.workspace_path);

    run_git(&repo_dir, &["checkout", "-b", "other"]);
    fs::write(repo_dir.join("base.txt"), "main dirty\n").unwrap();

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        110,
        10,
        "running",
        &wt.workspace_path,
        Some("rw-guard"),
        WorktreeOwner::Redwhisk,
        0,
    );
    register_standalone_lease(
        &db.connection,
        110,
        &wt.workspace_path,
        "rw-guard",
        WorktreeOwner::Redwhisk,
    );
    seed_json_worktree_session(
        &db.connection,
        temp.path(),
        111,
        11,
        "running",
        &wt.workspace_path,
        Some("rw-guard"),
        WorktreeOwner::Redwhisk,
        0,
    );
    let tx = db.connection.unchecked_transaction().unwrap();
    WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(
        &tx,
        &wt.workspace_path,
        111,
        120,
    )
    .unwrap();
    tx.commit().unwrap();

    let reg = AgentSessionRegistry::new();
    let svc = service(&db.connection);

    // 1. MERGE_HEAD -> git_operation 阻断。
    let git_dir = git_dir_path(wt_path);
    let head = git_head(wt_path);
    fs::write(git_dir.join("MERGE_HEAD"), format!("{head}\n")).unwrap();
    let git_op = complete_standalone(&svc, temp.path(), default_complete_input(110), &pty, &reg);
    assert_eq!(git_op.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(git_op.merge_block_reason.as_deref(), Some("git_operation"));
    fs::remove_file(git_dir.join("MERGE_HEAD")).unwrap();

    // 2. 外部活跃租约 -> worktreeInUse；释租后再继续。
    let lease_err = svc
        .complete_standalone_agent_session(
            temp.path(),
            default_complete_input(110),
            &pty,
            &reg,
            None,
        )
        .expect_err("external lease must block");
    assert_eq!(lease_err.reason.as_deref(), Some("worktreeInUse"));
    assert!(wt_path.is_dir());
    let tx = db.connection.unchecked_transaction().unwrap();
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 111, 150).unwrap();
    tx.commit().unwrap();

    // 3. 兜底技能 manifest 守卫（与 complete_standalone_agent_session 的 data_dir = temp.path() 对齐）。
    allocate_and_register_fallback_paths(
        temp.path(),
        wt_path,
        110,
        ".agent/skills",
        &["demo".into()],
    )
    .unwrap();
    let skill_dir = wt_path.join(".agent/skills/demo");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "demo").unwrap();

    let ok = complete_standalone(&svc, temp.path(), default_complete_input(110), &pty, &reg);
    assert_eq!(ok.action, CompleteIssueFlowAction::Completed);
    assert!(ok.worktree_cleaned);
    assert!(!wt_path.exists());
    assert!(fs::read_dir(worktree_manifests_dir(temp.path()))
        .map(|mut d| d.next().is_none())
        .unwrap_or(true));
}

#[test]
fn complete_standalone_no_commit_dirty_prompt_skip_ignore_dirty_and_continue_block() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let root = temp.path().join("worktrees");

    let wt_skip = create_worktree_for_branch(&repo_dir, &root, "rw-skip", "main").unwrap();
    fs::write(Path::new(&wt_skip.workspace_path).join("wip.tmp"), "wip\n").unwrap();
    let wt_ign = create_worktree_for_branch(&repo_dir, &root, "rw-ign", "main").unwrap();
    fs::write(Path::new(&wt_ign.workspace_path).join("w2.tmp"), "w2\n").unwrap();
    let wt_cont = create_worktree_for_branch(&repo_dir, &root, "rw-cont", "main").unwrap();
    fs::write(Path::new(&wt_cont.workspace_path).join("l.tmp"), "l\n").unwrap();

    run_git(&repo_dir, &["checkout", "-b", "other"]);
    fs::write(repo_dir.join("base.txt"), "main dirty\n").unwrap();

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    for (sid, num, wt, branch) in [
        (81, 2, &wt_skip.workspace_path, "rw-skip"),
        (82, 3, &wt_ign.workspace_path, "rw-ign"),
        (83, 4, &wt_cont.workspace_path, "rw-cont"),
    ] {
        seed_json_worktree_session(
            &db.connection,
            temp.path(),
            sid,
            num,
            "running",
            wt,
            Some(branch),
            WorktreeOwner::Redwhisk,
            0,
        );
    }
    let reg = AgentSessionRegistry::new();
    let svc = service(&db.connection);

    let prompt = complete_standalone(&svc, temp.path(), default_complete_input(81), &pty, &reg);
    assert_eq!(prompt.action, CompleteIssueFlowAction::PromptDirtyDecision);

    let skip_in = CompleteStandaloneAgentSessionInput {
        dirty_decision: Some(DirtyWorkspaceOption::Skip),
        ..default_complete_input(81)
    };
    let skipped = complete_standalone(&svc, temp.path(), skip_in, &pty, &reg);
    assert_eq!(skipped.action, CompleteIssueFlowAction::Completed);
    assert!(skipped.worktree_cleaned);
    assert!(!Path::new(&wt_skip.workspace_path).exists());

    let ign_in = CompleteStandaloneAgentSessionInput {
        ignore_dirty: Some(true),
        ..default_complete_input(82)
    };
    let ignored = complete_standalone(&svc, temp.path(), ign_in, &pty, &reg);
    assert_eq!(ignored.action, CompleteIssueFlowAction::Completed);
    assert!(ignored.worktree_cleaned);
    assert!(!Path::new(&wt_ign.workspace_path).exists());
    assert_eq!(
        fs::read_to_string(repo_dir.join("base.txt")).unwrap(),
        "main dirty\n"
    );

    let cont_in = CompleteStandaloneAgentSessionInput {
        continue_after_commit: Some(true),
        ..default_complete_input(83)
    };
    let blocked = complete_standalone(&svc, temp.path(), cont_in, &pty, &reg);
    assert_eq!(blocked.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        blocked.merge_block_reason.as_deref(),
        Some("workspace_worktree_dirty")
    );
    assert!(Path::new(&wt_cont.workspace_path).join("l.tmp").is_file());
}
