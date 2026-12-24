use super::collector::list_run_node_telemetry;
use super::telemetry_reentry_fixtures::{agent_env, ns, row, run_tr, rw, sess};
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowWorkspaceMode};

#[test]
fn rework_finished_at_falls_back_to_next_node_when_same_attempt() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let b = &d.nodes[0];
    run_tr(
        &env.conn,
        &d.run,
        ns(b, 1, WorkflowRunNodeStatus::Running, None, Some(1000), None),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Stale,
            None,
            Some(1000),
            Some(4321),
        ),
        vec![rw(&d.run, "n0", 1, "same-att", 9000)],
        9000,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.rework_triggered, r.finished_at),
        (TelemetryOutcome::Rework, 1, 4321)
    );
}

#[test]
fn rework_finished_at_does_not_leak_next_node_finished_at_across_attempts() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let b = &d.nodes[0];
    run_tr(
        &env.conn,
        &d.run,
        ns(b, 1, WorkflowRunNodeStatus::Running, None, Some(1000), None),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Running,
            None,
            Some(5000),
            Some(7777),
        ),
        vec![rw(&d.run, "n0", 1, "cross-att", 9000)],
        9000,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.rework_triggered, r.finished_at),
        (TelemetryOutcome::Rework, 1, 9000)
    );
}

#[test]
fn collect_transition_telemetry_running_to_succeeded_and_failed_allow_wall_clock_fallback() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 0, 0, 0, 0, 0);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Running,
            Some(sid),
            Some(1000),
            None,
        ),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Succeeded,
            Some(sid),
            Some(1000),
            Some(3800),
        ),
        Vec::new(),
        9000,
    );
    let r1 = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r1.outcome, r1.session_id, r1.processing_ms),
        (TelemetryOutcome::Succeeded, Some(sid), 2800)
    );

    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Running,
            Some(sid),
            Some(2000),
            None,
        ),
        ns(
            b,
            2,
            WorkflowRunNodeStatus::Failed,
            Some(sid),
            Some(2000),
            Some(4500),
        ),
        Vec::new(),
        9000,
    );
    let r2 = row(&env.conn, d.run.id, "n0", 2);
    assert_eq!(
        (r2.outcome, r2.session_id, r2.processing_ms),
        (TelemetryOutcome::Failed, Some(sid), 2500)
    );
}

#[test]
fn rework_session_id_falls_back_to_next_node_when_same_attempt() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 0, 88, 0, 0, 0);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Running,
            None,
            Some(1000),
            Some(2500),
        ),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Stale,
            Some(sid),
            Some(1000),
            Some(2500),
        ),
        vec![rw(&d.run, "n0", 1, "same-att-sid", 2500)],
        2500,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.rework_triggered, r.session_id, r.token_input),
        (TelemetryOutcome::Rework, 1, Some(sid), 88)
    );
}

#[test]
fn rework_from_running_with_none_finished_at_allows_wall_clock_fallback() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    sess(&env.conn, sid, 0, 0, 0, 0, 0);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Running,
            Some(sid),
            Some(1000),
            None,
        ),
        ns(b, 1, WorkflowRunNodeStatus::Stale, None, Some(1000), None),
        vec![rw(&d.run, "n0", 1, "running-no-fin", 6400)],
        6400,
    );
    let r = row(&env.conn, d.run.id, "n0", 1);
    assert_eq!(
        (r.outcome, r.session_id, r.finished_at, r.processing_ms),
        (TelemetryOutcome::Rework, Some(sid), 6400, 5400)
    );
}

#[test]
fn human_approve_guard_rejects_attempt_mismatch() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    for (att, prev_status) in [
        (1, WorkflowRunNodeStatus::WaitingApproval),
        (3, WorkflowRunNodeStatus::Failed),
    ] {
        run_tr(
            &env.conn,
            &d.run,
            ns(b, att, prev_status, Some(sid), Some(1000), None),
            ns(
                b,
                att + 1,
                WorkflowRunNodeStatus::Succeeded,
                Some(sid),
                Some(2000),
                Some(3000),
            ),
            Vec::new(),
            4000,
        );
    }
    assert!(list_run_node_telemetry(&env.conn, d.run.id)
        .unwrap()
        .is_empty());
}

#[test]
fn human_approve_guard_rejects_non_succeeded_next_status() {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let (sid, b) = (d.nodes[0].session_id.unwrap(), &d.nodes[0]);
    run_tr(
        &env.conn,
        &d.run,
        ns(
            b,
            1,
            WorkflowRunNodeStatus::WaitingApproval,
            Some(sid),
            Some(1000),
            None,
        ),
        ns(
            b,
            1,
            WorkflowRunNodeStatus::Failed,
            Some(sid),
            Some(1000),
            Some(3000),
        ),
        Vec::new(),
        4000,
    );
    assert!(list_run_node_telemetry(&env.conn, d.run.id)
        .unwrap()
        .is_empty());
}
