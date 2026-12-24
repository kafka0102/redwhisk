use rusqlite::params;

use super::telemetry_reentry_fixtures::{
    agent_env, decide, evs, finish_review_run, ns, rec_ms, row, run_tr, rw, sess, submit,
};
use crate::features::workflow::engine::effects::{EngineState, HumanGateAction};
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::features::workflow::engine::state_machine::apply_human_gate_decision;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{
    HumanGateAction as ApiHumanGateAction, WorkflowRunEventType, WorkflowRunNodeStatus,
    WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn assert_review_reason(
    gate: Option<&str>,
    sum: Option<&str>,
    user: Option<&str>,
    want: Option<&str>,
) {
    let (env, rid, _) = finish_review_run(gate, sum);
    decide(
        &env,
        rid,
        ApiHumanGateAction::RejectTo,
        None,
        Some("n0"),
        user,
    );
    let ev = evs(&env.conn, rid);
    let rw_evt = ev
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .unwrap();
    assert_eq!((rw_evt.node_id.as_deref(), rw_evt.attempt), (Some("n1"), 1));
    assert_eq!(rw_evt.payload.get("reason").and_then(|v| v.as_str()), want);
    let r = row(&env.conn, rid, "n1", 1);
    assert_eq!(
        (r.rework_triggered, r.rework_reason.as_deref(), r.outcome),
        (1, want, TelemetryOutcome::Rework)
    );
}

#[test]
fn review_human_reject_picks_last_executed_non_skipped_node_with_positive_attempt_and_records_rework_telemetry(
) {
    let (env, rid, s1) = finish_review_run(Some("old gate"), Some("old summary"));
    decide(
        &env,
        rid,
        ApiHumanGateAction::RejectTo,
        None,
        Some("n0"),
        Some("fix edge case"),
    );
    let ev = evs(&env.conn, rid);
    let rw_evt = ev
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .unwrap();
    assert_eq!((rw_evt.node_id.as_deref(), rw_evt.attempt), (Some("n1"), 1));
    let r = row(&env.conn, rid, "n1", 1);
    assert_eq!(
        (r.rework_triggered, r.rework_reason.as_deref(), r.outcome),
        (1, Some("fix edge case"), TelemetryOutcome::Rework)
    );
    assert_eq!(
        (r.session_id, r.processing_ms, r.token_input),
        (Some(s1), 3400, 250)
    );
}

#[test]
fn review_human_reject_empty_reason_falls_back_to_source_gate_reason() {
    assert_review_reason(
        Some("fallback gate reason"),
        Some("fallback sum"),
        Some("   "),
        Some("fallback gate reason"),
    );
}

#[test]
fn review_human_reject_empty_reason_and_gate_reason_falls_back_to_source_summary() {
    assert_review_reason(
        Some("   "),
        Some("fallback summary"),
        None,
        Some("fallback summary"),
    );
}

#[test]
fn review_human_reject_without_any_reason_keeps_none_and_still_writes_telemetry() {
    assert_review_reason(None, None, None, None);
}

#[test]
fn review_human_reject_falls_back_to_target_node_with_min_attempt_one_when_no_node_executed() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("n0", "C", WorkflowNodeType::Agent, Some(m)),
            make_node("n1", "S", WorkflowNodeType::Agent, Some(m)),
            make_node("n2", "P", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let mut d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    d.run.status = WorkflowRunStatus::Completed;
    d.nodes[0].status = WorkflowRunNodeStatus::Succeeded;
    d.nodes[0].attempt = 0;
    d.nodes[1].status = WorkflowRunNodeStatus::Skipped;
    d.nodes[1].attempt = 1;
    d.nodes[2].status = WorkflowRunNodeStatus::Pending;
    d.nodes[2].attempt = 0;
    let out = apply_human_gate_decision(
        EngineState {
            run: d.run,
            nodes: d.nodes,
        },
        HumanGateAction::RejectTo {
            target_node_id: "n0".into(),
            reason: None,
        },
        5000,
    )
    .unwrap();
    let rw_evt = out
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .unwrap();
    assert_eq!((rw_evt.node_id.as_deref(), rw_evt.attempt), (Some("n0"), 1));
}

#[test]
fn in_flight_human_reject_captures_source_fields_before_mark_nodes_stale_clears_them() {
    let env = setup_env_with_nodes(|m| {
        let mut n1 = make_node("n1", "Rev", WorkflowNodeType::Agent, Some(m));
        n1.reject_to_node_id = Some("n0".into());
        n1.max_reworks = 1;
        vec![make_node("n0", "C", WorkflowNodeType::Agent, Some(m)), n1]
    });
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let rid = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    submit(&sp, rid, "n0", 1, "pass", "a1");
    submit(&sp, rid, "n1", 1, "rework", "first rework");
    submit(&sp, rid, "n0", 2, "pass", "a2");
    let s1 = env.svc().get_workflow_run(rid).unwrap().nodes[1]
        .session_id
        .unwrap();
    sess(&env.conn, s1, 0, 42, 0, 0, 0);
    submit(&sp, rid, "n1", 2, "rework", "limit exceeded");
    let prev_row = row(&env.conn, rid, "n1", 2);
    let custom_start = prev_row.started_at;
    let custom_fin = prev_row.finished_at + 12_345;
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_reason='captured gate reason', started_at=?1, finished_at=?2 WHERE run_id=?3 AND node_id='n1'",
            params![custom_start, custom_fin, rid],
        )
        .unwrap();
    decide(
        &env,
        rid,
        ApiHumanGateAction::RejectTo,
        None,
        Some("n0"),
        None,
    );
    let ev = evs(&env.conn, rid);
    let gd = ev
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::GateDecided)
        .unwrap();
    let rw_evt = ev
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .unwrap();
    assert_eq!(
        (gd.node_id.as_deref(), gd.attempt, gd.rework_count),
        (Some("n1"), 2, 1)
    );
    assert_eq!(
        (
            rw_evt.node_id.as_deref(),
            rw_evt.attempt,
            rw_evt.rework_count
        ),
        (Some("n1"), 2, 1)
    );
    assert_eq!(
        (
            rw_evt.payload["reason"].as_str(),
            rw_evt.payload["sourceSessionId"].as_i64(),
            rw_evt.payload["sourceStartedAt"].as_i64(),
            rw_evt.payload["sourceFinishedAt"].as_i64()
        ),
        (
            Some("captured gate reason"),
            Some(s1),
            Some(custom_start),
            Some(custom_fin)
        )
    );
    let r = row(&env.conn, rid, "n1", 2);
    assert_eq!(
        (
            r.session_id,
            r.rework_triggered,
            r.rework_reason.as_deref(),
            r.outcome,
            r.started_at,
            r.finished_at,
            r.processing_ms
        ),
        (
            Some(s1),
            1,
            Some("captured gate reason"),
            TelemetryOutcome::Rework,
            custom_start,
            custom_fin,
            0
        )
    );
}

