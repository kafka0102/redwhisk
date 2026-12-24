use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowNodeOverride, WorkflowRunEventType, WorkflowRunNodeStatus,
    WorkflowRunStatus,
};

use super::state_machine_test_fixtures::{
    complete_node, gate_input, init_input, make_snapshot, node_cfg, rework_blocking, script_exit,
    session_end,
};
use super::*;

#[test]
fn initialize_run_skips_disabled_and_optional_nodes_then_dispatches_first_interactive() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Agent);
    n0.enabled = false;
    let mut n1 = node_cfg("n1", WorkflowNodeType::Script);
    n1.optional = true;
    let n2 = node_cfg("n2", WorkflowNodeType::Interactive);
    let n3 = node_cfg("n3", WorkflowNodeType::Agent);
    let tr = initialize_run(init_input(
        1,
        make_snapshot(vec![n0, n1, n2, n3], vec!["n1"], vec![]),
    ))
    .expect("init");
    assert_eq!(tr.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(tr.state.run.active_node_id.as_deref(), Some("n2"));
    assert_eq!(
        tr.state.nodes[0].skip_reason.as_deref(),
        Some("disabled_in_template")
    );
    assert_eq!(
        tr.state.nodes[1].skip_reason.as_deref(),
        Some("skipped_at_launch")
    );
    assert_eq!(tr.state.nodes[2].status, WorkflowRunNodeStatus::Running);
    assert_eq!(tr.state.nodes[3].status, WorkflowRunNodeStatus::Pending);
    assert!(matches!(
        &tr.effects[..],
        [EngineEffect::LaunchNodeSession {
            run_id: 1,
            node_id,
            attempt: 1,
            node_type: WorkflowNodeType::Interactive,
            force_structured: false,
            enable_gate_mcp: false,
            workflow_run_node_id,
            report_mode: WorkflowReportMode::Card,
            ..
        }] if node_id == "n2" && workflow_run_node_id == "run:1:node:n2:attempt:1"
    ));
    assert!(tr
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::NodeSkipped));
    assert!(tr
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::NodeStarted));
}

#[test]
fn initialize_run_all_skipped_completes_and_emits_advance_issue_to_review() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Agent);
    n0.enabled = false;
    let mut n1 = node_cfg("n1", WorkflowNodeType::Script);
    n1.optional = true;
    let tr = initialize_run(init_input(
        7,
        make_snapshot(vec![n0, n1], vec!["n1"], vec![]),
    ))
    .expect("all skipped");
    assert_eq!(tr.state.run.status, WorkflowRunStatus::Completed);
    assert_eq!(tr.state.run.finished_at, Some(1_000));
    assert_eq!(tr.state.run.active_node_id, None);
    assert_eq!(
        tr.effects,
        vec![EngineEffect::AdvanceIssueToReview {
            run_id: 7,
            issue_id: 200
        }]
    );
    assert!(tr
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::RunFinished));
}

