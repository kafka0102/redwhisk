use rusqlite::params;
use serde_json::json;

use super::directive_and_circuit_breaker_tests::setup_two_member_env;
use super::directive_review_rerun_tests::{assert_counters, call_rerun_json, dispatch_json};
use super::engine::runtime_test_fixtures::{make_node, TestRuntimeEnv};
use super::gate_mcp::protocol::{GateMcpMode, GateSubmissionOutcome};
use super::gate_mcp::socket::{
    DirectiveRerunWorkflowNodeArgs, GateSocketAction, GateSocketRequest,
};
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::issue::IssueStatus;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn call_rerun_direct(
    env: &TestRuntimeEnv,
    run_id: i64,
    member_id: Option<i64>,
    target_node_id: &str,
    reason: Option<String>,
) -> GateSubmissionOutcome {
    env.svc().handle_gate_socket_request(GateSocketRequest {
        token: "test-gate-token".to_string(),
        mode: GateMcpMode::Directive,
        run_id,
        node_id: "directive".to_string(),
        attempt: 1,
        member_id,
        action: GateSocketAction::RerunWorkflowNode(DirectiveRerunWorkflowNodeArgs {
            target_node_id: target_node_id.to_string(),
            reason,
        }),
    })
}

fn latest_gate_decided(
    env: &TestRuntimeEnv,
    run_id: i64,
) -> (Option<String>, Option<String>, Option<String>) {
    let events = WorkflowRunRepository::new(&env.conn)
        .list_events(run_id, None, None)
        .unwrap();
    let event = events
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::GateDecided)
        .expect("GateDecided event must be recorded");
    (
        event.node_id.clone(),
        event.payload["action"].as_str().map(str::to_string),
        event.payload["targetNodeId"].as_str().map(str::to_string),
    )
}

#[test]
fn rerun_rejects_missing_caller_when_enable_leader_and_leader_id_is_null() {
    let (env, _, _, _) = setup_two_member_env(true, 6, |m| {
        vec![make_node("n1", "Build", WorkflowNodeType::Agent, Some(m))]
    });
    env.conn
        .execute(
            "UPDATE agent_teams SET enable_leader = 1, leader_member_id = NULL WHERE id = ?1",
            params![env.team_id],
        )
        .unwrap();
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert!(detail.run.snapshot.execution.team.enable_leader);
    assert_eq!(detail.run.snapshot.execution.team.leader_member_id, None);

    let outcome = call_rerun_direct(&env, run.id, None, "n1", Some("no caller".to_string()));
    assert!(!outcome.accepted);
    assert_eq!(
        outcome.error_code.as_deref(),
        Some("workflowRerunRequiresLeader")
    );
}

#[test]
fn rerun_waiting_approval_falls_back_when_active_node_is_none_or_non_parked() {
    let (env, leader_id, _, _) = setup_two_member_env(true, 6, |m| {
        vec![
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "Verify", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1 WHERE run_id = {0} AND node_id = 'n1';
             UPDATE workflow_run_nodes SET status = 'waiting_approval', attempt = 1 WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_runs SET status = 'waiting_approval', active_node_id = NULL WHERE id = {0};",
            run.id
        ))
        .unwrap();

    // active_node_id = None -> .or_else locates waiting_approval n2 and routes to Rerun
    let res_none = call_rerun_json(&env, run.id, Some(leader_id), "n2", Some("retry none"));
    assert_eq!(res_none["accepted"], true, "{res_none}");
    assert_eq!(res_none["data"]["reopenedFromReview"], false);
    assert_eq!(res_none["data"]["activeNodeId"], "n2");
    assert_eq!(res_none["data"]["targetNodeId"], "n2");
    let detail_none = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(
        detail_none.nodes[0].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(detail_none.nodes[0].attempt, 1);
    assert_eq!(detail_none.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(detail_none.nodes[1].attempt, 2);
    assert_eq!(
        latest_gate_decided(&env, run.id),
        (Some("n2".into()), Some("rerun".into()), Some("n2".into()))
    );

    // active_node_id = Some("n1") (succeeded, non-parked) -> status guard rejects n1, .or_else locates n2
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1 WHERE run_id = {0} AND node_id = 'n1';
             UPDATE workflow_run_nodes SET status = 'waiting_approval', attempt = 1 WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_runs SET status = 'waiting_approval', active_node_id = 'n1' WHERE id = {0};",
            run.id
        ))
        .unwrap();
    let res_stale = call_rerun_json(&env, run.id, Some(leader_id), "n2", Some("retry stale"));
    assert_eq!(res_stale["accepted"], true, "{res_stale}");
    assert_eq!(res_stale["data"]["reopenedFromReview"], false);
    assert_eq!(res_stale["data"]["activeNodeId"], "n2");
    assert_eq!(res_stale["data"]["targetNodeId"], "n2");
    let detail_stale = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(
        detail_stale.nodes[0].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(detail_stale.nodes[0].attempt, 1);
    assert_eq!(detail_stale.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(detail_stale.nodes[1].attempt, 2);
    assert_eq!(
        latest_gate_decided(&env, run.id),
        (Some("n2".into()), Some("rerun".into()), Some("n2".into()))
    );
}

#[test]
fn non_completed_run_directive_skips_terminal_check_for_non_review_non_running_issue() {
    let (env, leader_id, _, _) = setup_two_member_env(true, 6, |m| {
        vec![make_node(
            "n1",
            "Approve",
            WorkflowNodeType::Approval,
            Some(m),
        )]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    assert_eq!(run.status, WorkflowRunStatus::WaitingApproval);

    // planning is outside Review | Running; preserve_issue_status == false skips workflowRunAlreadyTerminal
    env.conn
        .execute("UPDATE issues SET status = 'planning' WHERE id = 10", [])
        .unwrap();
    let ok = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": leader_id,
            "prompt": "Directive while waiting approval and planning",
        }),
    )
    .expect("non-completed run with planning issue must pass terminal check");
    assert_eq!(ok.directive_rounds_used, 1);
    let issue = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert_eq!(issue.status, IssueStatus::Running);

    // blocked is also outside Review | Running; must not fail with workflowRunAlreadyTerminal
    // (rejected downstream by multi_session_launch::validate_issue_session_launch_policy)
    env.conn
        .execute("UPDATE issues SET status = 'blocked' WHERE id = 10", [])
        .unwrap();
    let err = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": leader_id,
            "prompt": "Directive while waiting approval and blocked",
        }),
    )
    .expect_err("multi_session_launch rejects blocked issues with onlyBacklogCanStart");
    assert_ne!(err.reason.as_deref(), Some("workflowRunAlreadyTerminal"));
    assert_eq!(err.reason.as_deref(), Some("onlyBacklogCanStart"));
}