#[test]
fn approval_node_rework_with_no_session_records_zero_processing_ms() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("n0", "C", WorkflowNodeType::Agent, Some(m)),
            make_node("n1", "Ap", WorkflowNodeType::Approval, None),
        ]
    });
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let rid = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    submit(&sp, rid, "n0", 1, "pass", "done");
    let old = env.svc().get_workflow_run(rid).unwrap().nodes[1]
        .started_at
        .unwrap()
        - 3_600_000;
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET started_at=?1 WHERE run_id=?2 AND node_id='n1'",
            params![old, rid],
        )
        .unwrap();
    decide(
        &env,
        rid,
        ApiHumanGateAction::RejectTo,
        None,
        Some("n0"),
        Some("redo"),
    );
    let r = row(&env.conn, rid, "n1", 1);
    assert_eq!(
        (
            r.outcome,
            r.rework_triggered,
            r.rework_reason.as_deref(),
            r.session_id,
            r.processing_ms
        ),
        (TelemetryOutcome::Rework, 1, Some("redo"), None, 0)
    );
}

#[test]
fn record_attempt_telemetry_rework_without_session_records_zero_processing_ms() {
    let env = agent_env();
    let rid = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    assert_eq!(
        rec_ms(
            &env.conn,
            rid,
            "ap",
            1,
            None,
            TelemetryOutcome::Rework,
            1000,
            3_601_000
        )
        .processing_ms,
        0
    );
}

#[test]
fn collect_transition_telemetry_rework_wall_clock_and_session_isolation() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 0, 0, 0, 0, 0);
    let stale = ns(b, 1, WorkflowRunNodeStatus::Stale, None, Some(1000), None);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Failed,
            Some(sid),
            Some(1000),
            None,
        ),
        stale.clone(),
        vec![rw(&d.run, "n0", 1, "r", 5000)],
        5000,
    );
    assert_eq!(row(&env.conn, d.run.id, "n0", 1).processing_ms, 0);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Failed,
            Some(sid),
            Some(1000),
            Some(2500),
        ),
        stale,
        vec![rw(&d.run, "n0", 2, "r", 9000)],
        9000,
    );
    let r2 = row(&env.conn, d.run.id, "n0", 2);
    assert_eq!((r2.processing_ms, r2.finished_at), (1500, 2500));
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            3,
            WorkflowRunNodeStatus::Running,
            None,
            Some(1000),
            Some(2200),
        ),
        ns(
            b,
            4,
            WorkflowRunNodeStatus::Running,
            Some(sid),
            Some(2200),
            None,
        ),
        vec![rw(&d.run, "n0", 3, "a", 2200)],
        2200,
    );
    let r3 = row(&env.conn, d.run.id, "n0", 3);
    assert_eq!((r3.session_id, r3.processing_ms), (None, 0));
    assert!(
        super::collector::list_run_node_telemetry(&env.conn, d.run.id)
            .unwrap()
            .iter()
            .all(|r| !(r.node_id == "n0" && r.attempt == 4))
    );

    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            5,
            WorkflowRunNodeStatus::Running,
            Some(sid),
            Some(1000),
            Some(2600),
        ),
        ns(b, 5, WorkflowRunNodeStatus::Stale, None, Some(1000), None),
        vec![rw(&d.run, "n0", 5, "auto", 2600)],
        2600,
    );
    assert_eq!(row(&env.conn, d.run.id, "n0", 5).processing_ms, 1600);
}
