use std::time::Duration;

use rusqlite::params;
use serde_json::json;

use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, setup_env_with_nodes, wait_until,
};
use crate::agent::pty_session_manager::PtyExitStatus;
use crate::features::agent_session::{termination_hooks, AgentSessionService};
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeType};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn script_rework_limit_frozen_snapshot_isolation_and_lifecycle_hooks() {
    let env = setup_env_with_nodes(|mid| {
        let n0 = make_node("n0", "Implement", WorkflowNodeType::Agent, Some(mid));
        let mut n1 = make_node("n1", "Verify", WorkflowNodeType::Script, None);
        n1.command = "echo initial-fail >&2; exit 2".to_string();
        n1.reject_to_node_id = Some("n0".to_string());
        n1.max_reworks = 1;
        vec![n0, n1]
    });
    let svc = env.svc();
    let _server = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);

    let dd = env.data_dir.clone();
    let pty = env.pty_sessions.clone();
    let reg = env.agent_registry.clone();
    let bc = env.broadcaster.clone();
    let rt = env.runtime.clone();
    env.broadcaster.register_turn_lifecycle_hook(move |evt| {
        crate::features::workflow::engine::runtime_service::WorkflowEngineService::new(
            &dd, &pty, &reg, &bc, &rt,
        )
        .handle_agent_turn_lifecycle(evt);
    });

    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    // Mutate global workflow & team AFTER starting run -> must NOT affect in-flight run.
    let mut updated_n0 = make_node(
        "n0",
        "Changed Name",
        WorkflowNodeType::Agent,
        Some(env.member_id),
    );
    updated_n0.model_override = Some("mutated-model".to_string());
    let mut updated_n1 = make_node("n1", "Verify", WorkflowNodeType::Script, None);
    updated_n1.command = "echo mutated-command".to_string();
    save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: Some(env.workflow_id),
            name: "Mutated Global Workflow".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![updated_n0, updated_n1],
        },
    )
    .expect("mutate global workflow");
    env.conn
        .execute(
            "UPDATE team_members SET default_model = 'mutated-team-model' WHERE id = ?1",
            params![env.member_id],
        )
        .unwrap();

    // Missing submit_gate_result on TurnCompleted -> gate_result_missing
    let sid1 = run.nodes[0].session_id.expect("n0 session");
    env.broadcaster.emit_stream_event(
        1,
        sid1,
        AgentStreamEvent::TurnCompleted {
            turn_id: None,
            usage: None,
            stop_reason: None,
            subtype: None,
        },
    );
    let after_turn_end = svc.get_workflow_run(run.run.id).unwrap();
    assert_eq!(after_turn_end.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        after_turn_end.nodes[0].waiting_reason.as_deref(),
        Some("gate_result_missing")
    );

    // Rerun n0 (attempt 2), pass -> script n1 runs frozen command (`exit 2`) -> auto-rework (rework_count = 1)
    svc.decide_workflow_gate(DecideWorkflowGateInput {
        run_id: run.run.id,
        action: HumanGateAction::Rerun,
        node_id: Some("n0".to_string()),
        target_node_id: None,
        reason: Some("Retry with gate".to_string()),
    })
    .unwrap();
    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run.run.id,
            "n0",
            2,
            json!({ "decision": "pass", "summary": "Ready" })
        )
        .accepted
    );

    let after_first_script = wait_until(Duration::from_secs(5), || {
        let cur = svc.get_workflow_run(run.run.id).unwrap();
        (cur.nodes[0].attempt == 3 && cur.nodes[0].status == WorkflowRunNodeStatus::Running)
            .then_some(cur)
    });
    assert_eq!(after_first_script.nodes[1].rework_count, 1);
    assert!(after_first_script.nodes[1]
        .summary
        .as_deref()
        .unwrap_or("")
        .contains("initial-fail"));
    assert_eq!(
        after_first_script.run.workflow_name_snapshot,
        "Runtime Test Workflow"
    );
    let latest_req = env.captured.lock().unwrap().last().cloned().unwrap();
    assert_ne!(latest_req.model.as_deref(), Some("mutated-model"));
    assert_ne!(latest_req.model.as_deref(), Some("mutated-team-model"));

    // Pass n0 attempt 3 -> script runs 2nd time -> max_reworks=1 exceeded -> waiting_approval("rework_limit_exceeded")
    assert!(
        call_gate_mcp_submit(
            &sock_path,
            run.run.id,
            "n0",
            3,
            json!({ "decision": "pass", "summary": "Retry" })
        )
        .accepted
    );
    let escalated = wait_until(Duration::from_secs(5), || {
        let cur = svc.get_workflow_run(run.run.id).unwrap();
        (cur.run.status == WorkflowRunStatus::WaitingApproval).then_some(cur)
    });
    assert_eq!(
        escalated.nodes[1].waiting_reason.as_deref(),
        Some("rework_limit_exceeded")
    );

    // Termination hook & TurnFailed / TurnCanceled / Script TimedOut transitions
    let dd2 = env.data_dir.clone();
    let pty2 = env.pty_sessions.clone();
    let reg2 = env.agent_registry.clone();
    let bc2 = env.broadcaster.clone();
    let rt2 = env.runtime.clone();
    termination_hooks::register_termination_hook(move |hook_dir, session_id, exit_status| {
        if hook_dir == dd2 {
            crate::features::workflow::engine::runtime_service::WorkflowEngineService::new(
                &dd2, &pty2, &reg2, &bc2, &rt2,
            )
            .handle_agent_process_exited(session_id, exit_status.exit_code);
        }
    });
    let rerun_n0 = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("n0".to_string()),
            reason: Some("Retry n0".to_string()),
        })
        .unwrap();
    let sid4 = rerun_n0.nodes[0].session_id.unwrap();
    AgentSessionService::record_session_termination_in_data_dir(
        &env.data_dir,
        sid4,
        PtyExitStatus { exit_code: Some(1) },
    )
    .unwrap();
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .waiting_reason
            .as_deref(),
        Some("agent_process_exited")
    );

    let rerun_fail = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    env.broadcaster.emit_stream_event(
        1,
        rerun_fail.nodes[0].session_id.unwrap(),
        AgentStreamEvent::TurnFailed {
            turn_id: None,
            error: "stream error".into(),
            code: None,
        },
    );
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .waiting_reason
            .as_deref(),
        Some("agent_turn_failed")
    );

    let rerun_cancel = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    env.broadcaster.emit_stream_event(
        1,
        rerun_cancel.nodes[0].session_id.unwrap(),
        AgentStreamEvent::TurnCanceled {
            turn_id: None,
            reason: "aborted".into(),
        },
    );
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .waiting_reason
            .as_deref(),
        Some("agent_turn_canceled")
    );

    // Real script timeout via Script node (timeout_sec = 1)
    env.insert_issue(12, "Script timeout run");
    let timeout_env = setup_env_with_nodes(|_| {
        let mut s = make_node("s0", "Slow", WorkflowNodeType::Script, None);
        s.command = "sleep 5".to_string();
        s.timeout_sec = 1;
        vec![s]
    });
    let t_run = timeout_env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let t_failed = wait_until(Duration::from_secs(5), || {
        let cur = timeout_env.svc().get_workflow_run(t_run.run.id).unwrap();
        (cur.run.status == WorkflowRunStatus::Failed).then_some(cur)
    });
    assert_eq!(
        t_failed.nodes[0].waiting_reason.as_deref(),
        Some("script_timeout")
    );
}
