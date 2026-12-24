use rusqlite::params;

use super::collector::list_run_node_telemetry;
use super::run_eval::get_run_eval_by_run_id;
use super::tool_counter::ToolCallCounter;
use crate::features::workflow::engine::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, setup_env_with_nodes,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{WorkflowRunStatus, WorkflowWorkspaceMode};

fn make_tool_event(call_id: &str, status: ToolCallStatus, error: Option<&str>) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: call_id.to_string(),
            name: "shell".to_string(),
            detail: ToolCallDetail::Shell {
                command: "cargo test".to_string(),
                output: None,
                exit_code: None,
            },
            status,
            error: error.map(str::to_string),
            subagent_id: None,
        },
        turn_id: None,
        seq: 1,
        timestamp: 100,
    }
}

#[test]
fn tool_counter_tracks_stream_events_dedupes_call_ids_and_counts_failures() {
    let counter = ToolCallCounter::new();
    counter.record_stream_event(10, &make_tool_event("c1", ToolCallStatus::Running, None));
    counter.record_stream_event(10, &make_tool_event("c1", ToolCallStatus::Running, None));
    counter.record_stream_event(10, &make_tool_event("c1", ToolCallStatus::Completed, None));
    counter.record_stream_event(
        10,
        &make_tool_event("c2", ToolCallStatus::Failed, Some("exit code 1")),
    );
    counter.record_tool_started(10, Some("c3"));
    counter.record_tool_completed(10, Some("c3"), true);

    let snap = counter.snapshot(10);
    assert_eq!(snap.total, 3);
    assert_eq!(snap.failed, 2);
}

#[test]
fn tool_counter_does_not_double_count_empty_call_id_across_running_and_completed() {
    let counter = ToolCallCounter::new();
    counter.record_stream_event(42, &make_tool_event("", ToolCallStatus::Running, None));
    counter.record_stream_event(42, &make_tool_event("", ToolCallStatus::Completed, None));
    counter.record_stream_event(42, &make_tool_event("  ", ToolCallStatus::Running, None));
    counter.record_stream_event(
        42,
        &make_tool_event("  ", ToolCallStatus::Failed, Some("boom")),
    );

    let snap = counter.snapshot(42);
    assert_eq!(snap.total, 2);
    assert_eq!(snap.failed, 1);
}

#[test]
fn collector_preserves_attempt_1_and_creates_attempt_2_on_rerun_and_evaluates_on_terminal() {
    let env = setup_env_with_nodes(|mid| {
        let n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        let mut n1 = make_node("n1", "Review", WorkflowNodeType::Agent, Some(mid));
        n1.reject_to_node_id = Some("n0".to_string());
        n1.max_reworks = 1;
        vec![n0, n1]
    });
    let _sock = env.bind_gate_socket();
    let sock_path =
        crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path(&env.data_dir);

    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let d1 = env.svc().get_workflow_run(run.id).unwrap();
    let s1 = d1.nodes[0].session_id.expect("n0 attempt 1 session");

    env.broadcaster
        .emit_stream_event(1, s1, make_tool_event("a1", ToolCallStatus::Running, None));
    env.broadcaster.emit_stream_event(
        1,
        s1,
        make_tool_event("a1", ToolCallStatus::Completed, None),
    );
    env.broadcaster.emit_stream_event(
        1,
        s1,
        make_tool_event("a2", ToolCallStatus::Failed, Some("err")),
    );
    env.broadcaster.emit_stream_event(
        1,
        s1,
        make_tool_event("a3", ToolCallStatus::Completed, None),
    );
    env.conn
        .execute(
            "UPDATE agent_sessions SET processing_ms = 50000, token_input = 2000, token_output = 1000, token_cache = 300 WHERE id = ?1",
            params![s1],
        )
        .unwrap();

    let out = call_gate_mcp_submit(
        &sock_path,
        run.id,
        "n0",
        1,
        serde_json::json!({ "decision": "pass", "summary": "n0 attempt 1 done" }),
    );
    assert!(out.accepted);

    // n1 rejects back to n0
    let out_rework = call_gate_mcp_submit(
        &sock_path,
        run.id,
        "n1",
        1,
        serde_json::json!({
            "decision": "rework",
            "summary": "missing test coverage",
            "blocking": [{
                "category": "test_quality",
                "location": "src/lib.rs:1",
                "blocking": true,
                "message": "missing test coverage"
            }]
        }),
    );
    assert!(out_rework.accepted);

    // n0 attempt 2
    let d2 = env.svc().get_workflow_run(run.id).unwrap();
    assert_eq!(d2.nodes[0].attempt, 2);
    let s2 = d2.nodes[0].session_id.expect("n0 attempt 2 session");
    assert_ne!(s2, s1);
    env.broadcaster.emit_stream_event(
        1,
        s2,
        make_tool_event("b1", ToolCallStatus::Completed, None),
    );
    env.conn
        .execute(
            "UPDATE agent_sessions SET processing_ms = 20000, token_input = 500, token_output = 250, token_cache = 50 WHERE id = ?1",
            params![s2],
        )
        .unwrap();

    let out_n0_2 = call_gate_mcp_submit(
        &sock_path,
        run.id,
        "n0",
        2,
        serde_json::json!({ "decision": "pass", "summary": "n0 attempt 2 done" }),
    );
    assert!(out_n0_2.accepted);

    let out_n1_2 = call_gate_mcp_submit(
        &sock_path,
        run.id,
        "n1",
        2,
        serde_json::json!({ "decision": "pass", "summary": "all green" }),
    );
    assert!(out_n1_2.accepted);

    let final_run = env.svc().get_workflow_run(run.id).unwrap();
    assert_eq!(final_run.run.status, WorkflowRunStatus::Completed);

    let telemetry = list_run_node_telemetry(&env.conn, run.id).unwrap();
    let n0_rows: Vec<_> = telemetry.iter().filter(|r| r.node_id == "n0").collect();
    assert_eq!(n0_rows.len(), 2, "must preserve attempt 1 and attempt 2");
    assert_eq!(n0_rows[0].attempt, 1);
    assert_eq!(n0_rows[0].tool_calls_total, 3);
    assert_eq!(n0_rows[0].tool_calls_failed, 1);
    assert_eq!(n0_rows[0].processing_ms, 50_000);
    assert_eq!(n0_rows[0].token_input, 2000);
    assert_eq!(n0_rows[0].outcome, TelemetryOutcome::Succeeded);

    assert_eq!(n0_rows[1].attempt, 2);
    assert_eq!(n0_rows[1].tool_calls_total, 1);
    assert_eq!(n0_rows[1].tool_calls_failed, 0);
    assert_eq!(n0_rows[1].processing_ms, 20_000);
    assert_eq!(n0_rows[1].outcome, TelemetryOutcome::Succeeded);

    let eval = get_run_eval_by_run_id(&env.conn, run.id)
        .unwrap()
        .expect("RunEval must be auto-persisted when run finishes");
    assert_eq!(eval.run_id, run.id);
    assert!(eval.total_score >= 70);
    assert!(eval.passed_threshold);
}
