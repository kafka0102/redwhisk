//! AC-14：`complete_issue_flow` 阻塞投影主 `workflow_run_id` 优先级与边界隔离测试。

use std::fs;
use std::path::PathBuf;

use rusqlite::{params, Connection};

use super::no_commit_test_support::{create_git_repo, default_input, git, git_out, setup_database};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::service::IssueService;
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, WorkflowRunStatus, WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

fn setup_merge_conflict_env() -> (tempfile::TempDir, PathBuf, PathBuf, Connection) {
    let temp = tempfile::tempdir().expect("temp dir");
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
    fs::write(repo_dir.join("base.txt"), "main-side\n").expect("write main");
    git(&repo_dir, &["add", "base.txt"]);
    git(&repo_dir, &["commit", "-m", "main change"]);

    fs::write(wt_dir.join("base.txt"), "worktree-side\n").expect("write wt");
    git(&wt_dir, &["add", "base.txt"]);
    git(&wt_dir, &["commit", "-m", "wt change"]);

    let conn = setup_database(&repo_dir, &wt_dir, "main", "main", false);
    conn.execute(
        "UPDATE agent_sessions SET status = 'stopped', closed_at = 2 WHERE id = 30",
        [],
    )
    .expect("close session");
    (temp, repo_dir, wt_dir, conn)
}

fn setup_clean_completed_env() -> (tempfile::TempDir, PathBuf, PathBuf, Connection) {
    let temp = tempfile::tempdir().expect("temp dir");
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
    fs::write(wt_dir.join("feature.txt"), "done\n").expect("write feature");
    git(&wt_dir, &["add", "feature.txt"]);
    git(&wt_dir, &["commit", "-m", "feature commit"]);

    let conn = setup_database(&repo_dir, &wt_dir, "main", "main", false);
    conn.execute(
        "UPDATE agent_sessions SET status = 'stopped', closed_at = 2 WHERE id = 30",
        [],
    )
    .expect("close session");
    (temp, repo_dir, wt_dir, conn)
}

fn insert_run(conn: &Connection, status: WorkflowRunStatus, updated_at: i64) -> i64 {
    let execution = WorkflowRepository::new(conn)
        .get_execution_snapshot(None)
        .expect("query snapshot")
        .expect("seed snapshot");
    let (workflow_id, team_id) = (execution.workflow.id, execution.team.id);
    let snapshot = WorkflowSnapshotPayload {
        execution,
        overrides: Vec::new(),
        skipped_node_ids: Vec::new(),
        workspace_mode: WorkflowWorkspaceMode::Worktree,
        target_branch: Some("main".to_string()),
        worktree_setup_command: None,
        source_context_summary: None,
        base_commit_sha: None,
    };
    let created = WorkflowRunRepository::new(conn)
        .create_run(
            CreateWorkflowRunRecord {
                project_id: 1,
                issue_id: 16,
                workflow_definition_id: Some(workflow_id),
                team_id: Some(team_id),
                workflow_name_snapshot: "Standard".to_string(),
                team_name_snapshot: "Core Team".to_string(),
                snapshot,
                status,
                revision: 1,
                active_node_id: None,
                anchor_session_id: None,
                source_session_id: None,
                workspace_mode: WorkflowWorkspaceMode::Worktree,
                workspace_path: None,
                target_branch: Some("main".to_string()),
                parent_run_id: None,
                parent_node_id: None,
                nesting_depth: 0,
                started_at: 100,
                finished_at: None,
                updated_at,
            },
            &[],
            &[],
        )
        .expect("create workflow run");
    created.run.id
}

fn call_complete(
    conn: &Connection,
    temp: &tempfile::TempDir,
) -> crate::types::issue_completion::CompleteIssueFlowResult {
    let svc = IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn));
    svc.complete_issue_flow(
        CompleteIssueFlowInput {
            ..default_input(16)
        },
        temp.path().join("data"),
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
    )
    .expect("complete issue flow")
}

