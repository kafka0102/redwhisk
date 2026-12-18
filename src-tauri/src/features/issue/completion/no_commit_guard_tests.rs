use std::fs;
use std::path::PathBuf;

use rusqlite::params;

use super::no_commit_test_support::{
    default_input, git, git_out, register_lease, setup_worktree_env,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::materialization::fallback_manifest::{
    allocate_and_register_fallback_paths, worktree_manifests_dir,
};
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::issue::service::IssueService;
use crate::git::worktree::branch_exists;
use crate::types::agent_session::WorktreeOwner;
use crate::types::issue::{DetectAgentCommitCompletionInput, DetectAgentCommitCompletionOutcome};
use crate::types::issue_completion::{
    CompleteIssueFlowAction, CompleteIssueFlowInput, DirtyWorkspaceOption,
};

fn setup_gh_env(branch: &str) -> (tempfile::TempDir, PathBuf, PathBuf, rusqlite::Connection) {
    setup_worktree_env("https://github.com/acme/redwhisk.git", branch, true)
}

#[test]
fn dirty_zero_commit_worktree_prompts_skip_autocommit_reprobe_and_still_dirty_blocks() {
    let pty = PtySessionManager::new();
    let reg = AgentSessionRegistry::new();

    // ① 自身脏 -> PromptDirtyDecision；Skip 丢弃并直清完成（不受主仓脏阻断）。
    let (temp1, repo1, wt1, conn1) = setup_gh_env("issue-16");
    fs::write(wt1.join("wip.tmp"), "wip\n").unwrap();
    let svc1 = IssueService::new(IssueRepository::new(&conn1), ProjectRepository::new(&conn1));
    let prompt = svc1
        .complete_issue_flow(default_input(16), temp1.path().join("data"), &pty, &reg)
        .expect("prompt dirty");
    assert_eq!(prompt.action, CompleteIssueFlowAction::PromptDirtyDecision);

    let skipped = svc1
        .complete_issue_flow(
            CompleteIssueFlowInput {
                dirty_decision: Some(DirtyWorkspaceOption::Skip),
                ..default_input(16)
            },
            temp1.path().join("data"),
            &pty,
            &reg,
        )
        .expect("skip dirty");
    assert_eq!(skipped.action, CompleteIssueFlowAction::Completed);
    assert!(!wt1.exists());
    assert_eq!(
        fs::read_to_string(repo1.join("base.txt")).unwrap(),
        "dirty main\n"
    );

    // ② AutoCommit 产生新提交后 ContinueConfirmed 重探刷新为有提交 -> PromptCloseoutAction。
    let (temp2, _repo2, wt2, conn2) = setup_gh_env("issue-16");
    fs::write(wt2.join("wip.tmp"), "committed\n").unwrap();
    let svc2 = IssueService::new(IssueRepository::new(&conn2), ProjectRepository::new(&conn2));
    let waiting = svc2
        .complete_issue_flow(
            CompleteIssueFlowInput {
                dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
                ..default_input(16)
            },
            temp2.path().join("data"),
            &pty,
            &reg,
        )
        .expect("auto commit");
    assert_eq!(waiting.action, CompleteIssueFlowAction::WaitingAutoCommit);
    git(&wt2, &["add", "wip.tmp"]);
    git(&wt2, &["commit", "-m", "agent commit"]);
    let detected = svc2
        .detect_agent_commit_completion(DetectAgentCommitCompletionInput {
            project_id: 1,
            issue_id: 16,
        })
        .expect("detect commit");
    assert_eq!(
        detected.outcome,
        DetectAgentCommitCompletionOutcome::CommitDetected
    );
    let reprobed = svc2
        .complete_issue_flow(
            CompleteIssueFlowInput {
                continue_after_commit: Some(true),
                ..default_input(16)
            },
            temp2.path().join("data"),
            &pty,
            &reg,
        )
        .expect("continue after commit");
    assert_eq!(
        reprobed.action,
        CompleteIssueFlowAction::PromptCloseoutAction
    );

    // ③ 未选 Skip 且 continue_after_commit=true 仍留未提交文件 -> workspace_worktree_dirty 阻断。
    let (temp3, _repo3, wt3, conn3) = setup_gh_env("issue-16");
    conn3
        .execute(
            "INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, updated_at)
             VALUES (16, 30, 'confirming_continue_after_commit', 0, 1)",
            [],
        )
        .unwrap();
    fs::write(wt3.join("extra.tmp"), "leftover\n").unwrap();
    let svc3 = IssueService::new(IssueRepository::new(&conn3), ProjectRepository::new(&conn3));
    let blocked = svc3
        .complete_issue_flow(
            CompleteIssueFlowInput {
                continue_after_commit: Some(true),
                ..default_input(16)
            },
            temp3.path().join("data"),
            &pty,
            &reg,
        )
        .expect("still dirty blocks");
    assert_eq!(blocked.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        blocked.merge_block_reason.as_deref(),
        Some("workspace_worktree_dirty")
    );
    assert!(wt3.join("extra.tmp").is_file());
}

#[test]
fn external_and_drifted_zero_commit_worktrees_confirm_keep_or_direct_clean() {
    let pty = PtySessionManager::new();
    let reg = AgentSessionRegistry::new();

    // External 保留：确认弹框后传 false 保留目录与分支。
    let (temp1, repo1, wt1, conn1) = setup_gh_env("issue-ext-keep");
    conn1
        .execute(
            "UPDATE agent_sessions SET worktree_owner = 'external' WHERE id = 30",
            [],
        )
        .unwrap();
    let svc1 = IssueService::new(IssueRepository::new(&conn1), ProjectRepository::new(&conn1));
    let c1 = svc1
        .complete_issue_flow(default_input(16), temp1.path().join("data"), &pty, &reg)
        .expect("confirm external");
    assert_eq!(c1.action, CompleteIssueFlowAction::ConfirmWorktreeCleanup);
    let kept = svc1
        .complete_issue_flow(
            CompleteIssueFlowInput {
                worktree_cleanup_decision: Some(false),
                ..default_input(16)
            },
            temp1.path().join("data"),
            &pty,
            &reg,
        )
        .expect("keep external");
    assert_eq!(kept.action, CompleteIssueFlowAction::Completed);
    assert!(wt1.is_dir());
    assert!(branch_exists(&repo1, "issue-ext-keep").unwrap());

    // External 删除：传 true 走免合并直清（主仓脏不阻断）。
    let (temp2, repo2, wt2, conn2) = setup_gh_env("issue-ext-del");
    conn2
        .execute(
            "UPDATE agent_sessions SET worktree_owner = 'external' WHERE id = 30",
            [],
        )
        .unwrap();
    let svc2 = IssueService::new(IssueRepository::new(&conn2), ProjectRepository::new(&conn2));
    let deleted = svc2
        .complete_issue_flow(
            CompleteIssueFlowInput {
                worktree_cleanup_decision: Some(true),
                ..default_input(16)
            },
            temp2.path().join("data"),
            &pty,
            &reg,
        )
        .expect("delete external");
    assert_eq!(deleted.action, CompleteIssueFlowAction::Completed);
    assert!(!wt2.exists());
    assert!(!branch_exists(&repo2, "issue-ext-del").unwrap());
    assert_eq!(
        fs::read_to_string(repo2.join("base.txt")).unwrap(),
        "dirty main\n"
    );

    // 漂移：actual_path 指向另一 worktree -> drifted=true 且走 ConfirmWorktreeCleanup，支持保留与直清闭环。
    let (temp3, repo3, wt3, conn3) = setup_gh_env("issue-16");
    let drifted_wt = temp3.path().join("worktrees").join("drifted");
    git(
        &repo3,
        &[
            "worktree",
            "add",
            "-b",
            "drifted-branch",
            drifted_wt.to_string_lossy().as_ref(),
            "main",
        ],
    );
    let svc3 = IssueService::new(IssueRepository::new(&conn3), ProjectRepository::new(&conn3));
    let drifted_path = drifted_wt.to_string_lossy().to_string();
    let drifted = svc3
        .complete_issue_flow(
            CompleteIssueFlowInput {
                actual_path: Some(drifted_path.clone()),
                ..default_input(16)
            },
            temp3.path().join("data"),
            &pty,
            &reg,
        )
        .expect("drifted confirm");
    assert!(drifted.drifted);
    assert_eq!(
        drifted.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    let kept_drifted = svc3
        .complete_issue_flow(
            CompleteIssueFlowInput {
                actual_path: Some(drifted_path),
                worktree_cleanup_decision: Some(false),
                ..default_input(16)
            },
            temp3.path().join("data"),
            &pty,
            &reg,
        )
        .expect("keep drifted");
    assert_eq!(kept_drifted.action, CompleteIssueFlowAction::Completed);
    assert!(wt3.is_dir());
    assert!(branch_exists(&repo3, "issue-16").unwrap());
    assert!(drifted_wt.is_dir());

    let (temp4, repo4, wt4, conn4) = setup_gh_env("issue-16");
    let drifted_wt4 = temp4.path().join("worktrees").join("drifted-del");
    git(
        &repo4,
        &[
            "worktree",
            "add",
            "-b",
            "drifted-branch-del",
            drifted_wt4.to_string_lossy().as_ref(),
            "main",
        ],
    );
    let svc4 = IssueService::new(IssueRepository::new(&conn4), ProjectRepository::new(&conn4));
    let drifted_path4 = drifted_wt4.to_string_lossy().to_string();
    let drifted4 = svc4
        .complete_issue_flow(
            CompleteIssueFlowInput {
                actual_path: Some(drifted_path4.clone()),
                ..default_input(16)
            },
            temp4.path().join("data"),
            &pty,
            &reg,
        )
        .expect("drifted confirm del");
    assert!(drifted4.drifted);
    assert_eq!(
        drifted4.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    let deleted_drifted = svc4
        .complete_issue_flow(
            CompleteIssueFlowInput {
                actual_path: Some(drifted_path4),
                worktree_cleanup_decision: Some(true),
                ..default_input(16)
            },
            temp4.path().join("data"),
            &pty,
            &reg,
        )
        .expect("delete drifted");
    assert_eq!(deleted_drifted.action, CompleteIssueFlowAction::Completed);
    assert!(!wt4.exists());
    assert!(!branch_exists(&repo4, "issue-16").unwrap());
    assert!(drifted_wt4.is_dir());
    assert_eq!(
        fs::read_to_string(repo4.join("base.txt")).unwrap(),
        "dirty main\n"
    );
}

#[test]
fn zero_commit_preserves_git_op_lease_skill_guard_and_missing_worktree_assessment() {
    let pty = PtySessionManager::new();
    let reg = AgentSessionRegistry::new();
    let (temp, _repo_dir, wt_dir, conn) = setup_gh_env("issue-guard");
    let data_dir = temp.path().join("data");
    register_lease(&conn, 30, &wt_dir, "issue-guard", WorktreeOwner::Redwhisk);

    // ① MERGE_HEAD -> 前置阻断 git_operation。
    let git_dir = PathBuf::from(git_out(
        &wt_dir,
        &["rev-parse", "--path-format=absolute", "--git-dir"],
    ));
    let head = git_out(&wt_dir, &["rev-parse", "HEAD"]);
    fs::write(git_dir.join("MERGE_HEAD"), format!("{head}\n")).unwrap();
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));
    let git_op = svc
        .complete_issue_flow(default_input(16), &data_dir, &pty, &reg)
        .expect("git op block");
    assert_eq!(git_op.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(git_op.merge_block_reason.as_deref(), Some("git_operation"));
    fs::remove_file(git_dir.join("MERGE_HEAD")).unwrap();

    // ② 外部活跃租约 -> worktreeInUse；释租后再完成。
    let wt_str = wt_dir.to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            workspace_path, log_path, display_mode, session_kind,
            list_inserted_at, last_active_at, started_at, del
         ) VALUES (99, 1, 99, NULL, 101, 'running', 'none', ?1, 'codex', '', 'worktree', ?1, '/tmp/s.jsonl', 'json', 'standalone', 1, 1, 1, 0)",
        params![wt_str],
    )
    .unwrap();
    let tx = conn.unchecked_transaction().unwrap();
    WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(&tx, &wt_str, 99, 150)
        .unwrap();
    tx.commit().unwrap();
    let lease_err = svc
        .complete_issue_flow(default_input(16), &data_dir, &pty, &reg)
        .expect_err("lease blocks");
    assert_eq!(lease_err.reason.as_deref(), Some("worktreeInUse"));
    assert!(wt_dir.is_dir());
    let tx = conn.unchecked_transaction().unwrap();
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 99, 200).unwrap();
    tx.commit().unwrap();

    // ③ 技能兜底 manifest 自动同步 .git/info/exclude 并正常放行，完成后清理 manifest。
    allocate_and_register_fallback_paths(&data_dir, &wt_dir, 30, ".agent/skills", &["demo".into()])
        .unwrap();
    let skill_dir = wt_dir.join(".agent/skills/demo");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "demo").unwrap();

    let completed = svc
        .complete_issue_flow(default_input(16), &data_dir, &pty, &reg)
        .expect("complete after release");
    assert_eq!(completed.action, CompleteIssueFlowAction::Completed);
    assert!(!wt_dir.exists());
    assert!(fs::read_dir(worktree_manifests_dir(&data_dir))
        .map(|mut d| d.next().is_none())
        .unwrap_or(true));

    // ④ 缺失 worktree 沿用 assess_missing_worktree：主仓干净时未合入阻断，零提交完成。
    let (temp_m, repo_m, wt_m, conn_m) = setup_gh_env("issue-miss-unmerged");
    git(&repo_m, &["checkout", "--", "base.txt"]);
    fs::write(wt_m.join("m.txt"), "m\n").unwrap();
    git(&wt_m, &["add", "m.txt"]);
    git(&wt_m, &["commit", "-m", "unmerged"]);
    fs::remove_dir_all(&wt_m).unwrap();
    let svc_m = IssueService::new(
        IssueRepository::new(&conn_m),
        ProjectRepository::new(&conn_m),
    );
    let miss_block = svc_m
        .complete_issue_flow(default_input(16), temp_m.path().join("data"), &pty, &reg)
        .expect("missing unmerged blocks");
    assert_eq!(miss_block.action, CompleteIssueFlowAction::Blocked);

    let (temp_z, repo_z, wt_z, conn_z) = setup_gh_env("issue-miss-zero");
    git(&repo_z, &["checkout", "--", "base.txt"]);
    fs::remove_dir_all(&wt_z).unwrap();
    let svc_z = IssueService::new(
        IssueRepository::new(&conn_z),
        ProjectRepository::new(&conn_z),
    );
    let miss_ok = svc_z
        .complete_issue_flow(default_input(16), temp_z.path().join("data"), &pty, &reg)
        .expect("missing zero completes");
    assert_eq!(miss_ok.action, CompleteIssueFlowAction::Completed);
}
