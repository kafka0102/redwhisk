use serde_json::json;

use crate::features::workflow::gate_mcp::protocol::{
    GateMcpMode, GateSubmissionBlockingItem, GateSubmissionPayload,
};
use crate::features::workflow::gate_mcp::socket::{
    workflow_gate_socket_path, GateSocketAction, GateSocketRequest,
};
use crate::features::workflow::telemetry::run_eval::evaluate_and_persist_run_eval;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction as ApiHumanGateAction, WorkflowRunNodeStatus,
    WorkflowWorkspaceMode,
};

use super::runtime_test_fixtures::{call_gate_mcp_submit, make_node, setup_env_with_nodes};

fn query_session_prompt(conn: &rusqlite::Connection, session_id: i64) -> String {
    conn.query_row(
        "SELECT prompt_snapshot FROM agent_sessions WHERE id = ?1",
        [session_id],
        |row| row.get(0),
    )
    .expect("prompt_snapshot")
}

#[test]
fn runtime_socket_validates_blocking_persists_events_and_avoids_run_eval_double_count() {
    let env = setup_env_with_nodes(|m| {
        let mut n1 = make_node("n1", "Review", WorkflowNodeType::Agent, Some(m));
        n1.reject_to_node_id = Some("n0".into());
        n1.max_reworks = 1;
        vec![make_node("n0", "Dev", WorkflowNodeType::Agent, Some(m)), n1]
    });
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let rid = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    assert!(
        call_gate_mcp_submit(&sp, rid, "n0", 1, json!({"decision":"pass","summary":"v1"})).accepted
    );

    let bad_cat = env.svc().handle_gate_socket_request(GateSocketRequest {
        token: "test-gate-token".to_string(),
        mode: GateMcpMode::Node,
        run_id: rid,
        node_id: "n1".to_string(),
        attempt: 1,
        member_id: None,
        action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
            decision: "rework".to_string(),
            summary: "bad".to_string(),
            action_required: None,
            artifacts: vec![],
            findings: vec![],
            blocking: vec![GateSubmissionBlockingItem {
                category: "invalid_cat".to_string(),
                location: "a.rs:1".to_string(),
                blocking: true,
                message: "m".to_string(),
                fix_requirement: None,
            }],
        }),
    });
    assert!(!bad_cat.accepted);
    assert_eq!(bad_cat.error_code.as_deref(), Some("invalidArguments"));

    let no_blocking = call_gate_mcp_submit(
        &sp,
        rid,
        "n1",
        1,
        json!({"decision":"rework","summary":"missing blocking"}),
    );
    assert!(!no_blocking.accepted);
    assert_eq!(
        no_blocking.error_code.as_deref(),
        Some("gateBlockingRequired")
    );
    let still_running = env.svc().get_workflow_run(rid).expect("run detail");
    assert_eq!(
        still_running.nodes[1].status,
        WorkflowRunNodeStatus::Running
    );
    assert_eq!(still_running.nodes[1].attempt, 1);
    assert!(still_running.nodes[1].session_id.is_some());

    let rw1 = call_gate_mcp_submit(
        &sp,
        rid,
        "n1",
        1,
        json!({
            "decision": "rework",
            "summary": "fix correctness",
            "blocking": [
                {"category": "correctness", "location": "src/lib.rs:9", "blocking": true, "message": "bug", "fixRequirement": "guard"},
                {"category": "docs", "location": "README.md:1", "blocking": false, "message": "nit"}
            ]
        }),
    );
    assert!(rw1.accepted, "{rw1:?}");
    let n0_v2_sid = env
        .svc()
        .get_workflow_run(rid)
        .expect("run after rw1")
        .nodes[0]
        .session_id
        .expect("n0 v2 session_id");
    let launched_prompt = query_session_prompt(&env.conn, n0_v2_sid);
    assert_eq!(launched_prompt.matches("fix correctness").count(), 1);
    assert!(launched_prompt.contains("Blocking checklist to resolve:"));
    assert!(launched_prompt.contains("[BLOCKING] [correctness] src/lib.rs:9 — bug (Fix: guard)"));

    assert!(
        call_gate_mcp_submit(&sp, rid, "n0", 2, json!({"decision":"pass","summary":"v2"})).accepted
    );
    assert!(call_gate_mcp_submit(
        &sp,
        rid,
        "n1",
        2,
        json!({
            "decision": "rework",
            "summary": "limit hit",
            "blocking": [{"category": "test_quality", "location": "t.rs:2", "blocking": true, "message": "weak test"}]
        }),
    ).accepted);
    env.svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: rid,
            action: ApiHumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("n0".into()),
            reason: Some("human says fix".into()),
        })
        .expect("human reject");
    let n0_v3_sid = env
        .svc()
        .get_workflow_run(rid)
        .expect("run after human reject")
        .nodes[0]
        .session_id
        .expect("n0 v3 session_id");
    let after_human_prompt = query_session_prompt(&env.conn, n0_v3_sid);
    assert!(after_human_prompt.contains("[BLOCKING] [test_quality] t.rs:2 — weak test"));
    assert!(
        call_gate_mcp_submit(&sp, rid, "n0", 3, json!({"decision":"pass","summary":"v3"})).accepted
    );
    assert!(
        call_gate_mcp_submit(&sp, rid, "n1", 3, json!({"decision":"pass","summary":"ok"})).accepted
    );

    let final_detail = env.svc().get_workflow_run(rid).expect("final run");
    let eval = evaluate_and_persist_run_eval(&env.conn, &final_detail, 99_999).expect("eval");
    assert_eq!(eval.blocking_by_category.get("correctness"), Some(&1));
    assert_eq!(eval.blocking_by_category.get("test_quality"), Some(&1));
    assert!(!eval.blocking_by_category.contains_key("docs"));
}
