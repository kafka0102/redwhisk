use rusqlite::params;
use serde_json::{json, Value};

use super::directive_and_circuit_breaker_tests::setup_two_member_env;
use super::engine::runtime_test_fixtures::{make_node, TestRuntimeEnv};
use super::gate_mcp::protocol::{handle_json_rpc_line_with_mode, GateMcpMode};
use super::gate_mcp::socket::GateSocketRequest;
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::issue::IssueStatus;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::{
    DispatchWorkflowDirectiveInput, DispatchWorkflowDirectiveResponse,
};
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode,
};

pub(super) fn dispatch_json(
    env: &TestRuntimeEnv,
    payload: Value,
) -> Result<DispatchWorkflowDirectiveResponse, crate::types::errors::CommandError> {
    let input: DispatchWorkflowDirectiveInput = serde_json::from_value(payload).expect("input");
    env.svc().dispatch_workflow_directive(input)
}

fn mark_completed_with_issue_status(env: &TestRuntimeEnv, run_id: i64, issue_status: &str) {
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', finished_at = 100 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', active_node_id = NULL, finished_at = 100 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE issues SET status = ?1 WHERE id = 10",
            params![issue_status],
        )
        .unwrap();
}

pub(super) fn call_rerun_json(
    env: &TestRuntimeEnv,
    run_id: i64,
    member_id: Option<i64>,
    target_node_id: &str,
    reason: Option<&str>,
) -> Value {
    let raw = json!({
        "token": "test-gate-token",
        "mode": "directive",
        "runId": run_id,
        "nodeId": "directive",
        "attempt": 1,
        "memberId": member_id,
        "action": {
            "tool": "rerun_workflow_node",
            "args": {
                "targetNodeId": target_node_id,
                "reason": reason,
            }
        }
    });
    let req: GateSocketRequest =
        serde_json::from_value(raw).expect("GateSocketRequest must accept rerun_workflow_node");
    serde_json::to_value(env.svc().handle_gate_socket_request(req)).unwrap()
}

#[test]
fn completed_run_directive_allows_review_and_running_preserves_status_and_overrides_model_effort() {
    let (env, leader_id, _, _) = setup_two_member_env(true, 6, |m| {
        vec![make_node("n1", "Build", WorkflowNodeType::Agent, Some(m))]
    });
    env.conn
        .execute_batch(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (2, 'Codex', 'codex', 'codex', 'global', NULL, 'full-access', 1, '', '', 'json', 0);",
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE team_members SET agent_profile_id = 2, default_model = 'gpt-default' WHERE id = ?1",
            params![leader_id],
        )
        .unwrap();
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    mark_completed_with_issue_status(&env, run.id, "review");

    let r1 = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": leader_id,
            "prompt": "Check review feedback",
            "model": "  gpt-override  ",
            "effort": "  high  ",
        }),
    )
    .expect("completed + review must allow directive");
    let issue_after_r1 = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert_eq!(issue_after_r1.status, IssueStatus::Review);
    assert_eq!(r1.event.payload["model"], "gpt-override");
    assert_eq!(r1.event.payload["effort"], "high");
    let to_status: String = env
        .conn
        .query_row(
            "SELECT json_extract(payload_json, '$.toStatus') FROM issue_actions WHERE issue_id = 10 ORDER BY id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(to_status, "review");
    let prompt_snap: String = env
        .conn
        .query_row(
            "SELECT prompt_snapshot FROM agent_sessions WHERE id = ?1",
            params![r1.session_id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(prompt_snap.contains("rerun_workflow_node"));
    for req in "plain, concise natural language|matches the language of the user's directive|outcome and next workflow stage|runId=|revision=|activeNodeId=|attempt=|nd-*|running|stale|succeeded|skipped".split('|') {
        assert!(prompt_snap.contains(req), "missing '{req}': {prompt_snap}");
    }
    {
        let cap = env.captured.lock().unwrap();
        let req = cap.last().expect("captured request");
        assert_eq!(req.model.as_deref(), Some("gpt-override"));
        assert_eq!(req.effort.as_deref(), Some("high"));
    }

    // Blank model / effort must NOT override defaults and must not appear in payload
    mark_completed_with_issue_status(&env, run.id, "running");
    let r2 = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": leader_id,
            "prompt": "Follow up in running",
            "model": "   ",
            "effort": "",
        }),
    )
    .expect("completed + running must allow directive");
    let issue_after_r2 = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert_eq!(issue_after_r2.status, IssueStatus::Running);
    assert!(r2.event.payload.get("model").is_none());
    assert!(r2.event.payload.get("effort").is_none());
    {
        let cap = env.captured.lock().unwrap();
        let req = cap.last().expect("captured request");
        assert_eq!(req.model.as_deref(), Some("gpt-default"));
        assert_ne!(req.effort.as_deref(), Some(""));
    }
}

