use std::fs;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::flow::{gather_completion_world, ActualExecutionPath, ActualPathSource};
use super::no_commit_test_support::{
    create_git_repo, default_input, git, git_out, register_lease, setup_database,
    setup_worktree_env, NoForgeCliEnvGuard,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::issue::github_issue_mirror::with_scripted_forge_output;
use crate::features::issue::service::IssueService;
use crate::git::operation_state::GitOperationState;
use crate::git::status::GitSnapshot;
use crate::git::worktree::{branch_exists, current_branch};
use crate::types::agent_session::{ManagedWorktreeStatus, WorkspaceMode, WorktreeOwner};
use crate::types::issue::IssueStatus;
use crate::types::issue_completion::{
    CloseoutAction, CompleteIssueFlowAction, CompleteIssueFlowInput,
};

#[test]
fn gather_completion_world_guards_workspace_mode_missing_and_origin_target_priority() {
    let temp = tempdir().expect("temp dir");
    let repo_dir = temp.path().join("repo");
    let wt_dir = temp.path().join("worktrees").join("issue-16");
    create_git_repo(&repo_dir, "https://github.com/acme/redwhisk.git");
    git(
        &repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "issue-16",
            wt_dir.to_string_lossy().as_ref(),
            "main",
        ],
    );
    git(&repo_dir, &["branch", "other-base", "main"]);
    fs::write(wt_dir.join("feat.txt"), "f\n").unwrap();
    git(&wt_dir, &["add", "feat.txt"]);
    git(&wt_dir, &["commit", "-m", "feat"]);
    git(&repo_dir, &["checkout", "other-base"]);
    git(&repo_dir, &["merge", "--no-ff", "--no-edit", "issue-16"]);
    git(&repo_dir, &["checkout", "main"]);

    let conn = setup_database(&repo_dir, &wt_dir, "other-base", "main", true);
    let issue = IssueRepository::new(&conn).find_by_id(16).unwrap().unwrap();
    let project = ProjectRepository::new(&conn)
        .find_by_id(1)
        .unwrap()
        .unwrap();
    let mut session = AgentSessionRepository::new(&conn)
        .find_by_id(30)
        .unwrap()
        .unwrap();
    let actual = ActualExecutionPath {
        path: wt_dir.to_string_lossy().to_string(),
        source: ActualPathSource::StartupSnapshot,
        in_worktree: true,
        worktree_branch: Some("issue-16".to_string()),
        drifted: false,
    };
    let snap = || GitSnapshot {
        head: "abc".to_string(),
        status_porcelain: String::new(),
        changed_files: vec![],
        operation_state: GitOperationState::None,
        is_clean: true,
    };

    // origin_branch="main" 未合入，target_branch="other-base" 已合入 -> 优先 origin 判 false。
    let world_origin_first = gather_completion_world(
        &project.repo_path,
        &issue,
        &session,
        &actual,
        snap(),
        None,
        &project,
    );
    assert!(!world_origin_first.worktree_has_no_new_commits);

    // origin_branch="other-base" 已合入，target_branch="main" 未合入 -> true。
    session.origin_branch = Some("other-base".to_string());
    session.target_branch = Some("main".to_string());
    let world_origin_merged = gather_completion_world(
        &project.repo_path,
        &issue,
        &session,
        &actual,
        snap(),
        None,
        &project,
    );
    assert!(world_origin_merged.worktree_has_no_new_commits);

    // origin_branch=None 回退 target_branch="other-base" -> true。
    session.origin_branch = None;
    session.target_branch = Some("other-base".to_string());
    let world_fallback_target = gather_completion_world(
        &project.repo_path,
        &issue,
        &session,
        &actual,
        snap(),
        None,
        &project,
    );
    assert!(world_fallback_target.worktree_has_no_new_commits);

    // 探测异常（不存在的 target_branch）保守回落 false。
    session.target_branch = Some("missing-base".to_string());
    assert!(
        !gather_completion_world(
            &project.repo_path,
            &issue,
            &session,
            &actual,
            snap(),
            None,
            &project,
        )
        .worktree_has_no_new_commits
    );
    session.target_branch = Some("other-base".to_string());

    // 非 Worktree 模式即使携带有效 worktree 元数据仍必须为 false。
    session.workspace_mode = WorkspaceMode::CurrentBranch;
    assert!(
        !gather_completion_world(
            &project.repo_path,
            &issue,
            &session,
            &actual,
            snap(),
            None,
            &project,
        )
        .worktree_has_no_new_commits
    );

    // worktree 路径缺失时保守回落 false。
    session.workspace_mode = WorkspaceMode::Worktree;
    session.workspace_path = Some(temp.path().join("missing-wt").to_string_lossy().to_string());
    assert!(
        !gather_completion_world(
            &project.repo_path,
            &issue,
            &session,
            &actual,
            snap(),
            None,
            &project,
        )
        .worktree_has_no_new_commits
    );
}

