use std::time::Duration;

use serde_json::json;

use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, setup_env_with_nodes, wait_until,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::issue::IssueStatus;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn e2e_four_primitives_complete_via_gate_socket_and_advance_issue_to_review() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid));
        n0.instruction = "Discuss plan".to_string();
        let mut n1 = make_node("n1", "Implement", WorkflowNodeType::Agent, Some(mid));
        n1.reject_to_node_id = Some("n0".to_string());
        n1.report_mode = WorkflowReportMode::Comment;
        let mut n2 = make_node("n2", "Verify", WorkflowNodeType::Script, None);
        n2.reject_to_node_id = Some("n1".to_string());
        let mut n3 = make_node("n3", "Approve", WorkflowNodeType::Approval, None);
        n3.approval_checklist = "Confirm ready".to_string();
        vec![n0, n1, n2, n3]
    });
    let svc = env.svc();
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    assert_eq!(detail.run.status, WorkflowRunStatus::Running);
    assert_eq!(detail.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(detail.run.active_node_id.as_deref(), Some("n0"));

    let after_interactive = svc
        .complete_interactive_node(detail.run.id, "n0", Some("Plan confirmed".to_string()))
        .expect("complete interactive node");
    assert_eq!(
        after_interactive.nodes[0].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(
        after_interactive.nodes[1].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(env.captured.lock().unwrap().len(), 2);

    let _server = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);
    let outcome = call_gate_mcp_submit(
        &sock_path,
        detail.run.id,
        "n1",
        1,
        json!({
            "decision": "pass",
            "summary": "Implemented and tested",
            "artifacts": ["src/lib.rs"],
            "findings": [],
        }),
    );
    assert!(outcome.accepted);

    let cur = wait_until(Duration::from_secs(5), || {
        let cur = svc.get_workflow_run(detail.run.id).expect("poll run");
        (cur.run.status == WorkflowRunStatus::WaitingApproval).then_some(cur)
    });
    assert_eq!(cur.nodes[2].status, WorkflowRunNodeStatus::Succeeded);
    assert!(cur.nodes[2].summary.as_deref().unwrap_or("").contains("ok"));

    let comment_count: i64 = env
        .conn
        .query_row(
            "SELECT COUNT(*) FROM issue_comments WHERE issue_id = 10 AND kind != 'progress' AND body LIKE '%Implemented and tested%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(comment_count, 1);

    let after_approve = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: detail.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n3".to_string()),
            target_node_id: None,
            reason: Some("LGTM".to_string()),
        })
        .expect("approve final gate");
    assert_eq!(after_approve.run.status, WorkflowRunStatus::Completed);
    assert_eq!(
        after_approve.nodes[2].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(
        after_approve.nodes[3].status,
        WorkflowRunNodeStatus::Succeeded
    );

    let issue = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert_eq!(issue.status, IssueStatus::Review);
}

#[test]
fn submit_gate_result_branches_rework_worktree_reuse_and_idempotency() {
    let env = setup_env_with_nodes(|mid| {
        let n0 = make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid));
        let mut n1 = make_node("n1", "Implement", WorkflowNodeType::Agent, Some(mid));
        n1.reject_to_node_id = Some("n0".to_string());
        n1.max_reworks = 1;
        n1.require_confirm_after = true;
        vec![n0, n1]
    });
    let svc = env.svc();
    let _server = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);

    let run = env.start_default_run(WorkflowWorkspaceMode::Worktree);
    let first_ws = run.run.workspace_path.clone().expect("worktree created");
    let first_n0_sid = run.nodes[0].session_id.expect("n0 session id");
    let session_repo = AgentSessionRepository::new(&env.conn);
    let s0 = session_repo.find_by_id(first_n0_sid).unwrap().unwrap();
    assert_eq!(
        s0.workflow_run_node_id.as_deref(),
        Some(format!("run:{}:node:n0:attempt:1", run.run.id).as_str())
    );

    let after_n0 = svc
        .complete_interactive_node(run.run.id, "n0", None)
        .unwrap();
    let first_n1_sid = after_n0.nodes[1].session_id.expect("n1 session id");

    let rework_res = call_gate_mcp_submit(
        &sock_path,
        run.run.id,
        "n1",
        1,
        json!({
            "decision": "rework",
            "summary": "Missing edge test",
            "blocking": [{
                "category": "test_quality",
                "location": "src/lib.rs:1",
                "blocking": true,
                "message": "Missing edge test"
            }]
        }),
    );
    assert!(rework_res.accepted);
    let dup = call_gate_mcp_submit(
        &sock_path,
        run.run.id,
        "n1",
        1,
        json!({ "decision": "pass", "summary": "Duplicate submit" }),
    );
    assert!(!dup.accepted);
    assert_eq!(dup.error_code.as_deref(), Some("alreadySubmitted"));

    let reopened = svc.get_workflow_run(run.run.id).unwrap();
    assert_eq!(reopened.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(reopened.nodes[0].attempt, 2);
    let second_n0_sid = reopened.nodes[0].session_id.expect("n0 attempt 2 session");
    assert_ne!(second_n0_sid, first_n0_sid);
    let s0_attempt2 = session_repo.find_by_id(second_n0_sid).unwrap().unwrap();
    assert_eq!(
        s0_attempt2.workflow_run_node_id.as_deref(),
        Some(format!("run:{}:node:n0:attempt:2", run.run.id).as_str())
    );
    assert_eq!(
        s0_attempt2.workspace_path.as_deref(),
        Some(first_ws.as_str())
    );
    assert_eq!(
        session_repo
            .find_by_id(first_n1_sid)
            .unwrap()
            .unwrap()
            .status,
        AgentSessionStatus::Closed
    );

    svc.complete_interactive_node(run.run.id, "n0", None)
        .unwrap();
    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run.run.id,
            "n1",
            2,
            json!({ "decision": "pass", "summary": "Fixed edge case" }),
        )
        .accepted
    );
    let parked = svc.get_workflow_run(run.run.id).unwrap();
    assert_eq!(parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        parked.nodes[1].waiting_reason.as_deref(),
        Some("require_confirm_after")
    );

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

    env.insert_issue(11, "Human and fail gates");
    let run2 = svc
        .start_workflow_run(env.start_input(11, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    svc.complete_interactive_node(run2.run.id, "n0", None)
        .unwrap();
    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run2.run.id,
            "n1",
            1,
            json!({ "decision": "human", "summary": "Need confirmation", "actionRequired": "Check schema" }),
        )
        .accepted
    );
    let human_parked = svc.get_workflow_run(run2.run.id).unwrap();
    assert_eq!(human_parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        human_parked.nodes[1].waiting_reason.as_deref(),
        Some("agent_human")
    );
    svc.cancel_workflow_run(run2.run.id, Some("reset".to_string()))
        .unwrap();

    env.conn
        .execute("UPDATE issues SET status = 'backlog' WHERE id = 11", [])
        .unwrap();
    let run3 = svc
        .start_workflow_run(env.start_input(11, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    svc.complete_interactive_node(run3.run.id, "n0", None)
        .unwrap();
    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run3.run.id,
            "n1",
            1,
            json!({ "decision": "fail", "summary": "Compile failed" }),
        )
        .accepted
    );
    let failed_parked = svc.get_workflow_run(run3.run.id).unwrap();
    assert_eq!(failed_parked.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        failed_parked.nodes[1].waiting_reason.as_deref(),
        Some("agent_fail")
    );
}
