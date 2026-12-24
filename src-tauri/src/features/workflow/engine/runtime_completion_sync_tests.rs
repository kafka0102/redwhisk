use rusqlite::params;

use super::super::runtime_events::RecordedWorkflowEvent;
use super::super::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::features::workflow::gate_mcp::protocol::{
    GateMcpMode, GateSubmissionOutcome, GateSubmissionPayload,
};
use crate::features::workflow::gate_mcp::socket::{GateSocketAction, GateSocketRequest};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn issue_status_in_db(conn: &rusqlite::Connection, issue_id: i64) -> String {
    conn.query_row(
        "SELECT status FROM issues WHERE id = ?1",
        params![issue_id],
        |row| row.get(0),
    )
    .expect("query issue status")
}

fn submit_pass_outcome(
    env: &super::super::runtime_test_fixtures::TestRuntimeEnv,
    run_id: i64,
    node_id: &str,
    attempt: i64,
) -> GateSubmissionOutcome {
    env.svc().handle_gate_socket_request(GateSocketRequest {
        token: "test-gate-token".to_string(),
        mode: GateMcpMode::Node,
        run_id,
        node_id: node_id.to_string(),
        attempt,
        member_id: None,
        action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
            decision: "pass".to_string(),
            summary: "done".to_string(),
            action_required: None,
            artifacts: Vec::new(),
            findings: Vec::new(),
            blocking: Vec::new(),
        }),
    })
}

fn submit_pass(
    env: &super::super::runtime_test_fixtures::TestRuntimeEnv,
    run_id: i64,
    node_id: &str,
    attempt: i64,
) {
    let outcome = submit_pass_outcome(env, run_id, node_id, attempt);
    assert!(
        outcome.accepted,
        "submit pass failed: {:?}",
        outcome.message
    );
}

#[test]
fn submit_gate_result_pass_emits_issue_status_changed_before_session_closed_and_run_completed() {
    let env =
        setup_env_with_nodes(|m| vec![make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m))]);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = started.nodes[0].session_id.expect("agent session id");
    let initial_prompt = started
        .initial_prompt
        .as_deref()
        .expect("started run initial_prompt");
    let prompt_snapshot: String = env
        .conn
        .query_row(
            "SELECT prompt_snapshot FROM agent_sessions WHERE id = ?1",
            params![sid],
            |row| row.get(0),
        )
        .expect("query prompt_snapshot");
    assert!(
        prompt_snapshot.starts_with(initial_prompt),
        "build_node_prompt must reuse format_initial_issue_prompt"
    );
    assert_eq!(issue_status_in_db(&env.conn, 10), "running");
    let _ = env.runtime.take_recorded_events();

    submit_pass(&env, started.run.id, "dev", 1);

    assert_eq!(issue_status_in_db(&env.conn, 10), "review");
    let recorded = env.runtime.take_recorded_events();
    let idx_issue_status = recorded.iter().position(|ev| {
        matches!(
            ev,
            RecordedWorkflowEvent::SessionListChanged {
                project_id: 1,
                session_id: Some(s),
                reason: "issue_status_changed",
            } if *s == sid
        )
    });
    let idx_session_closed = recorded.iter().position(|ev| {
        matches!(
            ev,
            RecordedWorkflowEvent::SessionListChanged {
                project_id: 1,
                session_id: Some(s),
                reason: "session_closed",
            } if *s == sid
        )
    });
    let idx_run_completed = recorded.iter().position(|ev| {
        matches!(
            ev,
            RecordedWorkflowEvent::RunUpdated(ev)
                if ev.run_id == started.run.id && ev.status == WorkflowRunStatus::Completed
        )
    });
    let idx_issue_status = idx_issue_status.expect("must emit issue_status_changed");
    let idx_session_closed = idx_session_closed.expect("must emit session_closed");
    let idx_run_completed = idx_run_completed.expect("must emit RunUpdated(Completed)");
    assert!(
        idx_issue_status < idx_session_closed,
        "issue_status_changed ({idx_issue_status}) must precede session_closed ({idx_session_closed})"
    );
    assert!(
        idx_issue_status < idx_run_completed,
        "issue_status_changed ({idx_issue_status}) must precede RunUpdated(Completed) ({idx_run_completed})"
    );
}

