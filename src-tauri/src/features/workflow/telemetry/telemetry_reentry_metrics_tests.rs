use rusqlite::params;

use super::collector::list_run_node_telemetry;
use super::telemetry_reentry_fixtures::{
    agent_env, decide, invalid_sub_env, ns, parked, rec_ms, row, run_tr, rw, sess,
};
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{
    HumanGateAction as ApiHumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn collect_transition_telemetry_records_single_transition_waiting_approval_and_reentry() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("n0", "Ap", WorkflowNodeType::Approval, None),
            make_node("n1", "Ot", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let b = &d.nodes[0];
    run_tr(
        &env.conn,
        &d.run,
        ns(b, 0, WorkflowRunNodeStatus::Pending, None, None, None),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::WaitingApproval,
            None,
            Some(2000),
            None,
        ),
        Vec::new(),
        5000,
    );
    let r1 = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r1.outcome, r1.processing_ms),
        (TelemetryOutcome::WaitingApproval, 0)
    );
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Succeeded,
            Some(999),
            Some(1000),
            Some(2000),
        ),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::WaitingApproval,
            None,
            Some(6000),
            None,
        ),
        vec![rw(&d.run, "n0", 1, "re", 6000)],
        6000,
    );
    let (rw1, w2) = (
        row(&env.conn, d.run.id, "n0", 1),
        row(&env.conn, d.run.id, "n0", 2),
    );
    assert_eq!(
        (rw1.outcome, rw1.rework_triggered),
        (TelemetryOutcome::Rework, 1)
    );
    assert_eq!(
        (w2.outcome, w2.session_id, w2.started_at, w2.processing_ms),
        (TelemetryOutcome::WaitingApproval, None, 6000, 0)
    );
}

#[test]
fn collect_transition_telemetry_records_single_transition_failed_when_attempt_increments() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let b = &d.nodes[0];
    run_tr(
        &env.conn,
        &d.run,
        ns(b, 0, WorkflowRunNodeStatus::Pending, None, None, None),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Failed,
            None,
            Some(3000),
            Some(3000),
        ),
        Vec::new(),
        3000,
    );
    assert_eq!(
        row(&env.conn, d.run.id, "n0", 1).outcome,
        TelemetryOutcome::Failed
    );
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Stale,
            Some(888),
            Some(1000),
            None,
        ),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Failed,
            None,
            Some(4000),
            Some(4000),
        ),
        Vec::new(),
        4000,
    );
    let r2 = row(&env.conn, d.run.id, "n0", 2);
    assert_eq!(
        (r2.outcome, r2.session_id, r2.started_at),
        (TelemetryOutcome::Failed, None, 4000)
    );
}

#[test]
fn start_workflow_run_initial_approval_node_records_waiting_approval_telemetry() {
    let env =
        setup_env_with_nodes(|_| vec![make_node("n0", "InitAp", WorkflowNodeType::Approval, None)]);
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    assert_eq!(d.run.status, WorkflowRunStatus::WaitingApproval);
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.processing_ms),
        (TelemetryOutcome::WaitingApproval, 0)
    );
}

#[test]
fn start_workflow_run_initial_invalid_subworkflow_records_failed_telemetry() {
    let env = invalid_sub_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    assert_eq!(d.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        row(&env.conn, d.run.id, "n0", 1).outcome,
        TelemetryOutcome::Failed
    );
}

#[test]
fn persist_circuit_breaker_trip_records_waiting_approval_telemetry() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = d.nodes[0].session_id.unwrap();
    let ev = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "cb1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "cargo test".into(),
                output: None,
                exit_code: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: None,
        seq: 1,
        timestamp: 100,
    };
    env.broadcaster.emit_stream_event(1, sid, ev);
    sess(&env.conn, sid, 2222, 333, 0, 0, 0);
    env.svc()
        .persist_circuit_breaker_trip(
            &env.conn,
            &d.run,
            Some(1),
            2,
            "max_dispatch_rounds_exceeded",
            "1:2",
            6,
        )
        .unwrap();
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (
            r.outcome,
            r.session_id,
            r.processing_ms,
            r.token_input,
            r.tool_calls_total
        ),
        (TelemetryOutcome::WaitingApproval, Some(sid), 2222, 333, 1)
    );
}

#[test]
fn persist_circuit_breaker_trip_skips_telemetry_when_attempt_is_zero() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET attempt=0, status='pending', session_id=NULL WHERE run_id=?1 AND node_id='n0'",
            params![d.run.id],
        )
        .unwrap();
    env.svc()
        .persist_circuit_breaker_trip(
            &env.conn,
            &d.run,
            Some(1),
            2,
            "max_dispatch_rounds_exceeded",
            "1:2",
            6,
        )
        .unwrap();
    assert!(list_run_node_telemetry(&env.conn, d.run.id)
        .unwrap()
        .is_empty());
}