#[test]
fn rerun_workflow_node_in_failed_state_routes_rerun_reject_to_and_invalid_targets() {
    let (env, leader_id, _, _) = setup_two_member_env(true, 6, |m| {
        vec![
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "Test", WorkflowNodeType::Agent, Some(m)),
            make_node("n3", "Ship", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1 WHERE run_id = {0} AND node_id = 'n1';
             UPDATE workflow_run_nodes SET status = 'failed', attempt = 1 WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_run_nodes SET status = 'skipped' WHERE run_id = {0} AND node_id = 'n3';
             UPDATE workflow_runs SET status = 'failed', active_node_id = 'n2', directive_rounds_used = 2, last_directive_pair = '1:2', consecutive_pair_rounds = 2 WHERE id = {0};",
            run.id
        ))
        .unwrap();

    // Skipped node -> workflowRejectTargetInvalid
    let skipped = call_rerun_json(&env, run.id, Some(leader_id), "n3", None);
    assert_eq!(skipped["accepted"], false);
    assert_eq!(skipped["errorCode"], "workflowRejectTargetInvalid");

    // Downstream pending node -> workflowRejectTargetInvalid
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'pending' WHERE run_id = ?1 AND node_id = 'n3'",
            params![run.id],
        )
        .unwrap();
    let downstream = call_rerun_json(&env, run.id, Some(leader_id), "n3", None);
    assert_eq!(downstream["accepted"], false);
    assert_eq!(downstream["errorCode"], "workflowRejectTargetInvalid");

    // Same failed parked node -> Rerun, preserves counters, restarts n2
    let same = call_rerun_json(&env, run.id, Some(leader_id), "n2", Some("retry failed"));
    assert_eq!(same["accepted"], true, "{same}");
    assert_eq!(same["data"]["reopenedFromReview"], false);
    assert_eq!(same["data"]["status"], "running");
    assert_eq!(same["data"]["activeNodeId"], "n2");
    assert_eq!(same["data"]["targetNodeId"], "n2");
    assert_counters(&env, run.id, 2, Some("1:2"), 2);
    let detail_same = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail_same.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(detail_same.nodes[1].attempt, 2);
    assert_eq!(
        latest_gate_decided(&env, run.id),
        (Some("n2".into()), Some("rerun".into()), Some("n2".into()))
    );

    // Re-park n2 as failed and target strict upstream n1 -> RejectTo, preserves counters, marks n2 stale
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'failed', attempt = 2 WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_runs SET status = 'failed', active_node_id = 'n2' WHERE id = {0};",
            run.id
        ))
        .unwrap();
    let upstream = call_rerun_json(&env, run.id, Some(leader_id), "n1", Some("rework n1"));
    assert_eq!(upstream["accepted"], true, "{upstream}");
    assert_eq!(upstream["data"]["reopenedFromReview"], false);
    assert_eq!(upstream["data"]["status"], "running");
    assert_eq!(upstream["data"]["activeNodeId"], "n1");
    assert_eq!(upstream["data"]["targetNodeId"], "n1");
    assert_counters(&env, run.id, 2, Some("1:2"), 2);
    let detail_upstream = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(
        detail_upstream.nodes[1].status,
        WorkflowRunNodeStatus::Stale
    );
    assert_eq!(
        latest_gate_decided(&env, run.id),
        (
            Some("n2".into()),
            Some("reject_to".into()),
            Some("n1".into())
        )
    );
}

#[test]
fn rerun_workflow_node_engine_rejects_blank_target_node_id() {
    let (env, leader_id, _, _) = setup_two_member_env(true, 6, |m| {
        vec![make_node("n1", "Build", WorkflowNodeType::Agent, Some(m))]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let outcome = call_rerun_direct(&env, run.id, Some(leader_id), "   ", None);
    assert!(!outcome.accepted);
    assert_eq!(outcome.error_code.as_deref(), Some("workflowNodeIdInvalid"));
}
