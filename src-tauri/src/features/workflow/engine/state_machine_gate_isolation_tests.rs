use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowNodeType, WorkflowSnapshotAgentProfile};
use crate::types::workflow_run::{WorkflowNodeOverride, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::state_machine_test_fixtures::{
    approve_gate, complete_node, gate_input, init_input, make_snapshot, node_cfg, rerun_gate,
    rework_blocking, session_end, single_node_state,
};
use super::*;

#[test]
fn resolve_rerun_target_rejects_approval_with_only_downstream_or_preceding_approval() {
    let a0 = node_cfg("a0", WorkflowNodeType::Approval);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr_down =
        initialize_run(init_input(101, make_snapshot(vec![a0, n1], vec![], vec![]))).expect("init");
    let err_down = apply_human_gate_decision(tr_down.state, rerun_gate("a0", None), 2_000)
        .expect_err("must not pick downstream n1");
    assert_eq!(err_down.kind, EngineErrorKind::Validation);
    assert_eq!(err_down.reason, "workflowNodeNotRerunnable");

    let p0 = node_cfg("p0", WorkflowNodeType::Approval);
    let p1 = node_cfg("p1", WorkflowNodeType::Approval);
    let tr_p =
        initialize_run(init_input(102, make_snapshot(vec![p0, p1], vec![], vec![]))).expect("init");
    let approved_p0 =
        apply_human_gate_decision(tr_p.state, approve_gate("p0", None), 2_000).expect("approve p0");
    let err_prev_app = apply_human_gate_decision(approved_p0.state, rerun_gate("p1", None), 3_000)
        .expect_err("must skip upstream approval p0");
    assert_eq!(err_prev_app.reason, "workflowNodeNotRerunnable");

    let exec = node_cfg("n0", WorkflowNodeType::Interactive);
    let app1 = node_cfg("a1", WorkflowNodeType::Approval);
    let app2 = node_cfg("a2", WorkflowNodeType::Approval);
    let tr_chain = initialize_run(init_input(
        103,
        make_snapshot(vec![exec, app1, app2], vec![], vec![]),
    ))
    .expect("init");
    let tr_done =
        complete_interactive_node(tr_chain.state, complete_node("n0", None, 2_000)).expect("n0");
    let tr_app1 =
        apply_human_gate_decision(tr_done.state, approve_gate("a1", None), 3_000).expect("a1");
    let rerun = apply_human_gate_decision(tr_app1.state, rerun_gate("a2", None), 4_000)
        .expect("rerun skips a1 to n0");
    assert_eq!(rerun.state.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(rerun.state.nodes[1].status, WorkflowRunNodeStatus::Stale);
    assert_eq!(rerun.state.nodes[2].status, WorkflowRunNodeStatus::Stale);
    assert!(matches!(
        rerun.effects.as_slice(),
        [EngineEffect::LaunchNodeSession { node_id, .. }] if node_id == "n0"
    ));
}

#[test]
fn find_rework_target_rejects_self_and_downstream_targets() {
    let mut self_n0 = node_cfg("n0", WorkflowNodeType::Agent);
    self_n0.reject_to_node_id = Some("n0".into());
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr_self = initialize_run(init_input(
        104,
        make_snapshot(vec![self_n0, n1], vec![], vec![]),
    ))
    .expect("init");
    let res_self = submit_gate_result(
        tr_self.state,
        SubmitGateResultInput {
            blocking: rework_blocking("self"),
            ..gate_input("n0", 1, GateDecisionInput::Rework, "self", 2_000)
        },
    )
    .expect("escalates self target");
    assert_eq!(
        res_self.state.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        res_self.state.nodes[0].waiting_reason.as_deref(),
        Some("invalid_reject_target")
    );

    let mut down_n0 = node_cfg("n0", WorkflowNodeType::Agent);
    down_n0.reject_to_node_id = Some("n1".into());
    let down_n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr_down = initialize_run(init_input(
        105,
        make_snapshot(vec![down_n0, down_n1], vec![], vec![]),
    ))
    .expect("init");
    let res_down = submit_gate_result(
        tr_down.state,
        SubmitGateResultInput {
            blocking: rework_blocking("downstream"),
            ..gate_input("n0", 1, GateDecisionInput::Rework, "downstream", 2_000)
        },
    )
    .expect("escalates downstream target");
    assert_eq!(
        res_down.state.nodes[0].waiting_reason.as_deref(),
        Some("invalid_reject_target")
    );
    assert_eq!(res_down.state.nodes[0].rework_count, 0);
}

#[test]
fn resolve_member_and_profile_falls_back_through_model_chain_and_member_profile() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Agent);
    n0.team_member_id = Some(11);
    n0.model_override = None;
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.team_member_id = Some(11);
    n1.model_override = Some("cfg-model-11".into());
    let mut n2 = node_cfg("n2", WorkflowNodeType::Agent);
    n2.team_member_id = Some(11);
    n2.model_override = Some("cfg-model-11".into());

    let mut snap = make_snapshot(
        vec![n0, n1, n2],
        vec![],
        vec![
            WorkflowNodeOverride {
                node_id: "n0".into(),
                agent_profile_id: None,
                model: Some("   ".into()),
            },
            WorkflowNodeOverride {
                node_id: "n2".into(),
                agent_profile_id: Some(50),
                model: Some("override-model-50".into()),
            },
        ],
    );
    snap.execution.members[1].member.default_model = Some("member-11-model".into());

    let tr0 = initialize_run(init_input(106, snap)).expect("init");
    assert_eq!(
        tr0.state.nodes[0].agent_type_snapshot,
        Some(AgentType::Codex)
    );
    assert!(matches!(
        tr0.effects.as_slice(),
        [EngineEffect::LaunchNodeSession {
            agent_profile_id: Some(51),
            model: Some(m),
            ..
        }] if m == "member-11-model"
    ));

    let tr1 = submit_gate_result(
        tr0.state,
        gate_input("n0", 1, GateDecisionInput::Pass, "ok", 2_000),
    )
    .expect("pass n0");
    assert_eq!(
        tr1.state.nodes[1].agent_type_snapshot,
        Some(AgentType::Codex)
    );
    assert!(matches!(
        tr1.effects.as_slice(),
        [EngineEffect::LaunchNodeSession {
            agent_profile_id: Some(51),
            model: Some(m),
            ..
        }] if m == "cfg-model-11"
    ));

    let tr2 = submit_gate_result(
        tr1.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000),
    )
    .expect("pass n1");
    assert_eq!(
        tr2.state.nodes[2].agent_type_snapshot,
        Some(AgentType::Claude)
    );
    assert!(matches!(
        tr2.effects.as_slice(),
        [EngineEffect::LaunchNodeSession {
            agent_profile_id: Some(50),
            model: Some(m),
            ..
        }] if m == "override-model-50"
    ));
}