#[test]
fn frozen_snapshot_applies_overrides_and_ignores_external_template_changes() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let overrides = vec![WorkflowNodeOverride {
        node_id: "n0".into(),
        agent_profile_id: Some(51),
        model: Some("gpt-5".into()),
    }];
    let mut snap = make_snapshot(vec![n0, n1], vec![], overrides);
    let mut tr0 = initialize_run(init_input(9, snap.clone())).expect("init");
    snap.execution.workflow.nodes[1].enabled = false;
    assert!(matches!(
        &tr0.effects[0],
        EngineEffect::LaunchNodeSession {
            force_structured: true,
            enable_gate_mcp: true,
            agent_profile_id: Some(51),
            model: Some(m),
            workflow_run_node_id,
            ..
        } if m == "gpt-5" && workflow_run_node_id == "run:9:node:n0:attempt:1"
    ));
    assert_eq!(
        tr0.state.nodes[0].agent_type_snapshot,
        Some(AgentType::Codex)
    );
    tr0.state.nodes[0].session_id = Some(88);
    let tr1 = submit_gate_result(
        tr0.state,
        gate_input("n0", 1, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect("pass n0");
    assert_eq!(tr1.state.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert!(tr1.effects.contains(&EngineEffect::CloseNodeSession {
        run_id: 9,
        node_id: "n0".into(),
        session_id: 88,
    }));
}

#[test]
fn four_primitives_dispatch_and_advance_in_order() {
    let nodes = vec![
        node_cfg("n0", WorkflowNodeType::Interactive),
        node_cfg("n1", WorkflowNodeType::Agent),
        node_cfg("n2", WorkflowNodeType::Script),
        node_cfg("n3", WorkflowNodeType::Approval),
    ];
    let tr0 = initialize_run(init_input(3, make_snapshot(nodes, vec![], vec![]))).expect("init");
    let turn_noop = handle_agent_session_ended(
        tr0.state.clone(),
        session_end("n0", Some(1), AgentSessionEndKind::TurnCompleted, 1_500),
    )
    .expect("interactive no-op");
    assert_eq!(turn_noop.state, tr0.state);
    assert!(turn_noop.effects.is_empty());

    let mut tr1 =
        complete_interactive_node(turn_noop.state, complete_node("n0", Some("Plan"), 2_000))
            .expect("complete n0");
    assert_eq!(tr1.state.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    tr1.state.nodes[1].session_id = Some(401);

    let tr2 = submit_gate_result(
        tr1.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "Impl", 3_000),
    )
    .expect("pass n1");
    assert_eq!(tr2.state.nodes[2].status, WorkflowRunNodeStatus::Running);
    assert!(tr2.effects.iter().any(|e| matches!(
        e,
        EngineEffect::ExecuteScript { node_id, command, timeout_sec: 120, .. }
            if node_id == "n2" && command == "cargo test"
    )));

    let tr3 = handle_script_finished(tr2.state, script_exit("n2", 1, 0, "10 passed", 4_000))
        .expect("exit 0");
    assert_eq!(tr3.state.nodes[2].status, WorkflowRunNodeStatus::Succeeded);
    assert_eq!(
        tr3.state.nodes[3].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        tr3.state.nodes[3].waiting_reason.as_deref(),
        Some("approval_gate")
    );
    assert_eq!(tr3.state.run.status, WorkflowRunStatus::WaitingApproval);
    assert!(tr3.effects.is_empty());
    assert!(tr3
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::GateWaiting));
}

#[test]
fn submit_gate_result_enforces_idempotency_confirm_human_and_fail_branches() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Agent);
    n0.require_confirm_after = true;
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr0 =
        initialize_run(init_input(4, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    let confirm = submit_gate_result(
        tr0.state.clone(),
        gate_input("n0", 1, GateDecisionInput::Pass, "Done", 2_000),
    )
    .expect("pass confirm");
    assert_eq!(
        confirm.state.nodes[0].waiting_reason.as_deref(),
        Some("require_confirm_after")
    );
    assert_eq!(
        confirm.state.nodes[1].status,
        WorkflowRunNodeStatus::Pending
    );

    let dup = submit_gate_result(
        confirm.state,
        gate_input("n0", 1, GateDecisionInput::Pass, "Dup", 2_100),
    )
    .expect_err("duplicate must fail");
    assert_eq!(dup.kind, EngineErrorKind::AlreadySubmitted);
    assert_eq!(dup.reason, "alreadySubmitted");

    let missing = submit_gate_result(
        tr0.state.clone(),
        SubmitGateResultInput {
            action_required: Some("   ".into()),
            ..gate_input("n0", 1, GateDecisionInput::Human, "Need", 2_200)
        },
    )
    .expect_err("human requires action_required");
    assert_eq!(missing.kind, EngineErrorKind::Validation);

    let human = submit_gate_result(
        tr0.state.clone(),
        SubmitGateResultInput {
            action_required: Some("Pick A/B".into()),
            ..gate_input("n0", 1, GateDecisionInput::Human, "Choice", 2_300)
        },
    )
    .expect("human");
    assert_eq!(
        human.state.nodes[0].waiting_reason.as_deref(),
        Some("agent_human")
    );
    assert_eq!(human.state.run.status, WorkflowRunStatus::WaitingApproval);

    let failed = submit_gate_result(
        tr0.state,
        gate_input("n0", 1, GateDecisionInput::Fail, "Broken", 2_400),
    )
    .expect("fail");
    assert_eq!(failed.state.nodes[0].status, WorkflowRunNodeStatus::Failed);
    assert_eq!(
        failed.state.nodes[0].waiting_reason.as_deref(),
        Some("agent_fail")
    );
    assert_eq!(
        failed.state.nodes[0].gate_decision,
        Some(WorkflowGateDecision::Fail)
    );
    assert_eq!(failed.state.run.status, WorkflowRunStatus::Failed);
}

#[test]
fn submit_gate_result_sanitizes_absolute_paths_and_secrets_in_event_payloads() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let tr0 = initialize_run(init_input(5, make_snapshot(vec![n0], vec![], vec![]))).expect("init");
    let tr1 = submit_gate_result(
        tr0.state,
        SubmitGateResultInput {
            artifacts: vec!["/Users/alice/repo/out.log".into(), "src/relative.rs".into()],
            findings: vec![GateFinding {
                severity: GateFindingSeverity::Warn,
                title: "Leak token=ghp_1234567890abcdef api_key: super_secret_999".into(),
                evidence: Some("/private/var/tmp/debug.txt".into()),
            }],
            ..gate_input(
                "n0",
                1,
                GateDecisionInput::Pass,
                "Checked /Users/alice/repo/secret.rs and C:\\Users\\alice\\key.pem with Bearer my_jwt_secret_123",
                2_000,
            )
        },
    )
    .expect("sanitized");
    let json_str = serde_json::to_string(&tr1.events[0].payload).expect("serialize");
    for leak in [
        "/Users/alice",
        "C:\\\\Users\\\\alice",
        "/private/var/tmp",
        "ghp_1234567890abcdef",
        "super_secret_999",
        "my_jwt_secret_123",
    ] {
        assert!(!json_str.contains(leak), "leaked {leak}: {json_str}");
    }
    assert!(json_str.contains("src/relative.rs"));
}

#[test]
fn auto_rework_keeps_strictly_downstream_pending_nodes_untouched() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    let n2 = node_cfg("n2", WorkflowNodeType::Agent);
    let n3 = node_cfg("n3", WorkflowNodeType::Script);
    let tr0 = initialize_run(init_input(
        56,
        make_snapshot(vec![n0, n1, n2, n3], vec![], vec![]),
    ))
    .expect("init");
    let tr1 = complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    let rw = submit_gate_result(
        tr1.state,
        SubmitGateResultInput {
            blocking: rework_blocking("redo n0"),
            ..gate_input("n1", 1, GateDecisionInput::Rework, "redo n0", 3_000)
        },
    )
    .expect("rework");
    assert_eq!(rw.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(rw.state.nodes[0].attempt, 2);
    assert_eq!(rw.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(rw.state.nodes[2].status, WorkflowRunNodeStatus::Pending);
    assert_eq!(rw.state.nodes[2].attempt, 0);
    assert_eq!(rw.state.nodes[3].status, WorkflowRunNodeStatus::Pending);
    assert_eq!(rw.state.nodes[3].attempt, 0);
}
