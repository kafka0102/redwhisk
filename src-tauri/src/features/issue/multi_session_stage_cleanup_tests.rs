use std::path::Path;
use std::process::Command;

use rusqlite::{params, Connection};

use super::seven_stage_transition_tests::{create_backlog_issue, issue_service, setup_project_db};
use crate::db::agent_session_multi_repository::{
    AgentSessionMultiRepository, IssueSessionWithMetaInsert,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::types::agent_session::{
    AgentSessionKind, AgentSessionStatus, ManagedWorktreeStatus, WorkspaceMode, WorktreeOwner,
};
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};

pub(super) fn create_git_worktree(repo_dir: &Path, wt_dir: &Path, branch: &str) {
    let status = Command::new("git")
        .args([
            "worktree",
            "add",
            "-b",
            branch,
            wt_dir.to_string_lossy().as_ref(),
        ])
        .current_dir(repo_dir)
        .status()
        .expect("git worktree add");
    assert!(status.success(), "git worktree add failed");
}

#[allow(clippy::too_many_arguments)]
pub(super) fn seed_worktree_session_with_lease(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    profile_id: i64,
    wt_dir: &Path,
    branch: &str,
    log_path: &Path,
    kind: AgentSessionKind,
    started_at: i64,
) -> i64 {
    std::fs::write(log_path, "{\"type\":\"note\"}\n").expect("write log");
    let wt_str = wt_dir.to_string_lossy().to_string();
    let repo_dir = wt_dir.parent().unwrap().join("repo");
    let base_branch =
        crate::git::worktree::current_branch(&repo_dir).unwrap_or_else(|_| "main".into());
    let tx = conn.unchecked_transaction().expect("tx");
    let session = AgentSessionMultiRepository::insert_issue_session_with_meta_in_transaction(
        &tx,
        IssueSessionWithMetaInsert {
            project_id,
            issue_id,
            agent_profile_id: profile_id,
            workflow_skill_name: None,
            working_dir: &wt_str,
            command_snapshot: "codex",
            prompt_snapshot: "p",
            workspace_mode: &WorkspaceMode::Worktree,
            target_branch: Some(&base_branch),
            workspace_branch: Some(branch),
            workspace_path: Some(&wt_str),
            origin_branch: Some(&base_branch),
            worktree_owner: WorktreeOwner::Redwhisk,
            worktree_root_path: None,
            worktree_setup_command: None,
            log_path: log_path.to_string_lossy().as_ref(),
            display_mode: "json",
            started_at,
            session_kind: kind,
            parent_session_id: None,
            workflow_run_node_id: None,
        },
    )
    .expect("insert session");
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id,
            issue_id: Some(issue_id),
            workspace_path: &wt_str,
            workspace_branch: Some(branch),
            target_branch: Some(&base_branch),
            worktree_owner: WorktreeOwner::Redwhisk,
            session_id: session.id,
            now_ms: started_at,
        },
    )
    .expect("register lease");
    tx.commit().expect("commit");
    session.id
}

#[test]
fn blocked_transition_pauses_all_running_sessions_and_preserves_logs_and_leases() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let wt_dir = temp.path().join("wt-blocked");
    create_git_worktree(&temp.path().join("repo"), &wt_dir, "issue-1-wt");
    let svc = issue_service(&conn);
    let issue = create_backlog_issue(&svc, project_id, "Block multi");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: issue.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("to running");

    let log1 = temp.path().join("data").join("b1.jsonl");
    let log2 = temp.path().join("data").join("b2.jsonl");
    let s1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-1-wt",
        &log1,
        AgentSessionKind::SingleExecution,
        100,
    );
    let s2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-1-wt",
        &log2,
        AgentSessionKind::Subagent,
        200,
    );

    let blocked = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: issue.id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect("running -> blocked");
    assert_eq!(blocked.status, IssueStatus::Blocked);
    for sid in [s1, s2] {
        let rec = AgentSessionRepository::new(&conn)
            .find_by_id(sid)
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, AgentSessionStatus::Stopped);
        let exited: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM session_events WHERE session_id = ?1 AND event_type = 'session_exited'",
                params![sid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(exited, 1);
    }
    assert!(log1.is_file() && log2.is_file());
    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(&wt_dir.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(wt.ref_count, 2);
    assert_eq!(wt.status, ManagedWorktreeStatus::Active);
}

