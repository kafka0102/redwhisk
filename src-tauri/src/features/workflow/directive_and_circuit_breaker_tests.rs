use rusqlite::params;

use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes, TestRuntimeEnv};
use super::gate_mcp::server::{ENV_DIRECTIVE_MEMBER_ID, ENV_GATE_MODE};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::{
    DispatchWorkflowDirectiveInput, DispatchWorkflowDirectiveResponse,
};
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunStatus, WorkflowWorkspaceMode};

pub(super) fn setup_two_member_env(
    enable_leader: bool,
    max_dispatch_rounds: i64,
    nodes_fn: impl FnOnce(i64) -> Vec<crate::types::workflow::WorkflowNodeConfig>,
) -> (TestRuntimeEnv, i64, i64, i64) {
    let env = setup_env_with_nodes(nodes_fn);
    let m1 = env.member_id;
    let insert_member = |name: &str, abbr: &str, sort: i64| {
        env.conn
            .execute(
                "INSERT INTO team_members (team_id, name, abbr, avatar_color, summary, agent_profile_id, tool_permission, instructions, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '#333333', ?2, 1, 'read_write', 'Work', ?4, 1, 1)",
                params![env.team_id, name, abbr, sort],
            )
            .unwrap();
        env.conn.last_insert_rowid()
    };
    let m2 = insert_member("Reviewer", "RV", 1);
    let m3 = insert_member("Tester", "TS", 2);
    env.conn
        .execute(
            "UPDATE agent_teams SET enable_leader = ?1, leader_member_id = ?2, max_dispatch_rounds = ?3 WHERE id = ?4",
            params![i64::from(enable_leader), m1, max_dispatch_rounds, env.team_id],
        )
        .unwrap();
    (env, m1, m2, m3)
}

pub(super) fn dispatch_dir(
    env: &TestRuntimeEnv,
    run_id: i64,
    target_member_id: Option<i64>,
    from_member_id: Option<i64>,
    prompt: &str,
) -> Result<DispatchWorkflowDirectiveResponse, crate::types::errors::CommandError> {
    env.svc()
        .dispatch_workflow_directive(DispatchWorkflowDirectiveInput {
            run_id,
            target_member_id,
            prompt: prompt.to_string(),
            from_member_id,
            model: None,
            effort: None,
        })
}

#[test]
fn circuit_breaker_trips_on_max_dispatch_rounds_and_parks_waiting_approval() {
    let (env, m1, m2, _) = setup_two_member_env(true, 2, |m| {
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

    let r1 = dispatch_dir(&env, run.id, Some(m1), None, "Round 1").expect("round 1");
    assert_eq!(r1.directive_rounds_used, 1);

    let r2 = dispatch_dir(&env, run.id, Some(m2), Some(m1), "Round 2").expect("round 2");
    assert_eq!(r2.directive_rounds_used, 2);

    let err = dispatch_dir(&env, run.id, Some(m1), Some(m2), "Round 3 exceeds")
        .expect_err("round 3 must trip circuit breaker");
    assert_eq!(
        err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );

    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        detail.nodes[0].waiting_reason.as_deref(),
        Some("directive_circuit_breaker")
    );
    let events = WorkflowRunRepository::new(&env.conn)
        .list_events(run.id, None, None)
        .unwrap();
    assert!(events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::CircuitBreakerTripped));
}