#[test]
fn rework_closes_source_session_exactly_once_without_duplicate_close() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let mut n2 = node_cfg("n2", WorkflowNodeType::Agent);
    n2.reject_to_node_id = Some("n0".into());
    let mut tr = initialize_run(init_input(
        114,
        make_snapshot(vec![n0, n1, n2], vec![], vec![]),
    ))
    .expect("init");
    tr = complete_interactive_node(tr.state, complete_node("n0", None, 2_000)).expect("n0");
    tr.state.nodes[1].session_id = Some(666);
    tr = submit_gate_result(
        tr.state,
        gate_input("n1", 1, GateDecisionInput::Pass, "ok", 2_500),
    )
    .expect("n1");
    assert_eq!(tr.state.nodes[1].status, WorkflowRunNodeStatus::Succeeded);
    tr.state.nodes[2].session_id = Some(777);

    let rw = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: rework_blocking("redo"),
            ..gate_input("n2", 1, GateDecisionInput::Rework, "redo", 3_000)
        },
    )
    .expect("rework");
    let closed_ids: Vec<i64> = rw
        .effects
        .iter()
        .filter_map(|e| match e {
            EngineEffect::CloseNodeSession { session_id, .. } => Some(*session_id),
            _ => None,
        })
        .collect();
    assert_eq!(closed_ids, vec![777]);
    assert!(!closed_ids.contains(&666));
}