#[test]
fn blocked_merge_conflict_projects_completed_primary_workflow_run_id() {
    let (temp, _repo, _wt, conn) = setup_merge_conflict_env();
    let completed_run_id = insert_run(&conn, WorkflowRunStatus::Completed, 200);

    let result = call_complete(&conn, &temp);
    assert_eq!(result.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(result.merge_block_reason.as_deref(), Some("merge_conflict"));
    assert_eq!(result.workflow_run_id, Some(completed_run_id));
}

#[test]
fn blocked_merge_conflict_ranks_active_runs_above_completed_and_skips_cancelled() {
    for active_status in [
        WorkflowRunStatus::Running,
        WorkflowRunStatus::WaitingApproval,
        WorkflowRunStatus::Failed,
    ] {
        let (temp, _repo, _wt, conn) = setup_merge_conflict_env();
        let _cancelled_newest = insert_run(&conn, WorkflowRunStatus::Cancelled, 999);
        let _completed_newer = insert_run(&conn, WorkflowRunStatus::Completed, 800);
        let active_older = insert_run(&conn, active_status, 100);

        let result = call_complete(&conn, &temp);
        assert_eq!(result.action, CompleteIssueFlowAction::Blocked);
        assert_eq!(
            result.workflow_run_id,
            Some(active_older),
            "active status {active_status:?} must outrank completed and cancelled"
        );
    }

    // 同级按 updated_at DESC, id DESC。
    let (temp, _repo, _wt, conn) = setup_merge_conflict_env();
    let _older = insert_run(&conn, WorkflowRunStatus::Running, 100);
    let _tie_low_id = insert_run(&conn, WorkflowRunStatus::Running, 500);
    let tie_high_id = insert_run(&conn, WorkflowRunStatus::Running, 500);

    let result = call_complete(&conn, &temp);
    assert_eq!(result.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(result.workflow_run_id, Some(tie_high_id));
}

#[test]
fn blocked_merge_conflict_returns_none_when_only_cancelled_or_no_run_exists() {
    let (temp_none, _repo, _wt, conn_none) = setup_merge_conflict_env();
    let res_none = call_complete(&conn_none, &temp_none);
    assert_eq!(res_none.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(res_none.workflow_run_id, None);

    let (temp_cancelled, _repo, _wt, conn_cancelled) = setup_merge_conflict_env();
    let _cancelled_id = insert_run(&conn_cancelled, WorkflowRunStatus::Cancelled, 500);
    let res_cancelled = call_complete(&conn_cancelled, &temp_cancelled);
    assert_eq!(res_cancelled.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(res_cancelled.workflow_run_id, None);
}

#[test]
fn completed_flow_returns_none_workflow_run_id_even_with_active_run() {
    let (temp, _repo, _wt, conn) = setup_clean_completed_env();
    let _active_id = insert_run(&conn, WorkflowRunStatus::Running, 500);
    // 确保 issue 状态为 review 并且走完成路径。
    conn.execute(
        "UPDATE issues SET status = 'review' WHERE id = 16",
        params![],
    )
    .expect("keep review status");

    let result = call_complete(&conn, &temp);
    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    assert_eq!(result.workflow_run_id, None);
}

#[test]
fn complete_issue_flow_result_serde_omits_none_and_serializes_some_workflow_run_id() {
    let (temp, _repo, _wt, conn) = setup_clean_completed_env();
    let base_result = call_complete(&conn, &temp);

    let mut without_run = base_result.clone();
    without_run.workflow_run_id = None;
    let json_without = serde_json::to_value(&without_run).expect("serialize none");
    assert!(
        json_without.get("workflowRunId").is_none(),
        "workflowRunId must be omitted when None: {json_without}"
    );

    let mut with_run = base_result;
    with_run.workflow_run_id = Some(42);
    let json_with = serde_json::to_value(&with_run).expect("serialize some");
    assert_eq!(
        json_with.get("workflowRunId").and_then(|v| v.as_i64()),
        Some(42),
        "workflowRunId must serialize as 42 when Some(42): {json_with}"
    );
}

#[test]
fn blocked_git_operation_early_return_projects_primary_workflow_run_id() {
    let (temp, _repo, wt_dir, conn) = setup_clean_completed_env();
    let active_run_id = insert_run(&conn, WorkflowRunStatus::Running, 500);
    let git_dir_raw = git_out(&wt_dir, &["rev-parse", "--git-dir"]);
    let git_dir = PathBuf::from(&git_dir_raw);
    let git_dir = if git_dir.is_absolute() {
        git_dir
    } else {
        wt_dir.join(git_dir)
    };
    let head = git_out(&wt_dir, &["rev-parse", "HEAD"]);
    fs::write(git_dir.join("MERGE_HEAD"), format!("{head}\n")).expect("write MERGE_HEAD");

    let result = call_complete(&conn, &temp);
    assert_eq!(result.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(result.merge_block_reason.as_deref(), Some("git_operation"));
    assert_eq!(result.workflow_run_id, Some(active_run_id));
}