#[test]
fn cancelled_transition_closes_all_sessions_and_releases_leases_without_deleting_worktree() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let wt_dir = temp.path().join("wt-cancel");
    create_git_worktree(&temp.path().join("repo"), &wt_dir, "issue-2-wt");
    let svc = issue_service(&conn);
    let issue = create_backlog_issue(&svc, project_id, "Cancel multi");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: issue.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("to running");

    let log1 = temp.path().join("data").join("c1.jsonl");
    let log2 = temp.path().join("data").join("c2.jsonl");
    let s1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-2-wt",
        &log1,
        AgentSessionKind::SingleExecution,
        100,
    );
    let s2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-2-wt",
        &log2,
        AgentSessionKind::Subagent,
        200,
    );
    let tx = conn.unchecked_transaction().expect("tx");
    AgentSessionRepository::mark_terminated_in_transaction(
        &tx,
        s2,
        AgentSessionStatus::Stopped,
        300,
    )
    .expect("stop s2");
    tx.commit().expect("commit");

    let cancelled = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: issue.id,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .expect("to cancelled");
    assert_eq!(cancelled.status, IssueStatus::Cancelled);
    for sid in [s1, s2] {
        let rec = AgentSessionRepository::new(&conn)
            .find_by_id(sid)
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, AgentSessionStatus::Closed);
        let closed_cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM session_events WHERE session_id = ?1 AND event_type = 'session_closed'",
                params![sid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(closed_cnt, 1);
    }
    assert!(wt_dir.exists(), "cancelled must not auto-delete worktree");
    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(&wt_dir.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(wt.ref_count, 0);
    assert_eq!(wt.status, ManagedWorktreeStatus::Released);
}

#[test]
fn return_to_backlog_and_migrate_disabled_stages_soft_delete_all_sessions_and_release_leases() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let repo_dir = temp.path().join("repo");
    let wt_a = temp.path().join("wt-return");
    let wt_b = temp.path().join("wt-migrate");
    create_git_worktree(&repo_dir, &wt_a, "issue-3-wt");
    create_git_worktree(&repo_dir, &wt_b, "issue-4-wt");
    let svc = issue_service(&conn);

    let i_ret = create_backlog_issue(&svc, project_id, "Return multi");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i_ret.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("running");
    let log_r1 = temp.path().join("data").join("r1.jsonl");
    let log_r2 = temp.path().join("data").join("r2.jsonl");
    let r1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        i_ret.id,
        profile_id,
        &wt_a,
        "issue-3-wt",
        &log_r1,
        AgentSessionKind::SingleExecution,
        100,
    );
    let r2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        i_ret.id,
        profile_id,
        &wt_a,
        "issue-3-wt",
        &log_r2,
        AgentSessionKind::Subagent,
        200,
    );
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i_ret.id,
        target_status: IssueStatus::Backlog,
        skip_remote_close: false,
    })
    .expect("return to backlog");
    assert!(!log_r1.exists() && !log_r2.exists());
    assert_eq!(
        WorktreeRefcountRepository::new(&conn)
            .count_active_refs_by_workspace_path(&wt_a.to_string_lossy())
            .unwrap(),
        0
    );
    for sid in [r1, r2] {
        assert!(AgentSessionRepository::new(&conn)
            .find_by_id(sid)
            .unwrap()
            .is_none());
    }

    let i_mig = create_backlog_issue(&svc, project_id, "Migrate multi");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: i_mig.id,
        target_status: IssueStatus::Blocked,
        skip_remote_close: false,
    })
    .expect("blocked");
    let m1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        i_mig.id,
        profile_id,
        &wt_b,
        "issue-4-wt",
        &temp.path().join("data").join("m1.jsonl"),
        AgentSessionKind::SingleExecution,
        100,
    );
    let m2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        i_mig.id,
        profile_id,
        &wt_b,
        "issue-4-wt",
        &temp.path().join("data").join("m2.jsonl"),
        AgentSessionKind::WorkflowNode,
        200,
    );
    let tx = conn.unchecked_transaction().expect("tx");
    let outcome = IssueStageRepository::migrate_disabled_stages_to_backlog_in_transaction(
        &tx,
        &[IssueStatus::Blocked],
    )
    .expect("migrate");
    tx.commit().expect("commit");
    assert_eq!(outcome.cleaned_sessions.len(), 2);
    let ids: Vec<i64> = outcome
        .cleaned_sessions
        .iter()
        .map(|s| s.session_id)
        .collect();
    assert!(ids.contains(&m1) && ids.contains(&m2));
    assert_eq!(
        WorktreeRefcountRepository::new(&conn)
            .count_active_refs_by_workspace_path(&wt_b.to_string_lossy())
            .unwrap(),
        0
    );
}