#[test]
fn circuit_breaker_resets_for_different_pairs_and_trips_on_fourth_consecutive_ping_pong() {
    let (env, m1, m2, m3) = setup_two_member_env(true, 10, |m| {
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

    dispatch_dir(&env, run.id, Some(m2), Some(m1), "1->2").expect("1->2");
    dispatch_dir(&env, run.id, Some(m3), Some(m2), "2->3").expect("2->3");
    dispatch_dir(&env, run.id, Some(m2), Some(m1), "1->2 again").expect("1->2 resets to 1");

    dispatch_dir(&env, run.id, Some(m1), Some(m2), "2->1").expect("2->1 count 2");
    dispatch_dir(&env, run.id, Some(m2), Some(m1), "1->2").expect("1->2 count 3");
    let err = dispatch_dir(&env, run.id, Some(m1), Some(m2), "2->1 4th consecutive")
        .expect_err("4th consecutive ping-pong must trip");
    assert_eq!(
        err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
}

#[test]
fn directive_service_routes_leader_injects_directive_mode_and_allows_non_running_runs() {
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

    let res = dispatch_dir(
        &env,
        run.id,
        None,
        None,
        "Inspect why approval is parked with token=ghp_supersecrettoken1234",
    )
    .expect("leader fallback dispatch succeeds in waiting_approval");
    assert_eq!(res.target_member_id, leader_id);
    assert_eq!(res.origin, "engine");
    assert_eq!(
        res.event.event_type,
        WorkflowRunEventType::DirectiveDispatched
    );
    assert!(!res
        .event
        .payload
        .to_string()
        .contains("ghp_supersecrettoken1234"));

    let captured = env.captured.lock().unwrap();
    let req = captured.last().expect("captured start request");
    assert!(req
        .spawn_overrides
        .extra_args
        .iter()
        .any(|a| a == "--mcp-config"));
    drop(captured);

    let mcp_cfg_path = env
        .data_dir
        .join("session-control")
        .join(res.session_id.to_string())
        .join("mcp-config.json");
    let mcp_cfg: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(&mcp_cfg_path).expect("read directive mcp config"),
    )
    .expect("valid mcp config json");
    let mcp_env = &mcp_cfg["mcpServers"]["redwhisk_gate"]["env"];
    assert_eq!(mcp_env[ENV_GATE_MODE], "directive");
    assert_eq!(mcp_env[ENV_DIRECTIVE_MEMBER_ID], leader_id.to_string());

    let session = AgentSessionRepository::new(&env.conn)
        .find_by_id(res.session_id)
        .unwrap()
        .expect("directive session record");
    assert!(session.prompt_snapshot.contains("Approve"));

    let (no_leader_env, _, _, _) = setup_two_member_env(false, 6, |m| {
        vec![make_node(
            "n1",
            "Approve",
            WorkflowNodeType::Approval,
            Some(m),
        )]
    });
    let nl_run = no_leader_env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let err = dispatch_dir(&no_leader_env, nl_run.id, None, None, "No target")
        .expect_err("missing target without leader must fail");
    assert_eq!(
        err.reason.as_deref(),
        Some("workflowDirectiveTargetRequired")
    );

    let blank_err = dispatch_dir(&env, run.id, Some(leader_id), None, "   ")
        .expect_err("blank prompt must fail");
    assert_eq!(
        blank_err.reason.as_deref(),
        Some("workflowDirectivePromptRequired")
    );

    env.svc()
        .cancel_workflow_run(run.id, Some("done".to_string()))
        .unwrap();
    let cancelled_err = env
        .svc()
        .dispatch_workflow_directive(DispatchWorkflowDirectiveInput {
            run_id: run.id,
            target_member_id: Some(leader_id),
            prompt: "After cancel".to_string(),
            from_member_id: None,
            model: None,
            effort: None,
        })
        .expect_err("cancelled run must reject directive");
    assert_eq!(
        cancelled_err.reason.as_deref(),
        Some("workflowRunCancelled")
    );
}

#[test]
fn completed_run_rejects_directive_while_failed_run_remains_allowed() {
    let (env, m1, _, _) = setup_two_member_env(true, 6, |m| {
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
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed' WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    let failed_ok = dispatch_dir(&env, run.id, Some(m1), None, "Inspect failure");
    assert!(failed_ok.is_ok(), "failed run must allow directive");

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 100 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    env.conn
        .execute("UPDATE issues SET status = 'completed' WHERE id = 10", [])
        .unwrap();
    let err = dispatch_dir(&env, run.id, Some(m1), None, "After completion")
        .expect_err("completed run with terminal issue must reject directive");
    assert_eq!(err.reason.as_deref(), Some("workflowRunAlreadyTerminal"));
}
