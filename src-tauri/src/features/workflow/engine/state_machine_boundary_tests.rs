use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowRunStatus};

use super::state_machine_test_fixtures::{
    approve_gate, complete_node, gate_input, init_input, make_snapshot, node_cfg, reject_gate,
    rerun_gate, script_exit, session_end, single_node_state,
};
use super::*;

#[test]
fn recover_runs_on_startup_preserves_cancelled_and_completed_runs_unchanged() {
    let running_agent = single_node_state(107, "a0", WorkflowNodeType::Agent);
    let cancelled_agent = cancel_run(
        running_agent,
        CancelRunInput {
            reason: Some("stop".into()),
            now_ms: 2_000,
        },
    )
    .expect("cancel agent")
    .state;
    assert_eq!(
        cancelled_agent.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );

    let running_script = single_node_state(108, "s0", WorkflowNodeType::Script);
    let cancelled_script = cancel_run(
        running_script,
        CancelRunInput {
            reason: None,
            now_ms: 2_000,
        },
    )
    .expect("cancel script")
    .state;

    let completed = complete_interactive_node(
        single_node_state(109, "i0", WorkflowNodeType::Interactive),
        complete_node("i0", Some("done"), 2_000),
    )
    .expect("complete")
    .state;
    let mut completed_with_running_agent = single_node_state(115, "a1", WorkflowNodeType::Agent);
    completed_with_running_agent.run.status = WorkflowRunStatus::Completed;

    let plan = recover_runs_on_startup(
        vec![
            cancelled_agent.clone(),
            cancelled_script,
            completed.clone(),
            completed_with_running_agent,
        ],
        9_999,
    );
    assert!(plan.updated_runs.is_empty());
    assert_eq!(plan.preserved_run_ids, vec![107, 108, 109, 115]);
    assert_eq!(cancelled_agent.run.status, WorkflowRunStatus::Cancelled);
    assert_eq!(completed.run.status, WorkflowRunStatus::Completed);
}

#[test]
fn submit_gate_result_rejects_findings_over_limit_and_allows_exact_limit() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let tr =
        initialize_run(init_input(110, make_snapshot(vec![n0], vec![], vec![]))).expect("init");
    let make_finding = |i: usize| GateFinding {
        severity: GateFindingSeverity::Info,
        title: format!("f{i}"),
        evidence: None,
    };

    let err = submit_gate_result(
        tr.state.clone(),
        SubmitGateResultInput {
            findings: (0..51).map(make_finding).collect(),
            ..gate_input("n0", 1, GateDecisionInput::Pass, "ok", 2_000)
        },
    )
    .expect_err("51 findings must fail");
    assert_eq!(err.kind, EngineErrorKind::Validation);
    assert_eq!(err.reason, "gateResultTooManyItems");

    let ok = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            findings: (0..50).map(make_finding).collect(),
            ..gate_input("n0", 1, GateDecisionInput::Pass, "ok", 2_000)
        },
    )
    .expect("50 findings allowed");
    assert_eq!(ok.state.run.status, WorkflowRunStatus::Completed);
}

#[test]
fn handle_script_finished_rejects_non_running_node_and_attempt_mismatch() {
    let s0 = node_cfg("s0", WorkflowNodeType::Script);
    let s1 = node_cfg("s1", WorkflowNodeType::Script);
    let tr =
        initialize_run(init_input(111, make_snapshot(vec![s0, s1], vec![], vec![]))).expect("init");

    let not_running =
        handle_script_finished(tr.state.clone(), script_exit("s1", 0, 0, "ok", 2_000))
            .expect_err("pending script must fail");
    assert_eq!(not_running.kind, EngineErrorKind::Conflict);
    assert_eq!(not_running.reason, "workflowNodeNotRunning");

    let bad_attempt = handle_script_finished(tr.state, script_exit("s0", 2, 0, "ok", 2_000))
        .expect_err("attempt mismatch must fail");
    assert_eq!(bad_attempt.kind, EngineErrorKind::Conflict);
    assert_eq!(bad_attempt.reason, "workflowNodeNotRunning");
}

