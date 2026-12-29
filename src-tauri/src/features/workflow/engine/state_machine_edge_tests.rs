use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowNodeOverride, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::state_machine_test_fixtures::{
    approve_gate, complete_node, gate_input, init_input, make_snapshot, node_cfg, reject_gate,
    rerun_gate, rework_blocking, script_exit, session_end, session_end_with_fallback,
};
use super::*;

#[test]
fn script_and_agent_abnormal_outcomes_mark_failed_with_expected_reasons() {
    let s0 = node_cfg("s0", WorkflowNodeType::Script);
    let tr_s =
        initialize_run(init_input(6, make_snapshot(vec![s0], vec![], vec![]))).expect("init");
    for (outcome, expected) in [
        (
            ScriptOutcome::Exited {
                exit_code: 2,
                output: "err".into(),
            },
            "script_nonzero_exit",
        ),
        (
            ScriptOutcome::TimedOut {
                output: "hang".into(),
            },
            "script_timeout",
        ),
        (
            ScriptOutcome::SpawnError {
                message: "enoent".into(),
            },
            "script_error",
        ),
    ] {
        let f = handle_script_finished(
            tr_s.state.clone(),
            ScriptFinishedInput {
                node_id: "s0".into(),
                attempt: 1,
                outcome,
                now_ms: 2_000,
            },
        )
        .expect("script fail");
        assert_eq!(f.state.nodes[0].status, WorkflowRunNodeStatus::Failed);
        assert_eq!(f.state.nodes[0].waiting_reason.as_deref(), Some(expected));
        assert_eq!(f.state.run.status, WorkflowRunStatus::Failed);
    }

    let a0 = node_cfg("a0", WorkflowNodeType::Agent);
    let tr_a =
        initialize_run(init_input(7, make_snapshot(vec![a0], vec![], vec![]))).expect("init");
    for (kind, expected) in [
        (AgentSessionEndKind::TurnCompleted, "gate_result_missing"),
        (
            AgentSessionEndKind::TurnFailed {
                message: Some("boom".into()),
            },
            "agent_turn_failed",
        ),
        (AgentSessionEndKind::TurnCanceled, "agent_turn_canceled"),
        (
            AgentSessionEndKind::ProcessExited { message: None },
            "agent_process_exited",
        ),
    ] {
        let f =
            handle_agent_session_ended(tr_a.state.clone(), session_end("a0", Some(1), kind, 2_000))
                .expect("agent fail");
        assert_eq!(f.state.nodes[0].status, WorkflowRunNodeStatus::Failed);
        assert_eq!(f.state.nodes[0].waiting_reason.as_deref(), Some(expected));
        assert_eq!(f.state.run.status, WorkflowRunStatus::Failed);
    }

    let passed = submit_gate_result(
        tr_a.state,
        gate_input("a0", 1, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect("pass");
    let late = handle_agent_session_ended(
        passed.state.clone(),
        session_end("a0", Some(1), AgentSessionEndKind::TurnCompleted, 2_100),
    )
    .expect("late ignored");
    assert_eq!(late.state, passed.state);
}

#[test]
fn launch_skip_requires_optional_and_listed_and_model_fallback_chain_orders_correctly() {
    let mut non_opt = node_cfg("n0", WorkflowNodeType::Interactive);
    non_opt.optional = false;
    let mut opt_unlisted = node_cfg("n1", WorkflowNodeType::Agent);
    opt_unlisted.optional = true;
    opt_unlisted.model_override = Some("cfg-model".into());
    let mut n2 = node_cfg("n2", WorkflowNodeType::Agent);
    n2.model_override = Some("cfg-model".into());

    let overrides = vec![WorkflowNodeOverride {
        node_id: "n2".into(),
        agent_profile_id: None,
        model: Some("override-model".into()),
    }];
    let tr = initialize_run(init_input(
        30,
        make_snapshot(vec![non_opt, opt_unlisted, n2], vec!["n0"], overrides),
    ))
    .expect("init");
    assert_eq!(tr.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    let tr1 = complete_interactive_node(tr.state, complete_node("n0", None, 2_000)).expect("n0");
    assert!(matches!(
        tr1.effects.first(),
        Some(EngineEffect::LaunchNodeSession { model: Some(m), .. }) if m == "cfg-model"
    ));
    let tr2 = submit_gate_result(
        tr1.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000),
    )
    .expect("n1");
    assert!(matches!(
        tr2.effects.first(),
        Some(EngineEffect::LaunchNodeSession { model: Some(m), .. }) if m == "override-model"
    ));
}

#[test]
fn initialize_run_rejects_empty_workflow_and_validation_errors_on_bad_inputs() {
    let empty_err = initialize_run(init_input(31, make_snapshot(vec![], vec![], vec![])))
        .expect_err("empty workflow");
    assert_eq!(empty_err.reason, "workflowNodesRequired");

    let tr = initialize_run(init_input(
        32,
        make_snapshot(
            vec![
                node_cfg("n0", WorkflowNodeType::Agent),
                node_cfg("n1", WorkflowNodeType::Interactive),
            ],
            vec![],
            vec![],
        ),
    ))
    .expect("init");

    let not_int = complete_interactive_node(tr.state.clone(), complete_node("n0", None, 2_000))
        .expect_err("agent cannot complete as interactive");
    assert_eq!(not_int.reason, "workflowNodeNotInteractive");

    let not_running = complete_interactive_node(tr.state.clone(), complete_node("n1", None, 2_000))
        .expect_err("pending interactive not running");
    assert_eq!(not_running.reason, "workflowNodeNotRunning");

    let blank_sum = submit_gate_result(
        tr.state.clone(),
        gate_input("n0", 1, GateDecisionInput::Pass, "  ", 2_000),
    )
    .expect_err("blank summary");
    assert_eq!(blank_sum.reason, "gateSummaryRequired");

    let bad_attempt = submit_gate_result(
        tr.state.clone(),
        gate_input("n0", 9, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect_err("attempt mismatch");
    assert_eq!(bad_attempt.reason, "workflowGateAttemptMismatch");

    let too_many = submit_gate_result(
        tr.state.clone(),
        SubmitGateResultInput {
            artifacts: (0..51).map(|i| format!("f{i}.rs")).collect(),
            ..gate_input("n0", 1, GateDecisionInput::Pass, "ok", 2_000)
        },
    )
    .expect_err("too many artifacts");
    assert_eq!(too_many.reason, "gateResultTooManyItems");

    let not_script = handle_script_finished(tr.state, script_exit("n0", 1, 0, "ok", 2_000))
        .expect_err("agent not script");
    assert_eq!(not_script.reason, "workflowNodeNotScript");
}

#[test]
fn rework_marks_intermediate_executable_stale_preserves_skipped_and_missing_target_parks() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let mut n2 = node_cfg("n2", WorkflowNodeType::Script);
    n2.optional = true;
    let mut n3 = node_cfg("n3", WorkflowNodeType::Agent);
    n3.reject_to_node_id = Some("n0".into());
    let mut n4 = node_cfg("n4", WorkflowNodeType::Agent);
    n4.reject_to_node_id = None;

    let tr0 = initialize_run(init_input(
        33,
        make_snapshot(vec![n0, n1, n2, n3, n4], vec!["n2"], vec![]),
    ))
    .expect("init");
    let tr1 = complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    let tr2 = submit_gate_result(
        tr1.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000),
    )
    .expect("n1");
    let rw = submit_gate_result(
        tr2.state,
        SubmitGateResultInput {
            blocking: rework_blocking("redo"),
            ..gate_input("n3", 1, GateDecisionInput::Rework, "redo", 4_000)
        },
    )
    .expect("rework n3 -> n0");
    assert_eq!(rw.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(rw.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(rw.state.nodes[2].status, WorkflowRunNodeStatus::Skipped);
    assert_eq!(rw.state.nodes[3].status, WorkflowRunNodeStatus::Stale);

    let mut tr_missing = initialize_run(init_input(
        34,
        make_snapshot(
            vec![node_cfg("a0", WorkflowNodeType::Agent)],
            vec![],
            vec![],
        ),
    ))
    .expect("init");
    tr_missing.state.nodes[0].reject_to_node_id = None;
    let invalid = submit_gate_result(
        tr_missing.state,
        SubmitGateResultInput {
            blocking: rework_blocking("no target"),
            ..gate_input("a0", 1, GateDecisionInput::Rework, "no target", 2_000)
        },
    )
    .expect("missing target escalates");
    assert_eq!(
        invalid.state.nodes[0].waiting_reason.as_deref(),
        Some("invalid_reject_target")
    );
}

#[test]
fn in_flight_reject_to_and_review_last_node_reject_and_rerun_approval_over_skipped_work() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.optional = true;
    let n2 = node_cfg("n2", WorkflowNodeType::Approval);
    let tr0 = initialize_run(init_input(
        35,
        make_snapshot(vec![n0, n1, n2], vec!["n1"], vec![]),
    ))
    .expect("init");
    let mut tr1 =
        complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    tr1.state.nodes[0].rework_count = 1;
    let rerun_app =
        apply_human_gate_decision(tr1.state, rerun_gate("n2", Some("Skip skipped")), 3_000)
            .expect("rerun approval skipping skipped node");
    assert_eq!(
        rerun_app.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(
        rerun_app.state.nodes[1].status,
        WorkflowRunNodeStatus::Skipped
    );
    assert_eq!(
        rerun_app.state.nodes[2].status,
        WorkflowRunNodeStatus::Stale
    );

    let tr2 = complete_interactive_node(rerun_app.state, complete_node("n0", None, 4_000))
        .expect("n0 v2");
    let mut state_with_rw = tr2.state;
    state_with_rw.nodes[2].waiting_reason = Some("approval_gate".into());
    let in_flight_reject =
        apply_human_gate_decision(state_with_rw, reject_gate("n0", Some("Back")), 5_000)
            .expect("in-flight reject");
    assert_eq!(
        in_flight_reject.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(
        in_flight_reject.state.nodes[2].status,
        WorkflowRunNodeStatus::Stale
    );

    let completed = apply_human_gate_decision(
        complete_interactive_node(in_flight_reject.state, complete_node("n0", None, 6_000))
            .unwrap()
            .state,
        approve_gate("n2", None),
        7_000,
    )
    .expect("complete");
    let reopen_last = apply_human_gate_decision(
        completed.state,
        reject_gate("n2", Some("Recheck gate")),
        8_000,
    )
    .expect("reopen at last node");
    assert_eq!(
        reopen_last.state.run.status,
        WorkflowRunStatus::WaitingApproval
    );
    assert_eq!(reopen_last.state.run.revision, 2);
}

#[test]
fn agent_session_ended_applies_sanitized_truncated_fallback_only_without_explicit_message() {
    use crate::types::workflow_run::WorkflowRunEventType;

    let a0 = node_cfg("a0", WorkflowNodeType::Agent);
    let tr = initialize_run(init_input(40, make_snapshot(vec![a0], vec![], vec![]))).expect("init");

    // Explicit TurnFailed message wins over fallback_summary
    let explicit = handle_agent_session_ended(
        tr.state.clone(),
        session_end_with_fallback(
            "a0",
            Some(1),
            AgentSessionEndKind::TurnFailed {
                message: Some("boom".into()),
            },
            Some("tail"),
            2_000,
        ),
    )
    .expect("explicit fail");
    assert_eq!(explicit.state.nodes[0].summary.as_deref(), Some("boom"));
    let explicit_evt = explicit
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::NodeFailed)
        .expect("node_failed");
    assert_eq!(explicit_evt.payload["summary"], "boom");

    // Missing explicit message uses sanitized fallback_summary across all three kinds
    for kind in [
        AgentSessionEndKind::TurnCompleted,
        AgentSessionEndKind::TurnCanceled,
        AgentSessionEndKind::ProcessExited { message: None },
        AgentSessionEndKind::TurnFailed {
            message: Some("   ".into()),
        },
    ] {
        let fb = handle_agent_session_ended(
            tr.state.clone(),
            session_end_with_fallback("a0", Some(1), kind, Some("tail token=secret123"), 2_000),
        )
        .expect("fallback fail");
        assert_eq!(
            fb.state.nodes[0].summary.as_deref(),
            Some("tail token=[REDACTED_SECRET]")
        );
        let evt = fb
            .events
            .iter()
            .find(|e| e.event_type == WorkflowRunEventType::NodeFailed)
            .expect("node_failed");
        assert_eq!(evt.payload["summary"], "tail token=[REDACTED_SECRET]");
    }

    // Over-4000 fallback_summary is sanitized before truncation so result stays <= 4000 chars
    let long_fb = format!("{} token=secret123", "x".repeat(3995));
    let trunc = handle_agent_session_ended(
        tr.state.clone(),
        session_end_with_fallback(
            "a0",
            Some(1),
            AgentSessionEndKind::TurnCompleted,
            Some(&long_fb),
            2_000,
        ),
    )
    .expect("truncated fallback");
    let trunc_sum = trunc.state.nodes[0].summary.as_deref().expect("summary");
    assert_eq!(trunc_sum.chars().count(), 4000);
    assert!(!trunc_sum.contains("secret123"));

    // None or whitespace-only fallback_summary stays None
    for fallback in [None, Some("   \n\t ")] {
        let empty = handle_agent_session_ended(
            tr.state.clone(),
            session_end_with_fallback(
                "a0",
                Some(1),
                AgentSessionEndKind::ProcessExited { message: None },
                fallback,
                2_000,
            ),
        )
        .expect("empty fallback");
        assert_eq!(empty.state.nodes[0].summary, None);
        let evt = empty
            .events
            .iter()
            .find(|e| e.event_type == WorkflowRunEventType::NodeFailed)
            .expect("node_failed");
        assert!(evt.payload["summary"].is_null());
    }
}