#[test]
fn github_zero_commit_worktree_skips_closeout_prompt_cleans_and_enqueues_writeback() {
    let (temp, repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", true);
    let main_sha = git_out(&repo_dir, &["rev-parse", "main"]);
    let reflog_before = git_out(&repo_dir, &["reflog", "--format=%H %gs"]);
    register_lease(
        &conn,
        30,
        &worktree_dir,
        "issue-16",
        WorktreeOwner::Redwhisk,
    );
    seed_remote_writeback_fixtures(&conn);
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let (res, inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        svc.complete_issue_flow(
            default_input(16),
            temp.path().join("data"),
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
    });
    let res = res.expect("complete issue flow");

    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    assert_eq!(inv.len(), 1);
    assert!(!worktree_dir.exists());
    assert!(!branch_exists(&repo_dir, "issue-16").unwrap());
    assert_eq!(current_branch(&repo_dir).unwrap(), "other");
    assert_eq!(
        fs::read_to_string(repo_dir.join("base.txt")).unwrap(),
        "dirty main\n"
    );
    assert_eq!(git_out(&repo_dir, &["rev-parse", "main"]), main_sha);
    assert_eq!(
        git_out(&repo_dir, &["reflog", "--format=%H %gs"]),
        reflog_before
    );

    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(&worktree_dir.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(wt.status, ManagedWorktreeStatus::Cleaned);

    assert_remote_close_writeback_enqueued(&conn, 16);
}

#[test]
fn gitlab_zero_commit_skips_saved_open_pull_request_without_pr_record() {
    let (temp, _repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://gitlab.com/acme/redwhisk.git", "issue-16", false);
    conn.execute(
        "UPDATE projects SET completion_action = 'open_pull_request' WHERE id = 1",
        [],
    )
    .unwrap();
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let res = svc
        .complete_issue_flow(
            default_input(16),
            temp.path().join("data"),
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete gitlab zero-commit");
    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    assert!(!worktree_dir.exists());
    let pr_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_pull_requests WHERE issue_id = 16",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(pr_count, 0);
}

#[test]
fn github_with_new_commit_still_prompts_closeout_and_blocks_on_dirty_main() {
    let (temp, _repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", true);
    fs::write(worktree_dir.join("feat.txt"), "feat\n").unwrap();
    git(&worktree_dir, &["add", "feat.txt"]);
    git(&worktree_dir, &["commit", "-m", "feat"]);

    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));
    let data_dir = temp.path().join("data");

    let prompted = svc
        .complete_issue_flow(
            default_input(16),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("prompt closeout");
    assert_eq!(
        prompted.action,
        CompleteIssueFlowAction::PromptCloseoutAction
    );

    let blocked = svc
        .complete_issue_flow(
            CompleteIssueFlowInput {
                closeout_action: Some(CloseoutAction::MergeToBase),
                closeout_base: Some("main".to_string()),
                ..default_input(16)
            },
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("merge blocked by dirty main");
    assert_eq!(blocked.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        blocked.merge_block_reason.as_deref(),
        Some("target_worktree_dirty")
    );
    assert!(worktree_dir.is_dir());
}

#[test]
fn prompting_closeout_open_pr_downgraded_by_no_new_commits_enqueues_remote_close_writeback() {
    let (temp, repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", true);
    seed_remote_writeback_fixtures(&conn);
    seed_prompting_closeout_flow(&conn);
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let (res, inv) = {
        let _no_forge = NoForgeCliEnvGuard::enter();
        with_scripted_forge_output(vec![Ok(String::new())], || {
            svc.complete_issue_flow(
                CompleteIssueFlowInput {
                    closeout_action: Some(CloseoutAction::OpenPullRequest),
                    closeout_base: Some("main".to_string()),
                    closeout_draft: Some(false),
                    ..default_input(16)
                },
                temp.path().join("data"),
                &PtySessionManager::new(),
                &AgentSessionRegistry::new(),
            )
        })
    };
    let res = res.expect("complete downgraded open pr");

    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    assert_eq!(inv.len(), 1);
    assert!(!worktree_dir.exists());
    assert!(!branch_exists(&repo_dir, "issue-16").unwrap());
    let pr_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_pull_requests WHERE issue_id = 16",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(pr_count, 0);

    assert_remote_close_writeback_enqueued(&conn, 16);
}

#[test]
fn prompting_closeout_open_pr_with_new_commits_rejects_missing_forge_cli() {
    let (temp, repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", true);
    fs::write(worktree_dir.join("feat.txt"), "feat\n").unwrap();
    git(&worktree_dir, &["add", "feat.txt"]);
    git(&worktree_dir, &["commit", "-m", "feat"]);
    seed_prompting_closeout_flow(&conn);
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let err = {
        let _no_forge = NoForgeCliEnvGuard::enter();
        svc.complete_issue_flow(
            CompleteIssueFlowInput {
                closeout_action: Some(CloseoutAction::OpenPullRequest),
                closeout_base: Some("main".to_string()),
                closeout_draft: Some(false),
                ..default_input(16)
            },
            temp.path().join("data"),
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect_err("open pr with new commits requires forge CLI")
    };

    assert_eq!(err.reason.as_deref(), Some("forgeCliMissing"));
    assert!(worktree_dir.is_dir());
    assert!(branch_exists(&repo_dir, "issue-16").unwrap());
    let issue = IssueRepository::new(&conn).find_by_id(16).unwrap().unwrap();
    assert_eq!(issue.status, IssueStatus::Review);
}

#[test]
fn saved_open_pr_begin_with_new_commits_blocks_when_forge_cli_missing() {
    let (temp, repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", false);
    conn.execute(
        "UPDATE projects SET completion_action = 'open_pull_request' WHERE id = 1",
        [],
    )
    .unwrap();
    fs::write(worktree_dir.join("feat.txt"), "feat\n").unwrap();
    git(&worktree_dir, &["add", "feat.txt"]);
    git(&worktree_dir, &["commit", "-m", "feat"]);
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let res = {
        let _no_forge = NoForgeCliEnvGuard::enter();
        svc.complete_issue_flow(
            default_input(16),
            temp.path().join("data"),
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("saved open pr begin turns Blocked on missing CLI")
    };

    assert_eq!(res.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        res.flow.as_ref().and_then(|f| f.failure_reason.as_deref()),
        Some("forgeCliMissing")
    );
    assert!(worktree_dir.is_dir());
    assert!(branch_exists(&repo_dir, "issue-16").unwrap());
}

#[test]
fn prompting_closeout_open_pr_with_unknown_working_dir_remote_rejects_forge_unknown() {
    let (temp, _repo_dir, worktree_dir, conn) =
        setup_worktree_env("https://github.com/acme/redwhisk.git", "issue-16", true);
    fs::write(worktree_dir.join("feat.txt"), "feat\n").unwrap();
    git(&worktree_dir, &["add", "feat.txt"]);
    git(&worktree_dir, &["commit", "-m", "feat"]);
    let unknown_dir = temp.path().join("unknown-remote");
    create_git_repo(&unknown_dir, "https://example.com/acme/redwhisk.git");
    git(&unknown_dir, &["checkout", "-b", "issue-16"]);
    conn.execute(
        "UPDATE agent_sessions SET working_dir = ?1 WHERE id = 30",
        params![unknown_dir.to_string_lossy().to_string()],
    )
    .unwrap();
    seed_prompting_closeout_flow(&conn);
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    let err = {
        let _no_forge = NoForgeCliEnvGuard::enter();
        svc.complete_issue_flow(
            CompleteIssueFlowInput {
                closeout_action: Some(CloseoutAction::OpenPullRequest),
                closeout_base: Some("main".to_string()),
                closeout_draft: Some(false),
                ..default_input(16)
            },
            temp.path().join("data"),
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect_err("unknown working_dir forge remote must reject with forgeUnknown")
    };

    assert_eq!(err.reason.as_deref(), Some("forgeUnknown"));
}

fn seed_prompting_closeout_flow(conn: &Connection) {
    conn.execute(
        "INSERT INTO issue_completion_flows (
            issue_id, session_id, phase, ignore_dirty, updated_at
         ) VALUES (16, 30, 'prompting_closeout_action', 0, 1)",
        [],
    )
    .unwrap();
}

fn assert_remote_close_writeback_enqueued(conn: &Connection, issue_id: i64) {
    let ops: Vec<String> = conn
        .prepare("SELECT op FROM issue_sync_outbox WHERE issue_id = ?1 ORDER BY op")
        .unwrap()
        .query_map([issue_id], |row| row.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(ops, vec!["post_comment".to_string()]);
    let remote_state: String = conn
        .query_row(
            "SELECT remote_state FROM issue_external_refs WHERE issue_id = ?1",
            [issue_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(remote_state, "closed");
}

fn seed_remote_writeback_fixtures(conn: &Connection) {
    conn.execute(
        "UPDATE projects SET issue_writeback_close_on_complete = 1, issue_writeback_comment = 1 WHERE id = 1",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_assignees_json, remote_labels_json,
            remote_updated_at, synced_at, sync_status
         ) VALUES (
            16, 1, 'github', 'github.com', 'acme/redwhisk', 'ISSUE_16', 16,
            'https://github.com/acme/redwhisk/issues/16', 'open', '[]', '[]', 10, 10, 'synced'
         )",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, linked_session_id, linked_turn_id, created_at)
         VALUES (16, 'Delivery summary', 30, 'turn-1', 10)",
        [],
    )
    .unwrap();
}
