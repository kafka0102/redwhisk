use super::runtime_test_fixtures::{call_gate_mcp_submit, make_node, setup_env_with_nodes};
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::features::workflow::telemetry::collector::list_run_node_telemetry;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::TelemetryOutcome;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

pub(super) fn tool_event(
    call_id: &str,
    status: ToolCallStatus,
    error: Option<&str>,
) -> AgentStreamEvent {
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
fn untracked_non_workflow_session_is_ignored_and_terminal_workflow_clears_tool_counter() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        n0.require_confirm_after = true;
        vec![n0]
    });
    let _sock = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);

    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = run.nodes[0].session_id.expect("workflow session");
    let counter = env.runtime.tool_counter();
    assert!(counter.is_tracked(sid));

    // 1. 普通非 workflow 会话收到 ToolCall 必须被完全忽略，不能写入 ToolCallCounter
    let untracked_sid = sid + 10_000;
    env.broadcaster.emit_stream_event(
        1,
        untracked_sid,
        tool_event("non-wf-1", ToolCallStatus::Failed, Some("err")),
    );
    assert!(!counter.is_tracked(untracked_sid));
    assert_eq!(counter.session_entry_count(), 0);
    let untracked_snap = counter.snapshot(untracked_sid);
    assert_eq!(
        (untracked_snap.total, untracked_snap.failed),
        (0, 0),
        "非 workflow 普通会话不得进入 ToolCallCounter"
    );

    // 2. workflow 节点累计工具调用；unregister_session 也不得提前清理
    env.broadcaster
        .emit_stream_event(1, sid, tool_event("wf-1", ToolCallStatus::Completed, None));
    env.broadcaster.emit_stream_event(
        1,
        sid,
        tool_event("wf-2", ToolCallStatus::Failed, Some("boom")),
    );
    env.broadcaster.unregister_session(sid);
    assert!(counter.is_tracked(sid));
    assert_eq!(counter.session_entry_count(), 1);

    // 3. 转入 WaitingApproval：计数与 is_tracked 必须保留
    let out = call_gate_mcp_submit(
        &sock_path,
        run.run.id,
        "n0",
        1,
        serde_json::json!({ "decision": "pass", "summary": "ready for confirm" }),
    );
    assert!(out.accepted);
    let parked = env.svc().get_workflow_run(run.run.id).unwrap();
    assert_eq!(parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        parked.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );

    assert!(counter.is_tracked(sid), "WaitingApproval 期间必须保留跟踪");
    let snap_waiting = counter.snapshot(sid);
    assert_eq!(
        (snap_waiting.total, snap_waiting.failed),
        (2, 1),
        "WaitingApproval 期间 ToolCallCounter 计数不得提前清空"
    );

    // 4. 人工审批通过并进入终态：telemetry 落库且内存被清空
    let completed = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    assert_eq!(completed.run.status, WorkflowRunStatus::Completed);

    let rows = list_run_node_telemetry(&env.conn, run.run.id).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].outcome, TelemetryOutcome::Succeeded);
    assert_eq!(rows[0].tool_calls_total, 2);
    assert_eq!(rows[0].tool_calls_failed, 1);

    assert!(!counter.is_tracked(sid));
    assert_eq!(counter.session_entry_count(), 0);
    let snap_after = counter.snapshot(sid);
    assert_eq!(
        (snap_after.total, snap_after.failed),
        (0, 0),
        "workflow 终态入库后 ToolCallCounter 必须清空该会话"
    );
}

#[test]
fn multi_node_shutdown_and_launch_failure_clean_tool_counter() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Agent, Some(mid)),
            make_node("n1", "Build", WorkflowNodeType::Agent, Some(mid)),
        ]
    });
    let _sock = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);
    let counter = env.runtime.tool_counter();

    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let s1 = run.nodes[0].session_id.expect("n0 session");
    assert!(counter.is_tracked(s1));
    env.broadcaster
        .emit_stream_event(1, s1, tool_event("t1", ToolCallStatus::Completed, None));

    // n0 通过并推进 n1（非终态 Running）：shutdown_closed_sessions 应立即清理 s1，但保留 s2
    let p0 = call_gate_mcp_submit(
        &sock_path,
        run.run.id,
        "n0",
        1,
        serde_json::json!({ "decision": "pass", "summary": "n0 done" }),
    );
    assert!(p0.accepted);
    let d1 = env.svc().get_workflow_run(run.run.id).unwrap();
    let s2 = d1.nodes[1].session_id.expect("n1 session");
    assert!(!counter.is_tracked(s1), "已关闭节点会话 s1 应已被清理");
    assert!(counter.is_tracked(s2), "运行中节点会话 s2 必须继续保留");

    // 非终态直接调用 finalize_terminal_run_hooks 不得提前清理 s2
    env.svc()
        .finalize_terminal_run_hooks(&env.conn, run.run.id)
        .unwrap();
    assert!(counter.is_tracked(s2));

    // 模拟节点启动失败落 telemetry 后清理残留跟踪
    counter.track_session(s2);
    env.svc()
        .record_node_launch_failure(&env.conn, run.run.id, "n1", "launch failed");
    assert!(!counter.is_tracked(s2));
    assert_eq!(counter.session_entry_count(), 0);
}