#[test]
fn handle_agent_session_ended_ignores_stale_attempt_and_matches_none_attempt() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let tr0 =
        initialize_run(init_input(112, make_snapshot(vec![n0], vec![], vec![]))).expect("init");
    let failed1 = handle_agent_session_ended(
        tr0.state,
        session_end("n0", Some(1), AgentSessionEndKind::TurnCanceled, 1_500),
    )
    .expect("fail 1");
    let mut rerun = apply_human_gate_decision(failed1.state, rerun_gate("n0", None), 2_000)
        .expect("rerun to attempt 2");
    rerun.state.nodes[0].session_id = Some(808);

    let stale = handle_agent_session_ended(
        rerun.state.clone(),
        session_end("n0", Some(1), AgentSessionEndKind::TurnCompleted, 2_500),
    )
    .expect("stale attempt ignored");
    assert_eq!(stale.state, rerun.state);
    assert!(stale.effects.is_empty());
    assert!(stale.events.is_empty());

    let matched = handle_agent_session_ended(
        rerun.state,
        session_end(
            "n0",
            None,
            AgentSessionEndKind::TurnFailed {
                message: Some("err".into()),
            },
            3_000,
        ),
    )
    .expect("none attempt hits running node");
    assert_eq!(matched.state.nodes[0].status, WorkflowRunNodeStatus::Failed);
    assert_eq!(
        matched.state.nodes[0].waiting_reason.as_deref(),
        Some("agent_turn_failed")
    );
    assert_eq!(
        matched.effects,
        vec![EngineEffect::CloseNodeSession {
            run_id: 112,
            node_id: "n0".into(),
            session_id: 808,
        }]
    );

    let script_running = single_node_state(116, "s0", WorkflowNodeType::Script);
    let not_agent = handle_agent_session_ended(
        script_running,
        session_end("s0", Some(1), AgentSessionEndKind::TurnCompleted, 4_000),
    )
    .expect_err("script node must reject session end");
    assert_eq!(not_agent.kind, EngineErrorKind::Validation);
    assert_eq!(not_agent.reason, "workflowNodeNotAgent");
    assert_eq!(
        not_agent.message,
        "Session end event applies only to agent nodes."
    );
}

#[test]
fn dispatch_and_human_gate_reject_invalid_run_state_unparked_node_missing_node_and_skipped_target()
{
    let mut skipped_n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    skipped_n0.optional = true;
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let n2 = node_cfg("n2", WorkflowNodeType::Approval);
    let tr0 = initialize_run(init_input(
        113,
        make_snapshot(vec![skipped_n0, n1, n2], vec!["n0"], vec![]),
    ))
    .expect("init");

    let missing =
        complete_interactive_node(tr0.state.clone(), complete_node("missing", None, 2_000))
            .expect_err("missing node");
    assert_eq!(missing.kind, EngineErrorKind::NotFound);
    assert_eq!(missing.reason, "workflowNodeNotFound");

    let tr1 = submit_gate_result(
        tr0.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect("pass n1");

    let not_parked = apply_human_gate_decision(tr1.state.clone(), approve_gate("n1", None), 2_500)
        .expect_err("n1 succeeded, not parked");
    assert_eq!(not_parked.kind, EngineErrorKind::Conflict);
    assert_eq!(not_parked.reason, "workflowGateNotPending");

    let reject_skipped =
        apply_human_gate_decision(tr1.state.clone(), reject_gate("n0", None), 2_600)
            .expect_err("cannot reject to skipped");
    assert_eq!(reject_skipped.kind, EngineErrorKind::Validation);
    assert_eq!(reject_skipped.reason, "workflowRejectTargetInvalid");

    let completed =
        apply_human_gate_decision(tr1.state, approve_gate("n2", None), 3_000).expect("complete");
    let invalid_state =
        complete_interactive_node(completed.state, complete_node("n0", None, 3_500))
            .expect_err("completed run cannot complete node");
    assert_eq!(invalid_state.kind, EngineErrorKind::Conflict);
    assert_eq!(invalid_state.reason, "workflowInvalidRunState");
}
