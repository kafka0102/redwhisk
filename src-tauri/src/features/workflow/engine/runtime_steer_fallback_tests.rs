use rusqlite::params;

use super::runtime_steer_tests::{
    assert_validation_err, setup_profile, steer_input, steer_workflow_run_node_in_env,
    RecordingHandle,
};
use super::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::agent::session_handle::AgentSessionError;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowSteerDeliveryMode, WorkflowWorkspaceMode};

#[test]
fn steer_workflow_run_node_interactive_native_and_fallback_to_sent() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    setup_profile(&env, 19, "codex", "json");
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = run.nodes[0].session_id.expect("interactive session");

    let handle_ok = RecordingHandle::new(Ok(()));
    env.agent_registry.register(1, sid, handle_ok.clone());
    let resp0 = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "steered"))
        .expect("interactive native steer succeeds");
    assert_eq!(resp0.delivery_mode, WorkflowSteerDeliveryMode::Steered);
    assert_eq!(handle_ok.steered_count(), 1);
    assert_eq!(handle_ok.sent_count(), 0);

    let handle_fb = RecordingHandle::new(Err(AgentSessionError::NoSteerableTurn));
    env.agent_registry.register(1, sid, handle_fb.clone());
    let resp1 = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "continue"))
        .expect("interactive noSteerableTurn falls back to sent");
    assert_eq!(resp1.delivery_mode, WorkflowSteerDeliveryMode::Sent);
    assert_eq!(resp1.event.payload["deliveryMode"], "sent");
    assert_eq!(handle_fb.steered_count(), 1);
    assert_eq!(handle_fb.sent_count(), 1);

    let handle_rej = RecordingHandle::new(Err(AgentSessionError::SteerRejected("rejected".into())));
    env.agent_registry.register(1, sid, handle_rej.clone());
    let err = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "bad"))
        .expect_err("SteerRejected must not fallback");
    assert_eq!(err.reason.as_deref(), Some("turnSteerRejected"));
    assert_eq!(handle_rej.sent_count(), 0);
}

#[test]
fn steer_workflow_run_node_interactive_non_native_busy_idle_and_missing_handle() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    setup_profile(&env, 21, "claude", "json");
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = run.nodes[0].session_id.expect("interactive session");

    // Unregistered handle with is_turn_running=1 hits require_structured_handle (compound gate isolation)
    env.agent_registry.unregister(sid);
    env.conn
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = ?1",
            params![sid],
        )
        .unwrap();
    let e_unreg = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "no handle"))
        .expect_err("missing live handle returns noStructuredSession");
    assert_eq!(e_unreg.code, CommandErrorCode::AgentSessionNotRunning);
    assert_eq!(e_unreg.reason.as_deref(), Some("noStructuredSession"));

    // Live handle with active turn returns workflowSteerUnsupported
    let handle = RecordingHandle::new(Ok(()));
    env.agent_registry.register(1, sid, handle.clone());
    let e_busy = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "busy"))
        .expect_err("busy non-native interactive must fail");
    assert_validation_err(e_busy, "workflowSteerUnsupported");
    assert_eq!(handle.sent_count(), 0);

    // Idle live handle sends message -> Sent
    env.conn
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0, turn_ended_at = NULL WHERE id = ?1",
            params![sid],
        )
        .unwrap();
    let resp = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "idle msg"))
        .expect("idle non-native interactive sends message");
    assert_eq!(resp.delivery_mode, WorkflowSteerDeliveryMode::Sent);
    assert_eq!(handle.sent_count(), 1);
}

#[test]
fn steer_workflow_run_node_falls_back_to_node_agent_type_snapshot_when_profile_missing() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Dev", WorkflowNodeType::Agent, Some(mid))]
    });
    setup_profile(&env, 22, "codex", "json");
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = run.nodes[0].session_id.expect("agent session");
    let handle = RecordingHandle::new(Ok(()));
    env.agent_registry.register(1, sid, handle.clone());

    env.conn
        .execute_batch(
            "PRAGMA foreign_keys = OFF; DELETE FROM agent_profiles WHERE id = 22; PRAGMA foreign_keys = ON;",
        )
        .unwrap();
    let resp = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "snapshot"))
        .expect("falls back to node.agent_type_snapshot");
    assert_eq!(resp.delivery_mode, WorkflowSteerDeliveryMode::Steered);
    assert_eq!(handle.steered_count(), 1);
}
