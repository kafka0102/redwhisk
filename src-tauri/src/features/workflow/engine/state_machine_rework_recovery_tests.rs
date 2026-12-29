use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::state_machine_test_fixtures::{
    approve_gate, complete_node, gate_input, init_input, make_snapshot, node_cfg, reject_gate,
    rerun_gate, rework_blocking, script_exit, session_end, single_node_state,
};
use super::*;

#[test]
fn agent_rework_marks_intermediate_stale_closes_sessions_and_escalates_over_limit() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    n1.max_reworks = 1;
    let n2 = node_cfg("n2", WorkflowNodeType::Agent);
    let mut tr = initialize_run(init_input(
        10,
        make_snapshot(vec![n0, n1, n2], vec![], vec![]),
    ))
    .expect("init");
    tr.state.nodes[0].session_id = Some(100);
    tr = complete_interactive_node(tr.state, complete_node("n0", Some("v1"), 2_000)).expect("n0");
    tr.state.nodes[1].session_id = Some(101);

    let rw1 = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: rework_blocking("Need tests"),
            ..gate_input("n1", 1, GateDecisionInput::Rework, "Need tests", 3_000)
        },
    )
    .expect("rework 1");
    assert_eq!(rw1.state.nodes[1].rework_count, 1);
    assert_eq!(rw1.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(rw1.state.nodes[2].status, WorkflowRunNodeStatus::Pending);
    assert_eq!(rw1.state.nodes[2].rework_count, 0);
    assert_eq!(rw1.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(rw1.state.nodes[0].attempt, 2);
    assert_eq!(rw1.state.run.active_node_id.as_deref(), Some("n0"));
    assert!(rw1.effects.contains(&EngineEffect::CloseNodeSession {
        run_id: 10,
        node_id: "n1".into(),
        session_id: 101
    }));
    assert!(matches!(
        rw1.effects.iter().find(|e| matches!(e, EngineEffect::LaunchNodeSession { .. })),
        Some(EngineEffect::LaunchNodeSession { node_id, attempt: 2, gate_reason: Some(r), .. })
            if node_id == "n0" && r == "Need tests"
    ));
    assert!(rw1
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::Rework));

    let n0_v2 = complete_interactive_node(rw1.state, complete_node("n0", Some("v2"), 4_000))
        .expect("n0 v2");
    assert_eq!(n0_v2.state.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(n0_v2.state.nodes[1].attempt, 2);

    let rw2 = submit_gate_result(
        n0_v2.state,
        SubmitGateResultInput {
            blocking: rework_blocking("Still bad"),
            ..gate_input("n1", 2, GateDecisionInput::Rework, "Still bad", 5_000)
        },
    )
    .expect("escalate");
    assert_eq!(
        rw2.state.nodes[1].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        rw2.state.nodes[1].waiting_reason.as_deref(),
        Some("rework_limit_exceeded")
    );
    assert_eq!(rw2.state.run.status, WorkflowRunStatus::WaitingApproval);
}

#[test]
fn rework_with_skipped_or_missing_target_escalates_to_invalid_reject_target() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    n0.optional = true;
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    let tr = initialize_run(init_input(
        11,
        make_snapshot(vec![n0, n1], vec!["n0"], vec![]),
    ))
    .expect("init");
    let res = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: rework_blocking("Try"),
            ..gate_input("n1", 1, GateDecisionInput::Rework, "Try", 2_000)
        },
    )
    .expect("escalate");
    assert_eq!(
        res.state.nodes[1].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        res.state.nodes[1].waiting_reason.as_deref(),
        Some("invalid_reject_target")
    );
}