#[test]
fn record_attempt_telemetry_falls_back_to_wall_clock_for_zero_ms_session_on_non_waiting_outcomes() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = d.nodes[0].session_id.unwrap();
    sess(&env.conn, sid, 0, 55, 0, 0, 0);
    for (att, out) in [
        (1, TelemetryOutcome::Succeeded),
        (2, TelemetryOutcome::Failed),
        (3, TelemetryOutcome::Rework),
    ] {
        let r = rec_ms(&env.conn, d.run.id, "n0", att, Some(sid), out, 1000, 4500);
        assert_eq!((r.processing_ms, r.token_input), (3500, 55));
    }
}

#[test]
fn record_attempt_telemetry_keeps_zero_or_session_ms_across_waiting_and_timestamp_guards() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = d.nodes[0].session_id.unwrap();
    sess(&env.conn, sid, 0, 0, 0, 0, 0);
    for (att, out, s, e) in [
        (1, TelemetryOutcome::WaitingApproval, 1000, 4500),
        (2, TelemetryOutcome::Skipped, 1000, 4500),
        (3, TelemetryOutcome::Succeeded, 0, 4500),
        (4, TelemetryOutcome::Succeeded, 5000, 4500),
    ] {
        assert_eq!(
            rec_ms(&env.conn, d.run.id, "n0", att, Some(sid), out, s, e).processing_ms,
            0
        );
    }
    sess(&env.conn, sid, 1200, 0, 0, 0, 0);
    assert_eq!(
        rec_ms(
            &env.conn,
            d.run.id,
            "n0",
            5,
            Some(sid),
            TelemetryOutcome::Succeeded,
            1000,
            9999
        )
        .processing_ms,
        1200
    );
}

#[test]
fn human_approve_from_waiting_approval_and_failed_backfills_session_without_wait_wall_clock() {
    for (rst, nst) in [
        (
            WorkflowRunStatus::WaitingApproval,
            WorkflowRunNodeStatus::WaitingApproval,
        ),
        (WorkflowRunStatus::Failed, WorkflowRunNodeStatus::Failed),
    ] {
        let (env, rid, sid) = parked(rst, nst, 4321, 100, 50, 10, 0, true);
        decide(
            &env,
            rid,
            ApiHumanGateAction::Approve,
            Some("n0"),
            None,
            Some("ok"),
        );
        let r = row(&env.conn, rid, "n0", 1);
        assert_eq!(
            (
                r.outcome,
                r.session_id,
                r.processing_ms,
                r.token_input,
                r.token_output,
                r.token_cache
            ),
            (TelemetryOutcome::Succeeded, Some(sid), 4321, 100, 50, 10)
        );
    }
}

#[test]
fn human_approve_with_zero_ms_session_or_missing_session_does_not_charge_wait_wall_clock() {
    let (ea, ra, sa) = parked(
        WorkflowRunStatus::WaitingApproval,
        WorkflowRunNodeStatus::WaitingApproval,
        0,
        77,
        0,
        0,
        0,
        true,
    );
    decide(&ea, ra, ApiHumanGateAction::Approve, Some("n0"), None, None);
    let r_a = row(&ea.conn, ra, "n0", 1);
    assert_eq!(
        (r_a.session_id, r_a.token_input, r_a.processing_ms),
        (Some(sa), 77, 0)
    );

    let eb = invalid_sub_env();
    let db = eb.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let old = db.nodes[0].started_at.unwrap() - 7_200_000;
    eb.conn
        .execute(
            "UPDATE workflow_run_nodes SET started_at=?1 WHERE run_id=?2 AND node_id='n0'",
            params![old, db.run.id],
        )
        .unwrap();
    decide(
        &eb,
        db.run.id,
        ApiHumanGateAction::Approve,
        Some("n0"),
        None,
        Some("override"),
    );
    let r_b = row(&eb.conn, db.run.id, "n0", 1);
    assert_eq!((r_b.session_id, r_b.processing_ms), (None, 0));

    let (ec, rc, sc) = parked(
        WorkflowRunStatus::WaitingApproval,
        WorkflowRunNodeStatus::WaitingApproval,
        0,
        0,
        0,
        0,
        0,
        false,
    );
    decide(&ec, rc, ApiHumanGateAction::Approve, Some("n0"), None, None);
    let r_c = row(&ec.conn, rc, "n0", 1);
    assert_eq!((r_c.session_id, r_c.processing_ms), (Some(sc), 0));
}

#[test]
fn human_approve_ignores_soft_deleted_session_during_reverse_lookup() {
    let (env, rid, _) = parked(
        WorkflowRunStatus::WaitingApproval,
        WorkflowRunNodeStatus::WaitingApproval,
        9999,
        0,
        0,
        0,
        1,
        true,
    );
    decide(
        &env,
        rid,
        ApiHumanGateAction::Approve,
        Some("n0"),
        None,
        None,
    );
    let r = row(&env.conn, rid, "n0", 1);
    assert_eq!((r.session_id, r.processing_ms), (None, 0));
}