#[test]
fn completed_run_directive_rejects_inactive_or_terminal_issues_and_cancelled_run() {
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
    for status in ["completed", "cancelled", "backlog", "planning", "blocked"] {
        mark_completed_with_issue_status(&env, run.id, status);
        let err = dispatch_json(
            &env,
            json!({
                "runId": run.id,
                "targetMemberId": leader_id,
                "prompt": "Blocked check",
            }),
        )
        .expect_err("inactive/terminal issue must reject completed directive");
        assert_eq!(
            err.reason.as_deref(),
            Some("workflowRunAlreadyTerminal"),
            "issue status {status}"
        );
    }

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'cancelled' WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    env.conn
        .execute("UPDATE issues SET status = 'review' WHERE id = 10", [])
        .unwrap();
    let err = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": leader_id,
            "prompt": "Cancelled run",
        }),
    )
    .expect_err("cancelled run must reject");
    assert_eq!(err.reason.as_deref(), Some("workflowRunCancelled"));
}

#[test]
fn completed_run_circuit_breaker_keeps_completed_and_records_event_for_total_and_ping_pong() {
    let (env, m1, m2, _) = setup_two_member_env(true, 1, |m| {
        vec![
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "Skipped", WorkflowNodeType::Approval, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    mark_completed_with_issue_status(&env, run.id, "review");
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'skipped' WHERE run_id = ?1 AND node_id = 'n2'",
            params![run.id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET directive_rounds_used = 1 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();

    let err = dispatch_json(
        &env,
        json!({
            "runId": run.id,
            "targetMemberId": m2,
            "fromMemberId": m1,
            "prompt": "Exceed max rounds on completed run",
        }),
    )
    .expect_err("must trip circuit breaker");
    assert_eq!(
        err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail.run.status, WorkflowRunStatus::Completed);
    let events = WorkflowRunRepository::new(&env.conn)
        .list_events(run.id, None, None)
        .unwrap();
    let trip = events
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::CircuitBreakerTripped)
        .expect("CircuitBreakerTripped event must be recorded");
    assert_eq!(trip.node_id.as_deref(), Some("n1"));

    let (env_pp, p1, p2, _) = setup_two_member_env(true, 10, |m| {
        vec![make_node("n1", "Only", WorkflowNodeType::Agent, Some(m))]
    });
    let r_pp = env_pp
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    mark_completed_with_issue_status(&env_pp, r_pp.id, "review");
    // All nodes skipped -> node_id falls back to None
    env_pp
        .conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'skipped' WHERE run_id = ?1",
            params![r_pp.id],
        )
        .unwrap();
    let pair = format!("{}:{}", p1.min(p2), p1.max(p2));
    env_pp
        .conn
        .execute(
            "UPDATE workflow_runs SET directive_rounds_used = 3, last_directive_pair = ?1, consecutive_pair_rounds = 3 WHERE id = ?2",
            params![pair, r_pp.id],
        )
        .unwrap();
    let pp_err = dispatch_json(
        &env_pp,
        json!({
            "runId": r_pp.id,
            "targetMemberId": p2,
            "fromMemberId": p1,
            "prompt": "4th ping pong on completed run",
        }),
    )
    .expect_err("ping pong must trip");
    assert_eq!(
        pp_err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
    let pp_events = WorkflowRunRepository::new(&env_pp.conn)
        .list_events(r_pp.id, None, None)
        .unwrap();
    let pp_trip = pp_events
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::CircuitBreakerTripped)
        .expect("ping pong CircuitBreakerTripped event");
    assert_eq!(pp_trip.node_id, None);
}

#[test]
fn rerun_workflow_node_reopens_review_resets_counters_and_enforces_leader_and_state_rules() {
    let (env, leader_id, member_id, _) = setup_two_member_env(true, 6, |m| {
        vec![
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "Verify", WorkflowNodeType::Approval, Some(m)),
            make_node("n3", "Ship", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    mark_completed_with_issue_status(&env, run.id, "review");
    env.conn
        .execute(
            "UPDATE workflow_runs SET directive_rounds_used = 4, last_directive_pair = '1:2', consecutive_pair_rounds = 3 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();

    // Verify tools/list in Directive mode includes rerun_workflow_node
    let list_raw = handle_json_rpc_line_with_mode(
        r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
        GateMcpMode::Directive,
        |_| unreachable!(),
    )
    .unwrap();
    let list_json: Value = serde_json::from_str(&list_raw).unwrap();
    let tool_names: Vec<&str> = list_json["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert!(tool_names.contains(&"rerun_workflow_node"));

    // Non-leader and missing caller must be rejected when enable_leader = true
    let non_leader = call_rerun_json(&env, run.id, Some(member_id), "n1", Some("try"));
    assert_eq!(non_leader["accepted"], false);
    assert_eq!(non_leader["errorCode"], "workflowRerunRequiresLeader");
    let no_caller = call_rerun_json(&env, run.id, None, "n1", Some("try"));
    assert_eq!(no_caller["accepted"], false);
    assert_eq!(no_caller["errorCode"], "workflowRerunRequiresLeader");

    // Leader reopens completed/review directly to running and resets directive counters
    let reopened = call_rerun_json(&env, run.id, Some(leader_id), "n1", Some("User fix"));
    assert_eq!(reopened["accepted"], true, "{reopened}");
    let data = &reopened["data"];
    assert_eq!(data["reopenedFromReview"], true);
    assert_eq!(data["status"], "running");
    assert_eq!(data["revision"], 2);
    assert_eq!(data["activeNodeId"], "n1");
    assert_eq!(data["targetNodeId"], "n1");

    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail.run.status, WorkflowRunStatus::Running);
    assert_eq!(detail.run.directive_rounds_used, 0);
    assert_eq!(detail.run.last_directive_pair, None);
    assert_eq!(detail.run.consecutive_pair_rounds, 0);
    assert_eq!(detail.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(detail.nodes[1].status, WorkflowRunNodeStatus::Stale);
    let issue = IssueRepository::new(&env.conn)
        .find_by_id(10)
        .unwrap()
        .unwrap();
    assert_eq!(issue.status, IssueStatus::Running);

    // Running state rejects rerun_workflow_node
    let running_err = call_rerun_json(&env, run.id, Some(leader_id), "n1", None);
    assert_eq!(running_err["accepted"], false);
    assert_eq!(running_err["errorCode"], "workflowInvalidRunState");

    // Cancelled state rejects rerun_workflow_node
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'cancelled' WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    let cancelled_err = call_rerun_json(&env, run.id, Some(leader_id), "n1", None);
    assert_eq!(cancelled_err["accepted"], false);
    assert_eq!(cancelled_err["errorCode"], "workflowRunCancelled");
}

pub(super) fn assert_counters(
    env: &TestRuntimeEnv,
    run_id: i64,
    rounds: i64,
    pair: Option<&str>,
    consec: i64,
) {
    let run = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run_id)
        .unwrap()
        .unwrap()
        .run;
    assert_eq!(run.directive_rounds_used, rounds);
    assert_eq!(run.last_directive_pair.as_deref(), pair);
    assert_eq!(run.consecutive_pair_rounds, consec);
}

#[test]
fn rerun_workflow_node_in_waiting_approval_routes_rerun_reject_to_and_disabled_leader() {
    let (env, _m1, member_id, _) = setup_two_member_env(false, 6, |m| {
        vec![
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "Verify", WorkflowNodeType::Approval, Some(m)),
            make_node("n3", "Ship", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'succeeded' WHERE run_id = {0} AND node_id = 'n1';
             UPDATE workflow_run_nodes SET status = 'waiting_approval' WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_run_nodes SET status = 'skipped' WHERE run_id = {0} AND node_id = 'n3';
             UPDATE workflow_runs SET status = 'waiting_approval', active_node_id = 'n2', directive_rounds_used = 2, last_directive_pair = '1:2', consecutive_pair_rounds = 2 WHERE id = {0};",
            run.id
        ))
        .unwrap();

    // enable_leader = false allows non-leader member to call rerun_workflow_node
    let skip_err = call_rerun_json(&env, run.id, Some(member_id), "n3", None);
    assert_eq!(skip_err["accepted"], false);
    assert_eq!(skip_err["errorCode"], "workflowRejectTargetInvalid");

    // Downstream non-skipped node must also fail with workflowRejectTargetInvalid
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'pending' WHERE run_id = ?1 AND node_id = 'n3'",
            params![run.id],
        )
        .unwrap();
    let downstream_err = call_rerun_json(&env, run.id, Some(member_id), "n3", None);
    assert_eq!(downstream_err["accepted"], false);
    assert_eq!(downstream_err["errorCode"], "workflowRejectTargetInvalid");

    // Same parked node routes to Rerun (reopenedFromReview == false) and preserves counters
    let same = call_rerun_json(&env, run.id, Some(member_id), "n2", Some("retry"));
    assert_eq!(same["accepted"], true, "{same}");
    assert_eq!(same["data"]["reopenedFromReview"], false);
    assert_eq!(same["data"]["activeNodeId"], "n1");
    assert_counters(&env, run.id, 2, Some("1:2"), 2);

    // Re-park n2 and call strict upstream n1 -> routes to RejectTo and preserves counters
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET status = 'waiting_approval' WHERE run_id = {0} AND node_id = 'n2';
             UPDATE workflow_runs SET status = 'waiting_approval', active_node_id = 'n2' WHERE id = {0};",
            run.id
        ))
        .unwrap();
    let upstream = call_rerun_json(&env, run.id, Some(member_id), "n1", Some("rework n1"));
    assert_eq!(upstream["accepted"], true, "{upstream}");
    assert_eq!(upstream["data"]["reopenedFromReview"], false);
    assert_eq!(upstream["data"]["targetNodeId"], "n1");
    assert_counters(&env, run.id, 2, Some("1:2"), 2);
}
