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

#[test]
fn agent_session_end_backfills_sanitized_last_assistant_text_only_without_explicit_error() {
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::workflow_run_repository::WorkflowRunRepository;
    use crate::types::agent_session_stream::{AgentStreamEventEnvelope, AgentTimelineItem};
    use crate::types::workflow_run::WorkflowRunEventType;

    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Implement",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let svc = env.svc();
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

    let write_session_log = |sid: i64, events: &[AgentStreamEventEnvelope]| {
        let session = AgentSessionRepository::new(&env.conn)
            .find_by_id(sid)
            .unwrap()
            .expect("session exists");
        let path = std::path::Path::new(&session.log_path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let body = events
            .iter()
            .map(|e| serde_json::to_string(e).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(path, format!("{body}\n")).unwrap();
    };
    let make_assistant = |sid: i64, seq: u64, turn_id: &str, sub: Option<&str>, text: &str| {
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: sid,
            seq,
            epoch: "e1".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: text.to_string().into(),
                    message_id: Some(format!("m-{seq}")),
                    subagent_id: sub.map(str::to_string),
                },
                turn_id: Some(turn_id.to_string()),
                seq,
                timestamp: seq as i64,
            },
            log_offset: None,
        }
    };
    let last_node_failed_summary = |run_id: i64| -> Option<String> {
        let events = WorkflowRunRepository::new(&env.conn)
            .list_events(run_id, None, None)
            .unwrap();
        let failed = events
            .iter()
            .rev()
            .find(|e| e.event_type == WorkflowRunEventType::NodeFailed)
            .expect("node_failed event");
        failed.payload["summary"].as_str().map(str::to_string)
    };

    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid1 = run.nodes[0].session_id.expect("sid1");
    write_session_log(
        sid1,
        &[
            make_assistant(sid1, 1, "turn-a", None, "Need confirmation token=secret123"),
            make_assistant(sid1, 2, "turn-a", Some("sub-1"), "subagent noise"),
            make_assistant(sid1, 3, "turn-b", None, "other turn reply"),
        ],
    );
    env.broadcaster.emit_stream_event(
        1,
        sid1,
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("turn-a".into()),
            usage: None,
            stop_reason: None,
            subtype: None,
        },
    );
    let after_completed = svc.get_workflow_run(run.run.id).unwrap();
    assert_eq!(
        after_completed.nodes[0].summary.as_deref(),
        Some("Need confirmation token=[REDACTED_SECRET]")
    );
    assert_eq!(
        last_node_failed_summary(run.run.id).as_deref(),
        Some("Need confirmation token=[REDACTED_SECRET]")
    );

    // Explicit TurnFailed error wins over log tail
    let rerun_failed = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    let sid2 = rerun_failed.nodes[0].session_id.unwrap();
    write_session_log(sid2, &[make_assistant(sid2, 1, "turn-c", None, "log tail")]);
    env.broadcaster.emit_stream_event(
        1,
        sid2,
        AgentStreamEvent::TurnFailed {
            turn_id: Some("turn-c".into()),
            error: "explicit stream error".into(),
            code: None,
        },
    );
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .summary
            .as_deref(),
        Some("explicit stream error")
    );
    assert_eq!(
        last_node_failed_summary(run.run.id).as_deref(),
        Some("explicit stream error")
    );

    // TurnCanceled and ProcessExited(None) also backfill from session log
    let rerun_cancel = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    let sid3 = rerun_cancel.nodes[0].session_id.unwrap();
    write_session_log(
        sid3,
        &[make_assistant(sid3, 1, "turn-d", None, "canceled tail")],
    );
    env.broadcaster.emit_stream_event(
        1,
        sid3,
        AgentStreamEvent::TurnCanceled {
            turn_id: Some("turn-d".into()),
            reason: "aborted".into(),
        },
    );
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .summary
            .as_deref(),
        Some("canceled tail")
    );
    assert_eq!(
        last_node_failed_summary(run.run.id).as_deref(),
        Some("canceled tail")
    );

    let rerun_exit = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    let sid4 = rerun_exit.nodes[0].session_id.unwrap();
    write_session_log(
        sid4,
        &[make_assistant(sid4, 1, "turn-e", None, "exited tail")],
    );
    svc.handle_agent_process_exited(sid4, None);
    assert_eq!(
        svc.get_workflow_run(run.run.id).unwrap().nodes[0]
            .summary
            .as_deref(),
        Some("exited tail")
    );
    assert_eq!(
        last_node_failed_summary(run.run.id).as_deref(),
        Some("exited tail")
    );
}