#[test]
fn submit_gate_result_rejects_cancelled_run_even_when_node_is_running() {
    let running = single_node_state(115, "n0", WorkflowNodeType::Agent);
    let cancelled = cancel_run(
        running,
        CancelRunInput {
            reason: Some("stop".into()),
            now_ms: 2_000,
        },
    )
    .expect("cancel")
    .state;
    assert_eq!(cancelled.run.status, WorkflowRunStatus::Cancelled);
    assert_eq!(cancelled.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert!(cancelled.nodes[0].gate_result.is_none());

    let err = submit_gate_result(
        cancelled,
        gate_input("n0", 1, GateDecisionInput::Pass, "late", 3_000),
    )
    .expect_err("cancelled run must reject gate submission");
    assert_eq!(err.kind, EngineErrorKind::AlreadySubmitted);
    assert_eq!(err.reason, "alreadySubmitted");
}

#[test]
fn submit_gate_result_rejects_pending_node_in_running_run_with_matching_attempt() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr =
        initialize_run(init_input(116, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    assert_eq!(tr.state.run.status, WorkflowRunStatus::Running);
    assert_eq!(tr.state.nodes[1].status, WorkflowRunNodeStatus::Pending);
    assert_eq!(tr.state.nodes[1].attempt, 0);

    let err = submit_gate_result(
        tr.state,
        gate_input("n1", 0, GateDecisionInput::Pass, "early", 2_000),
    )
    .expect_err("pending node must reject gate submission");
    assert_eq!(err.kind, EngineErrorKind::AlreadySubmitted);
    assert_eq!(err.reason, "alreadySubmitted");
}

#[test]
fn handle_agent_session_ended_ignores_cancelled_run_with_running_node() {
    let running = single_node_state(117, "n0", WorkflowNodeType::Agent);
    let cancelled = cancel_run(
        running,
        CancelRunInput {
            reason: None,
            now_ms: 2_000,
        },
    )
    .expect("cancel")
    .state;
    assert_eq!(cancelled.nodes[0].status, WorkflowRunNodeStatus::Running);

    let noop = handle_agent_session_ended(
        cancelled.clone(),
        session_end(
            "n0",
            Some(1),
            AgentSessionEndKind::TurnFailed {
                message: Some("late".into()),
            },
            3_000,
        ),
    )
    .expect("cancelled run ignores session end");
    assert_eq!(noop.state, cancelled);
    assert!(noop.effects.is_empty());
    assert!(noop.events.is_empty());
}

#[test]
fn handle_agent_session_ended_ignores_pending_node_in_running_run() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let n1 = node_cfg("n1", WorkflowNodeType::Agent);
    let tr =
        initialize_run(init_input(118, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    assert_eq!(tr.state.nodes[1].status, WorkflowRunNodeStatus::Pending);

    let noop = handle_agent_session_ended(
        tr.state.clone(),
        session_end("n1", Some(0), AgentSessionEndKind::TurnCompleted, 2_000),
    )
    .expect("pending node ignores session end");
    assert_eq!(noop.state, tr.state);
    assert!(noop.effects.is_empty());
    assert!(noop.events.is_empty());
}

#[test]
fn resolve_member_and_profile_falls_back_to_member_agent_type_when_override_profile_missing() {
    let mut n0 = node_cfg("n0", WorkflowNodeType::Agent);
    n0.team_member_id = Some(10);
    let mut snap = make_snapshot(
        vec![n0],
        vec![],
        vec![WorkflowNodeOverride {
            node_id: "n0".into(),
            agent_profile_id: Some(999),
            model: None,
        }],
    );
    snap.execution.members[0].agent_profile = Some(WorkflowSnapshotAgentProfile {
        id: 10,
        name: "Member Claude".into(),
        agent_type: AgentType::Claude,
        command: "claude".into(),
        mode: "default".into(),
        dangerous: false,
        enabled: true,
    });

    let tr = initialize_run(init_input(119, snap)).expect("init");
    assert_eq!(
        tr.state.nodes[0].agent_type_snapshot,
        Some(AgentType::Claude)
    );
    assert!(matches!(
        tr.effects.as_slice(),
        [EngineEffect::LaunchNodeSession {
            team_member_id: Some(10),
            agent_profile_id: Some(999),
            ..
        }]
    ));
}