#[test]
fn script_nonzero_auto_reworks_and_escalates_when_limit_exceeded() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Script);
    n1.reject_to_node_id = Some("n0".into());
    n1.max_reworks = 1;
    let tr0 =
        initialize_run(init_input(12, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    let tr1 = complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    let rw1 = handle_script_finished(tr1.state, script_exit("n1", 1, 1, "test_foo failed", 3_000))
        .expect("auto rework");
    assert_eq!(rw1.state.nodes[1].rework_count, 1);
    assert_eq!(rw1.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(rw1.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(rw1.state.nodes[0].attempt, 2);

    let tr2 =
        complete_interactive_node(rw1.state, complete_node("n0", None, 4_000)).expect("n0 v2");
    let rw2 = handle_script_finished(tr2.state, script_exit("n1", 2, 1, "still failing", 5_000))
        .expect("over limit");
    assert_eq!(
        rw2.state.nodes[1].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        rw2.state.nodes[1].waiting_reason.as_deref(),
        Some("rework_limit_exceeded")
    );
}

#[test]
fn human_approve_and_rerun_handle_executable_and_approval_nodes() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let n1 = node_cfg("n1", WorkflowNodeType::Approval);
    let tr0 =
        initialize_run(init_input(13, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    let failed = handle_agent_session_ended(
        tr0.state,
        session_end("n0", Some(1), AgentSessionEndKind::TurnCompleted, 1_500),
    )
    .expect("fail n0");

    let rerun_n0 = apply_human_gate_decision(
        failed.state.clone(),
        rerun_gate("n0", Some("Submit")),
        2_000,
    )
    .expect("rerun failed");
    assert_eq!(
        rerun_n0.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(rerun_n0.state.nodes[0].attempt, 2);

    let approved =
        apply_human_gate_decision(failed.state, approve_gate("n0", Some("Manual ok")), 2_100)
            .expect("approve failed");
    assert_eq!(
        approved.state.nodes[0].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(
        approved.state.nodes[1].status,
        WorkflowRunNodeStatus::WaitingApproval
    );

    let rerun_app =
        apply_human_gate_decision(approved.state, rerun_gate("n1", Some("Redo n0")), 2_500)
            .expect("rerun approval");
    assert_eq!(
        rerun_app.state.nodes[1].status,
        WorkflowRunNodeStatus::Stale
    );
    assert_eq!(
        rerun_app.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(rerun_app.state.nodes[0].attempt, 2);

    let app_only = initialize_run(init_input(
        14,
        make_snapshot(
            vec![node_cfg("a0", WorkflowNodeType::Approval)],
            vec![],
            vec![],
        ),
    ))
    .expect("init");
    let err = apply_human_gate_decision(app_only.state, rerun_gate("a0", None), 2_600)
        .expect_err("order 0 not rerunnable");
    assert_eq!(err.reason, "workflowNodeNotRerunnable");
}

#[test]
fn human_reject_to_validates_in_flight_and_reopens_from_completed_review() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let n2 = node_cfg("n2", WorkflowNodeType::Approval);
    let tr0 = initialize_run(init_input(
        15,
        make_snapshot(vec![n0, n1, n2], vec![], vec![]),
    ))
    .expect("init");
    let tr1 = complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    let tr2 = submit_gate_result(
        tr1.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000),
    )
    .expect("n1");

    let self_reject = apply_human_gate_decision(tr2.state.clone(), reject_gate("n2", None), 3_100)
        .expect("parked node can reject_to self");
    assert_eq!(
        self_reject.state.run.status,
        WorkflowRunStatus::WaitingApproval
    );
    assert_eq!(self_reject.state.run.active_node_id.as_deref(), Some("n2"));
    assert_eq!(
        self_reject.state.nodes[2].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(self_reject.state.nodes[2].attempt, 2);

    let completed =
        apply_human_gate_decision(tr2.state, approve_gate("n2", None), 4_000).expect("complete");
    assert_eq!(completed.state.run.status, WorkflowRunStatus::Completed);
    assert!(completed
        .effects
        .contains(&EngineEffect::AdvanceIssueToReview {
            run_id: 15,
            issue_id: 200
        }));

    let mut state = completed.state;
    state.nodes[1].rework_count = 1;
    let reopened =
        apply_human_gate_decision(state, reject_gate("n0", Some("Review feedback")), 5_000)
            .expect("reject from review");
    assert_eq!(reopened.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(reopened.state.run.revision, 2);
    assert_eq!(reopened.state.run.finished_at, None);
    assert_eq!(reopened.state.nodes[1].rework_count, 0);
    assert_eq!(reopened.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(reopened.state.nodes[2].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(
        reopened.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert!(reopened
        .effects
        .contains(&EngineEffect::ReopenIssueToRunning {
            run_id: 15,
            issue_id: 200,
            revision: 2,
        }));
}

#[test]
fn cancel_run_cancels_active_work_and_rejects_terminal_runs() {
    let mut tr = initialize_run(init_input(
        16,
        make_snapshot(
            vec![node_cfg("n0", WorkflowNodeType::Script)],
            vec![],
            vec![],
        ),
    ))
    .expect("init");
    tr.state.nodes[0].session_id = Some(500);
    let cancelled = cancel_run(
        tr.state,
        CancelRunInput {
            reason: Some("Stop".into()),
            now_ms: 2_000,
        },
    )
    .expect("cancel");
    assert_eq!(cancelled.state.run.status, WorkflowRunStatus::Cancelled);
    assert_eq!(cancelled.state.run.finished_at, Some(2_000));
    assert!(cancelled.effects.contains(&EngineEffect::CancelActiveWork {
        run_id: 16,
        session_ids: vec![500],
        script_node_ids: vec!["n0".into()],
    }));
    let err = cancel_run(
        cancelled.state,
        CancelRunInput {
            reason: None,
            now_ms: 3_000,
        },
    )
    .expect_err("terminal");
    assert_eq!(err.kind, EngineErrorKind::Conflict);
}

#[test]
fn recover_runs_on_startup_preserves_interactive_waiting_failed_and_fails_running_agent_script() {
    let r_int = single_node_state(21, "i0", WorkflowNodeType::Interactive);
    let r_wait = single_node_state(22, "p0", WorkflowNodeType::Approval);
    let mut r_fail = single_node_state(23, "f0", WorkflowNodeType::Agent);
    r_fail.run.status = WorkflowRunStatus::Failed;
    r_fail.nodes[0].status = WorkflowRunNodeStatus::Failed;
    let r_agent = single_node_state(24, "a0", WorkflowNodeType::Agent);
    let r_script = single_node_state(25, "s0", WorkflowNodeType::Script);

    let plan = recover_runs_on_startup(vec![r_int, r_wait, r_fail, r_agent, r_script], 9_000);
    assert_eq!(plan.preserved_run_ids, vec![21, 22, 23]);
    assert_eq!(plan.updated_runs.len(), 2);
    for tr in &plan.updated_runs {
        assert_eq!(tr.state.run.status, WorkflowRunStatus::Failed);
        assert_eq!(tr.state.nodes[0].status, WorkflowRunNodeStatus::Failed);
        assert_eq!(
            tr.state.nodes[0].waiting_reason.as_deref(),
            Some("app_restarted")
        );
        assert!(tr
            .events
            .iter()
            .any(|e| e.event_type == WorkflowRunEventType::NodeFailed));
    }
}
