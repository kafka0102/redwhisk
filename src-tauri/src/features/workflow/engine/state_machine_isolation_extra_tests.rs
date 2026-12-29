use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowRunStatus};

use super::state_machine_test_fixtures::{
    complete_node, gate_input, init_input, make_snapshot, node_cfg, reject_gate, script_exit,
    session_end, single_node_state,
};
use super::*;

#[test]
fn submit_gate_result_rejects_non_agent_running_node() {
    let interactive = single_node_state(201, "i0", WorkflowNodeType::Interactive);
    let err = submit_gate_result(
        interactive,
        gate_input("i0", 1, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect_err("interactive node cannot accept gate result");
    assert_eq!(err.kind, EngineErrorKind::Validation);
    assert_eq!(err.reason, "workflowNodeNotAgent");
}

#[test]
fn handle_script_finished_rejects_non_running_run() {
    let script = single_node_state(202, "s0", WorkflowNodeType::Script);
    let cancelled = cancel_run(
        script,
        CancelRunInput {
            reason: Some("stop".into()),
            now_ms: 2_000,
        },
    )
    .expect("cancel")
    .state;
    assert_eq!(cancelled.nodes[0].status, WorkflowRunNodeStatus::Running);

    let err = handle_script_finished(cancelled, script_exit("s0", 1, 0, "ok", 3_000))
        .expect_err("cancelled run must reject script completion");
    assert_eq!(err.kind, EngineErrorKind::Conflict);
    assert_eq!(err.reason, "workflowInvalidRunState");
}

#[test]
fn cancel_run_excludes_succeeded_session_and_running_agent_from_script_ids() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let n2 = node_cfg("n2", WorkflowNodeType::Script);
    let mut tr0 = initialize_run(init_input(
        203,
        make_snapshot(vec![n0, n1, n2], vec![], vec![]),
    ))
    .expect("init");
    tr0.state.nodes[0].session_id = Some(400);

    let mut tr1 = submit_gate_result(
        tr0.state,
        gate_input("n0", 1, GateDecisionInput::Pass, "done", 2_000),
    )
    .expect("pass n0");
    assert_eq!(tr1.state.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    assert_eq!(tr1.state.nodes[0].session_id, Some(400));
    assert_eq!(tr1.state.nodes[1].status, WorkflowRunNodeStatus::Running);
    tr1.state.nodes[1].session_id = Some(401);

    let cancelled = cancel_run(
        tr1.state,
        CancelRunInput {
            reason: Some("abort".into()),
            now_ms: 5_000,
        },
    )
    .expect("cancel");
    assert_eq!(cancelled.state.nodes[0].finished_at, Some(2_000));
    assert_eq!(cancelled.state.nodes[1].finished_at, Some(5_000));
    assert_eq!(
        cancelled.effects,
        vec![EngineEffect::CancelActiveWork {
            run_id: 203,
            session_ids: vec![401],
            script_node_ids: vec![],
        }]
    );
}

#[test]
fn in_flight_reject_to_falls_back_when_active_node_missing_and_rejects_strict_downstream() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let n2 = node_cfg("n2", WorkflowNodeType::Agent);
    let tr0 = initialize_run(init_input(
        204,
        make_snapshot(vec![n0, n1, n2], vec![], vec![]),
    ))
    .expect("init");
    let tr1 = complete_interactive_node(tr0.state, complete_node("n0", None, 2_000)).expect("n0");
    let failed = handle_agent_session_ended(
        tr1.state,
        session_end("n1", Some(1), AgentSessionEndKind::TurnCompleted, 3_000),
    )
    .expect("n1 fail");
    assert_eq!(failed.state.run.status, WorkflowRunStatus::Failed);
    assert_eq!(failed.state.nodes[1].status, WorkflowRunNodeStatus::Failed);
    assert_eq!(failed.state.nodes[2].status, WorkflowRunNodeStatus::Pending);

    let downstream_err =
        apply_human_gate_decision(failed.state.clone(), reject_gate("n2", Some("bad")), 3_500)
            .expect_err("strict downstream target must fail");
    assert_eq!(downstream_err.kind, EngineErrorKind::Validation);
    assert_eq!(downstream_err.reason, "workflowRejectTargetInvalid");

    let mut without_active = failed.state;
    without_active.run.active_node_id = None;
    let fallback = apply_human_gate_decision(
        without_active.clone(),
        reject_gate("n0", Some("fallback")),
        4_000,
    )
    .expect("fallback finds parked n1");
    assert_eq!(fallback.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(fallback.state.run.active_node_id.as_deref(), Some("n0"));
    assert_eq!(
        fallback.state.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(fallback.state.nodes[0].attempt, 2);
    assert_eq!(fallback.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(fallback.state.nodes[2].status, WorkflowRunNodeStatus::Stale);

    without_active.nodes[1].status = WorkflowRunNodeStatus::Pending;
    let no_parked = apply_human_gate_decision(without_active, reject_gate("n0", None), 4_500)
        .expect_err("no parked node when active_node_id is None");
    assert_eq!(no_parked.kind, EngineErrorKind::Conflict);
    assert_eq!(no_parked.reason, "workflowGateNotPending");
}

#[test]
fn in_flight_reject_to_in_failed_state_allows_self_and_upstream_and_rejects_downstream_or_skipped()
{
    let mut skipped = node_cfg("n_skip", WorkflowNodeType::Interactive);
    skipped.optional = true;
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let n2 = node_cfg("n2", WorkflowNodeType::Agent);
    let tr0 = initialize_run(init_input(
        205,
        make_snapshot(vec![skipped, n1, n2], vec!["n_skip"], vec![]),
    ))
    .expect("init");
    let failed_n1 = handle_agent_session_ended(
        tr0.state,
        session_end("n1", Some(1), AgentSessionEndKind::TurnCompleted, 2_000),
    )
    .expect("n1 fail");
    assert_eq!(failed_n1.state.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        failed_n1.state.nodes[1].status,
        WorkflowRunNodeStatus::Failed
    );

    let self_retry = apply_human_gate_decision(
        failed_n1.state.clone(),
        reject_gate("n1", Some("retry")),
        2_500,
    )
    .expect("failed node 1 can reject_to self");
    assert_eq!(self_retry.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(self_retry.state.run.active_node_id.as_deref(), Some("n1"));
    assert_eq!(
        self_retry.state.nodes[1].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(self_retry.state.nodes[1].attempt, 2);

    let downstream_err =
        apply_human_gate_decision(failed_n1.state.clone(), reject_gate("n2", None), 2_600)
            .expect_err("failed node 1 cannot reject_to downstream node 2");
    assert_eq!(downstream_err.kind, EngineErrorKind::Validation);
    assert_eq!(downstream_err.reason, "workflowRejectTargetInvalid");

    let skipped_err =
        apply_human_gate_decision(failed_n1.state.clone(), reject_gate("n_skip", None), 2_700)
            .expect_err("cannot reject_to skipped node");
    assert_eq!(skipped_err.kind, EngineErrorKind::Validation);
    assert_eq!(skipped_err.reason, "workflowRejectTargetInvalid");

    let passed_n1 = submit_gate_result(
        self_retry.state,
        gate_input("n1", 2, GateDecisionInput::Pass, "ok", 3_000),
    )
    .expect("n1 pass");
    let failed_n2 = handle_agent_session_ended(
        passed_n1.state,
        session_end("n2", Some(1), AgentSessionEndKind::TurnCompleted, 3_500),
    )
    .expect("n2 fail");
    let upstream = apply_human_gate_decision(failed_n2.state, reject_gate("n1", None), 4_000)
        .expect("failed node 2 can reject_to upstream node 1");
    assert_eq!(upstream.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(upstream.state.run.active_node_id.as_deref(), Some("n1"));
    assert_eq!(
        upstream.state.nodes[1].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(upstream.state.nodes[1].attempt, 3);
    assert_eq!(upstream.state.nodes[2].status, WorkflowRunNodeStatus::Stale);
}
