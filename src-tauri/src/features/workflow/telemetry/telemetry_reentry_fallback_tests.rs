use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;

use super::collector::collect_initial_run_telemetry;
use super::telemetry_reentry_fixtures::{agent_env, ns, row, run_tr, rw, sess};
use super::tool_counter::ToolCallCounter;
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowWorkspaceMode};

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

#[test]
fn circuit_breaker_trip_timestamps_fallback_to_now_ms_and_preserve_existing_values() {
    let env_a = agent_env();
    let d_a = env_a.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    env_a
        .conn
        .execute(
            "UPDATE workflow_run_nodes SET started_at=NULL, finished_at=NULL WHERE run_id=?1 AND node_id='n0'",
            params![d_a.run.id],
        )
        .unwrap();
    let before = now_epoch_ms();
    env_a
        .svc()
        .persist_circuit_breaker_trip(
            &env_a.conn,
            &d_a.run,
            Some(1),
            2,
            "max_dispatch_rounds_exceeded",
            "1:2",
            6,
        )
        .unwrap();
    let after = now_epoch_ms();
    let r_a = row(&env_a.conn, d_a.run.id, "n0", 1);
    assert!(r_a.started_at >= before && r_a.started_at <= after);
    assert!(r_a.finished_at >= before && r_a.finished_at <= after);

    let env_b = agent_env();
    let d_b = env_b.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    env_b
        .conn
        .execute(
            "UPDATE workflow_run_nodes SET started_at=?1, finished_at=?2 WHERE run_id=?3 AND node_id='n0'",
            params![1_700_000_001_000_i64, 1_700_000_005_000_i64, d_b.run.id],
        )
        .unwrap();
    env_b
        .svc()
        .persist_circuit_breaker_trip(
            &env_b.conn,
            &d_b.run,
            Some(1),
            2,
            "max_dispatch_rounds_exceeded",
            "1:2",
            6,
        )
        .unwrap();
    let r_b = row(&env_b.conn, d_b.run.id, "n0", 1);
    assert_eq!(
        (r_b.started_at, r_b.finished_at),
        (1_700_000_001_000, 1_700_000_005_000)
    );
}

#[test]
fn collect_initial_run_telemetry_timestamps_fallback_and_preserve() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("n0", "Ap", WorkflowNodeType::Approval, None),
            make_node("n1", "Code", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let mut d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    env.conn
        .execute(
            "DELETE FROM workflow_run_node_telemetry WHERE run_id=?1",
            params![d.run.id],
        )
        .unwrap();
    d.nodes[0] = ns(
        &d.nodes[0],
        1,
        WorkflowRunNodeStatus::WaitingApproval,
        None,
        None,
        None,
    );
    d.nodes[1] = ns(
        &d.nodes[1],
        1,
        WorkflowRunNodeStatus::Failed,
        None,
        Some(1200),
        Some(2600),
    );
    collect_initial_run_telemetry(&env.conn, &ToolCallCounter::new(), &d, 9500);
    let r0 = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r0.outcome, r0.started_at, r0.finished_at),
        (TelemetryOutcome::WaitingApproval, 9500, 9500)
    );
    let r1 = row(&env.conn, d.run.id, "n1", 1);
    assert_eq!(
        (r1.outcome, r1.started_at, r1.finished_at),
        (TelemetryOutcome::Failed, 1200, 2600)
    );
}

#[test]
fn rework_started_at_falls_back_to_now_ms_when_prev_started_at_is_none() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let b = &d.nodes[0];
    run_tr(
        &env.conn,
        &d.run,
        ns(b, 1, WorkflowRunNodeStatus::Running, None, None, Some(2200)),
        ns(b, 1, WorkflowRunNodeStatus::Stale, None, Some(1234), None),
        vec![rw(&d.run, "n0", 1, "no-start", 8100)],
        8100,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.started_at, r.finished_at),
        (TelemetryOutcome::Rework, 8100, 2200)
    );
}

#[test]
fn single_transition_increment_attempt_timestamps_fallback_to_now_ms_and_preserve() {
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
            WorkflowRunNodeStatus::WaitingApproval,
            None,
            None,
            None,
        ),
        Vec::new(),
        7500,
    );
    let r1 = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r1.outcome, r1.started_at, r1.finished_at),
        (TelemetryOutcome::WaitingApproval, 7500, 7500)
    );

    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Stale,
            None,
            Some(100),
            Some(200),
        ),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Failed,
            None,
            Some(3100),
            Some(4900),
        ),
        Vec::new(),
        7500,
    );
    let r2 = row(&env.conn, d.run.id, "n0", 2);
    assert_eq!(
        (r2.outcome, r2.started_at, r2.finished_at),
        (TelemetryOutcome::Failed, 3100, 4900)
    );

    run_tr(
        &env.conn,
        &d.run,
        ns(b, 2, WorkflowRunNodeStatus::Stale, None, None, None),
        ns(b, 3, WorkflowRunNodeStatus::Failed, None, None, None),
        Vec::new(),
        7600,
    );
    let r3 = row(&env.conn, d.run.id, "n0", 3);
    assert_eq!(
        (r3.outcome, r3.started_at, r3.finished_at),
        (TelemetryOutcome::Failed, 7600, 7600)
    );
}

#[test]
fn human_approve_uses_next_node_session_id_when_prev_missing_and_reverse_lookup_empty() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 555, 66, 0, 0, 0);
    env.conn
        .execute(
            "UPDATE agent_sessions SET workflow_run_node_id=NULL WHERE id=?1",
            params![sid],
        )
        .unwrap();
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::WaitingApproval,
            None,
            Some(1000),
            None,
        ),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Succeeded,
            Some(sid),
            Some(1000),
            Some(5000),
        ),
        Vec::new(),
        5000,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.session_id, r.processing_ms, r.token_input),
        (TelemetryOutcome::Succeeded, Some(sid), 555, 66)
    );
}

#[test]
fn single_transition_increment_attempt_failed_allows_wall_clock_fallback() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 0, 44, 0, 0, 0);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Stale,
            None,
            Some(500),
            Some(900),
        ),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Failed,
            Some(sid),
            Some(1000),
            Some(3700),
        ),
        Vec::new(),
        9000,
    );
    let r = row(&env.conn, d.run.id, "n0", 2);
    assert_eq!(
        (r.outcome, r.session_id, r.processing_ms, r.token_input),
        (TelemetryOutcome::Failed, Some(sid), 2700, 44)
    );
}
