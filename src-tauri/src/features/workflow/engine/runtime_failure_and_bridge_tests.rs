use std::sync::atomic::Ordering;

use rusqlite::params;

use super::runtime_events::RecordedWorkflowEvent;
use super::runtime_test_fixtures::{make_node, run_git, setup_env_with_nodes};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::advance_issue_status_with_runtime_cleanup;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn recover_runs_on_startup_preserves_waiting_and_interactive_and_fails_agent_and_script() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Code", WorkflowNodeType::Agent, Some(mid)),
            make_node("n2", "Script", WorkflowNodeType::Script, None),
            make_node("n3", "Gate", WorkflowNodeType::Approval, None),
        ]
    });
    for issue_id in [11, 12, 13] {
        env.insert_issue(issue_id, "Recovery issue");
    }
    let svc = env.svc();

    let r_interactive = svc
        .start_workflow_run(env.start_input(10, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    let r_agent = svc
        .start_workflow_run(env.start_input(11, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    let r_agent = svc
        .complete_interactive_node(r_agent.run.id, "n0", None)
        .unwrap();
    let agent_sid = r_agent.nodes[1].session_id.expect("agent session id");

    let r_script = svc
        .start_workflow_run(env.start_input(12, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET active_node_id = 'n2' WHERE id = ?1",
            params![r_script.run.id],
        )
        .unwrap();
    env.conn.execute("UPDATE workflow_run_nodes SET status = 'succeeded' WHERE run_id = ?1 AND node_id IN ('n0','n1')", params![r_script.run.id]).unwrap();
    env.conn.execute("UPDATE workflow_run_nodes SET status = 'running', attempt = 1 WHERE run_id = ?1 AND node_id = 'n2'", params![r_script.run.id]).unwrap();

    let r_waiting = svc
        .start_workflow_run(env.start_input(13, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    env.conn.execute("UPDATE workflow_runs SET status = 'waiting_approval', active_node_id = 'n3' WHERE id = ?1", params![r_waiting.run.id]).unwrap();
    env.conn.execute("UPDATE workflow_run_nodes SET status = 'succeeded' WHERE run_id = ?1 AND node_id IN ('n0','n1','n2')", params![r_waiting.run.id]).unwrap();
    env.conn.execute("UPDATE workflow_run_nodes SET status = 'waiting_approval', waiting_reason = 'approval_gate' WHERE run_id = ?1 AND node_id = 'n3'", params![r_waiting.run.id]).unwrap();

    let recovered = svc
        .recover_runs_on_startup()
        .expect("recover runs on startup");
    assert_eq!(recovered.len(), 4);

    let got_i = svc.get_workflow_run(r_interactive.run.id).unwrap();
    assert_eq!(got_i.run.status, WorkflowRunStatus::Running);
    assert_eq!(got_i.nodes[0].status, WorkflowRunNodeStatus::Running);

    let got_w = svc.get_workflow_run(r_waiting.run.id).unwrap();
    assert_eq!(got_w.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        got_w.nodes[3].status,
        WorkflowRunNodeStatus::WaitingApproval
    );

    let got_a = svc.get_workflow_run(r_agent.run.id).unwrap();
    assert_eq!(got_a.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        got_a.nodes[1].waiting_reason.as_deref(),
        Some("app_restarted")
    );
    assert_eq!(
        AgentSessionRepository::new(&env.conn)
            .find_by_id(agent_sid)
            .unwrap()
            .unwrap()
            .status,
        AgentSessionStatus::Closed
    );

    let got_s = svc.get_workflow_run(r_script.run.id).unwrap();
    assert_eq!(got_s.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        got_s.nodes[2].waiting_reason.as_deref(),
        Some("app_restarted")
    );
}

#[test]
fn decide_workflow_gate_reject_to_from_review_reopens_run_and_issue() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Approve", WorkflowNodeType::Approval, None),
        ]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    svc.complete_interactive_node(run.run.id, "n0", None)
        .unwrap();
    let completed = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n1".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    assert_eq!(completed.run.status, WorkflowRunStatus::Completed);
    assert_eq!(
        IssueRepository::new(&env.conn)
            .find_by_id(10)
            .unwrap()
            .unwrap()
            .status,
        IssueStatus::Review
    );

    let reopened = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("n0".to_string()),
            reason: Some("Review requested extra coverage".to_string()),
        })
        .expect("reject_to from review");
    assert_eq!(reopened.run.status, WorkflowRunStatus::Running);
    assert_eq!(reopened.run.revision, 2);
    assert_eq!(reopened.nodes[0].attempt, 2);
    assert_eq!(reopened.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(reopened.nodes[1].rework_count, 0);
    assert_eq!(
        IssueRepository::new(&env.conn)
            .find_by_id(10)
            .unwrap()
            .unwrap()
            .status,
        IssueStatus::Running
    );
}

#[test]
fn promote_session_to_workflow_bridges_bound_and_standalone_sessions() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();

    env.conn
        .execute(
            "UPDATE projects SET issue_source_mode = 'remote' WHERE id = 1",
            [],
        )
        .unwrap();

    // Case 1: Bound single-agent session -> reuses issue 10 without creating a new issue
    let wt1 = env._root.path().join("wt-bound");
    run_git(
        &env.repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "issue-10-bound",
            &wt1.to_string_lossy(),
            "main",
        ],
    );
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, target_branch, workspace_branch, workspace_path, worktree_owner, last_active_at, started_at, closed_at, del)
             VALUES (100, 1, 10, 1, 1, 'closed', 'none', ?1, 'claude', 'init', '/tmp/s100.log', 'worktree', 'main', 'issue-10-bound', ?1, 'redwhisk', 1, 1, 2, 0)",
            params![wt1.to_string_lossy().to_string()],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO managed_worktrees (project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at)
             VALUES (1, 10, ?1, 'issue-10-bound', 'main', 'redwhisk', 0, 'released', 1, 2)",
            params![wt1.to_string_lossy().to_string()],
        )
        .unwrap();

    let mut p1 = env.promote_input(100);
    p1.source_context_summary = Some("From single agent".to_string());
    let promoted_bound = svc
        .promote_session_to_workflow(p1)
        .expect("promote bound session");
    assert_eq!(promoted_bound.run.issue_id, 10);
    assert_eq!(promoted_bound.run.source_session_id, Some(100));
    assert_eq!(
        promoted_bound.run.workspace_path.as_deref(),
        Some(wt1.to_string_lossy().as_ref())
    );

    // Case 2: Standalone session -> creates local issue even in Remote mode and reuses worktree
    let wt2 = env._root.path().join("wt-standalone");
    run_git(
        &env.repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "session-2-wt",
            &wt2.to_string_lossy(),
            "main",
        ],
    );
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, target_branch, workspace_branch, workspace_path, worktree_owner, latest_output, session_kind, last_active_at, started_at, closed_at, del)
             VALUES (200, 1, NULL, 200, 1, 'closed', 'none', ?1, 'claude', 'explore', '/tmp/s200.log', 'worktree', 'main', 'session-2-wt', ?1, 'redwhisk', 'Discovered bug root cause', 'standalone', 1, 1, 2, 0)",
            params![wt2.to_string_lossy().to_string()],
        )
        .unwrap();

    let mut p2 = env.promote_input(200);
    p2.new_issue_title = Some("Fix promoted bug".to_string());
    p2.new_issue_description = Some("Details from chat".to_string());
    let promoted_new = svc
        .promote_session_to_workflow(p2)
        .expect("promote standalone to new local issue");
    assert_ne!(promoted_new.run.issue_id, 10);
    assert_eq!(promoted_new.run.source_session_id, Some(200));
    assert_eq!(
        promoted_new.run.snapshot.source_context_summary.as_deref(),
        Some("Discovered bug root cause")
    );
    assert_eq!(
        promoted_new.run.workspace_path.as_deref(),
        Some(wt2.to_string_lossy().as_ref())
    );
    let created_source: String = env
        .conn
        .query_row(
            "SELECT source FROM issues WHERE id = ?1",
            params![promoted_new.run.issue_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(created_source, "local");

    // Case 3: Standalone session linked to existing local issue
    env.insert_issue(20, "Existing target");
    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, session_kind, last_active_at, started_at, closed_at, del)
             VALUES (500, 1, NULL, 500, 1, 'closed', 'none', ?1, 'claude', 'chat', '/tmp/s500.log', 'current_branch', 'standalone', 1, 1, 2, 0)",
            params![env.repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    let mut p3 = env.promote_input(500);
    p3.target_issue_id = Some(20);
    p3.workspace_mode = Some(WorkflowWorkspaceMode::CurrentBranch);
    let promoted_existing = svc
        .promote_session_to_workflow(p3)
        .expect("promote standalone to existing issue");
    assert_eq!(promoted_existing.run.issue_id, 20);
    assert_eq!(promoted_existing.run.source_session_id, Some(500));
}

#[test]
fn issue_cancel_and_return_cancel_active_workflow_runs_and_scripts() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();
    let run1 = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let token1 = env.runtime.register_script_cancel(run1.run.id, "n_script");
    let _ = env.runtime.take_recorded_events();

    advance_issue_status_with_runtime_cleanup(
        None,
        &env.data_dir,
        &env.pty_sessions,
        &env.agent_registry,
        &Default::default(),
        &env.runtime,
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        },
    )
    .expect("return issue to backlog");

    assert!(token1.load(Ordering::Acquire));
    assert_eq!(
        svc.get_workflow_run(run1.run.id).unwrap().run.status,
        WorkflowRunStatus::Cancelled
    );
    let recorded = env.runtime.take_recorded_events();
    assert!(recorded.iter().any(|e| matches!(
        e,
        RecordedWorkflowEvent::RunUpdated(u) if u.run_id == run1.run.id && u.status == WorkflowRunStatus::Cancelled
    )));
    let evts = WorkflowRunRepository::new(&env.conn)
        .list_events(run1.run.id, None, None)
        .unwrap();
    assert!(evts.iter().any(|e| e.payload["status"] == "cancelled"));

    let run2 = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let token2 = env.runtime.register_script_cancel(run2.run.id, "n_script");
    advance_issue_status_with_runtime_cleanup(
        None,
        &env.data_dir,
        &env.pty_sessions,
        &env.agent_registry,
        &Default::default(),
        &env.runtime,
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        },
    )
    .expect("cancel issue");
    assert!(token2.load(Ordering::Acquire));
    assert_eq!(
        svc.get_workflow_run(run2.run.id).unwrap().run.status,
        WorkflowRunStatus::Cancelled
    );
}