#[test]
fn approval_final_node_approve_emits_issue_status_changed_before_run_completed() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m)),
            make_node("approve", "Approve", WorkflowNodeType::Approval, Some(m)),
        ]
    });
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let anchor_sid = started.nodes[0].session_id.expect("anchor session id");
    submit_pass(&env, started.run.id, "dev", 1);
    let _ = env.runtime.take_recorded_events();

    let completed = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: started.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("approve".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("approve final node");
    assert_eq!(completed.run.status, WorkflowRunStatus::Completed);
    assert_eq!(issue_status_in_db(&env.conn, 10), "review");

    let recorded = env.runtime.take_recorded_events();
    let idx_issue_status = recorded
        .iter()
        .position(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::SessionListChanged {
                    project_id: 1,
                    session_id: Some(s),
                    reason: "issue_status_changed",
                } if *s == anchor_sid
            )
        })
        .expect("approval completion must emit issue_status_changed");
    let idx_run_completed = recorded
        .iter()
        .position(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::RunUpdated(ev)
                    if ev.run_id == started.run.id && ev.status == WorkflowRunStatus::Completed
            )
        })
        .expect("must emit RunUpdated(Completed)");
    assert!(
        idx_issue_status < idx_run_completed,
        "issue_status_changed ({idx_issue_status}) must precede RunUpdated(Completed) ({idx_run_completed})"
    );
}

#[test]
fn reject_to_reopen_emits_issue_status_changed_before_run_running() {
    let env = setup_env_with_nodes(|m| {
        vec![
            make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m)),
            make_node("approve", "Approve", WorkflowNodeType::Approval, Some(m)),
        ]
    });
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let anchor_sid = started.nodes[0].session_id.expect("anchor session id");
    submit_pass(&env, started.run.id, "dev", 1);
    env.svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: started.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("approve".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("approve");
    assert_eq!(issue_status_in_db(&env.conn, 10), "review");
    let _ = env.runtime.take_recorded_events();

    let reopened = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: started.run.id,
            action: HumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("dev".to_string()),
            reason: Some("need changes".to_string()),
        })
        .expect("reject_to reopen");
    assert_eq!(reopened.run.status, WorkflowRunStatus::Running);
    assert_eq!(issue_status_in_db(&env.conn, 10), "running");

    let recorded = env.runtime.take_recorded_events();
    let idx_issue_status = recorded
        .iter()
        .position(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::SessionListChanged {
                    project_id: 1,
                    session_id: Some(s),
                    reason: "issue_status_changed",
                } if *s == anchor_sid
            )
        })
        .expect("reopen must emit issue_status_changed");
    let idx_run_running = recorded
        .iter()
        .position(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::RunUpdated(ev)
                    if ev.run_id == started.run.id && ev.status == WorkflowRunStatus::Running
            )
        })
        .expect("must emit RunUpdated(Running)");
    assert!(
        idx_issue_status < idx_run_running,
        "issue_status_changed ({idx_issue_status}) must precede RunUpdated(Running) ({idx_run_running})"
    );
}

#[test]
fn apply_issue_status_effects_failure_still_closes_session_and_emits_run_completed() {
    let env =
        setup_env_with_nodes(|m| vec![make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m))]);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = started.nodes[0].session_id.expect("agent session id");
    env.conn
        .execute("UPDATE issues SET status = 'completed' WHERE id = 10", [])
        .expect("force terminal issue status");
    let _ = env.runtime.take_recorded_events();

    let outcome = submit_pass_outcome(&env, started.run.id, "dev", 1);
    assert!(
        !outcome.accepted,
        "completed issue must reject transition to review"
    );
    assert_eq!(
        outcome.error_code.as_deref(),
        Some("completedCanOnlyReturnToBacklog")
    );
    assert_eq!(issue_status_in_db(&env.conn, 10), "completed");

    let recorded = env.runtime.take_recorded_events();
    assert!(
        !recorded.iter().any(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::SessionListChanged {
                    reason: "issue_status_changed",
                    ..
                }
            )
        }),
        "failed issue status effect must not emit issue_status_changed: {recorded:?}"
    );
    assert!(
        recorded.iter().any(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::SessionListChanged {
                    project_id: 1,
                    session_id: Some(s),
                    reason: "session_closed",
                } if *s == sid
            )
        }),
        "committed session close must still run shutdown_closed_sessions: {recorded:?}"
    );
    assert!(
        recorded.iter().any(|ev| {
            matches!(
                ev,
                RecordedWorkflowEvent::RunUpdated(ev)
                    if ev.run_id == started.run.id && ev.status == WorkflowRunStatus::Completed
            )
        }),
        "committed transition must still emit RunUpdated(Completed): {recorded:?}"
    );
}
