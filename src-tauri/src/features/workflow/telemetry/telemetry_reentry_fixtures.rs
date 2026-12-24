use rusqlite::{params, Connection};
use serde_json::json;

use super::collector::{
    collect_transition_telemetry, list_run_node_telemetry, record_attempt_telemetry,
    RecordNodeAttemptTelemetryInput,
};
use super::tool_counter::ToolCallCounter;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::engine::effects::{EngineState, EngineTransition, RunEventDraft};
use crate::features::workflow::engine::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{TelemetryOutcome, WorkflowRunNodeTelemetryRecord};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction as ApiHumanGateAction, WorkflowRunEventRecord,
    WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowRunRecord,
    WorkflowRunStatus, WorkflowWorkspaceMode,
};

pub(super) fn evs(c: &Connection, rid: i64) -> Vec<WorkflowRunEventRecord> {
    WorkflowRunRepository::new(c)
        .list_events(rid, None, None)
        .unwrap()
}

pub(super) fn row(c: &Connection, rid: i64, nid: &str, att: i64) -> WorkflowRunNodeTelemetryRecord {
    list_run_node_telemetry(c, rid)
        .unwrap()
        .into_iter()
        .find(|r| r.node_id == nid && r.attempt == att)
        .unwrap_or_else(|| panic!("missing telemetry ({rid}, {nid}, {att})"))
}

pub(super) fn sess(c: &Connection, sid: i64, ms: i64, ti: i64, to: i64, tc: i64, del: i64) {
    let sql = "UPDATE agent_sessions SET processing_ms=?1, token_input=?2, token_output=?3, token_cache=?4, del=?5 WHERE id=?6";
    c.execute(sql, params![ms, ti, to, tc, del, sid]).unwrap();
}

pub(super) fn rec_ms(
    c: &Connection,
    rid: i64,
    nid: &str,
    att: i64,
    sid: Option<i64>,
    outcome: TelemetryOutcome,
    s: i64,
    e: i64,
) -> WorkflowRunNodeTelemetryRecord {
    let input = RecordNodeAttemptTelemetryInput {
        run_id: rid,
        node_id: nid.into(),
        attempt: att,
        session_id: sid,
        team_member_id: None,
        agent_type: None,
        rework_triggered: i64::from(outcome == TelemetryOutcome::Rework),
        rework_reason: None,
        outcome,
        started_at: s,
        finished_at: e,
    };
    record_attempt_telemetry(c, &ToolCallCounter::new(), input).unwrap()
}

pub(super) fn rw(
    run: &WorkflowRunRecord,
    nid: &str,
    att: i64,
    rsn: &str,
    ts: i64,
) -> RunEventDraft {
    RunEventDraft::sanitized(
        run,
        Some(nid.into()),
        WorkflowRunEventType::Rework,
        att,
        0,
        json!({ "reason": rsn }),
        ts,
    )
}

pub(super) fn ns(
    b: &WorkflowRunNodeRecord,
    att: i64,
    st: WorkflowRunNodeStatus,
    sid: Option<i64>,
    s: Option<i64>,
    f: Option<i64>,
) -> WorkflowRunNodeRecord {
    let mut n = b.clone();
    n.attempt = att;
    n.status = st;
    n.session_id = sid;
    n.started_at = s;
    n.finished_at = f;
    n
}

pub(super) fn run_tr(
    c: &Connection,
    r: &WorkflowRunRecord,
    prev: WorkflowRunNodeRecord,
    next: WorkflowRunNodeRecord,
    ev: Vec<RunEventDraft>,
    now: i64,
) {
    let t = EngineTransition {
        state: EngineState {
            run: r.clone(),
            nodes: vec![next],
        },
        effects: Vec::new(),
        events: ev,
    };
    collect_transition_telemetry(c, &ToolCallCounter::new(), &[prev], &t, now);
}

pub(super) fn agent_env() -> TestRuntimeEnv {
    setup_env_with_nodes(|m| vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(m))])
}

pub(super) fn submit(sock: &std::path::Path, rid: i64, nid: &str, att: i64, dec: &str, sum: &str) {
    let args = if dec == "rework" {
        json!({
            "decision": dec,
            "summary": sum,
            "blocking": [{
                "category": "correctness",
                "location": "src/lib.rs:1",
                "blocking": true,
                "message": sum
            }]
        })
    } else {
        json!({ "decision": dec, "summary": sum })
    };
    assert!(call_gate_mcp_submit(sock, rid, nid, att, args).accepted);
}

pub(super) fn decide(
    env: &TestRuntimeEnv,
    rid: i64,
    action: ApiHumanGateAction,
    nid: Option<&str>,
    tgt: Option<&str>,
    reason: Option<&str>,
) {
    let input = DecideWorkflowGateInput {
        run_id: rid,
        action,
        node_id: nid.map(Into::into),
        target_node_id: tgt.map(Into::into),
        reason: reason.map(Into::into),
    };
    env.svc().decide_workflow_gate(input).expect("decide gate");
}

pub(super) fn invalid_sub_env() -> TestRuntimeEnv {
    let env =
        setup_env_with_nodes(|_| vec![make_node("n0", "Sub", WorkflowNodeType::Approval, None)]);
    let raw: String = env
        .conn
        .query_row(
            "SELECT nodes_json FROM workflow_definitions WHERE id=?1",
            params![env.workflow_id],
            |r| r.get(0),
        )
        .unwrap();
    let mut nodes: serde_json::Value = serde_json::from_str(&raw).unwrap();
    nodes[0]["nodeType"] = serde_json::Value::String("sub_workflow".into());
    nodes[0]["subWorkflowId"] = serde_json::Value::Null;
    env.conn
        .execute(
            "UPDATE workflow_definitions SET nodes_json=?1 WHERE id=?2",
            params![nodes.to_string(), env.workflow_id],
        )
        .unwrap();
    env
}

pub(super) fn finish_review_run(
    gate_reason: Option<&str>,
    summary: Option<&str>,
) -> (TestRuntimeEnv, i64, i64) {
    let env = setup_env_with_nodes(|m| {
        let mut n2 = make_node("n2", "Tail", WorkflowNodeType::Agent, Some(m));
        n2.optional = true;
        vec![
            make_node("n0", "Code", WorkflowNodeType::Agent, Some(m)),
            make_node("n1", "Rev", WorkflowNodeType::Agent, Some(m)),
            n2,
        ]
    });
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let mut input = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    input.skipped_node_ids = vec!["n2".into()];
    let rid = env.svc().start_workflow_run(input).unwrap().run.id;
    let s0 = env.svc().get_workflow_run(rid).unwrap().nodes[0]
        .session_id
        .unwrap();
    sess(&env.conn, s0, 1200, 100, 0, 0, 0);
    submit(&sp, rid, "n0", 1, "pass", "n0 done");
    let s1 = env.svc().get_workflow_run(rid).unwrap().nodes[1]
        .session_id
        .unwrap();
    sess(&env.conn, s1, 3400, 250, 80, 0, 0);
    submit(&sp, rid, "n1", 1, "pass", summary.unwrap_or("n1 done"));
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_reason=?1, summary=?2 WHERE run_id=?3 AND node_id='n1'",
            params![gate_reason, summary, rid],
        )
        .unwrap();
    let done = env.svc().get_workflow_run(rid).unwrap();
    assert_eq!(
        (done.run.status, done.nodes[2].status),
        (WorkflowRunStatus::Completed, WorkflowRunNodeStatus::Skipped)
    );
    (env, rid, s1)
}

pub(super) fn parked(
    rst: WorkflowRunStatus,
    nst: WorkflowRunNodeStatus,
    ms: i64,
    ti: i64,
    to: i64,
    tc: i64,
    del: i64,
    clear_sid: bool,
) -> (TestRuntimeEnv, i64, i64) {
    let env = agent_env();
    let d = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sid = d.nodes[0].session_id.unwrap();
    let old = d.nodes[0].started_at.unwrap() - 7_200_000;
    sess(&env.conn, sid, ms, ti, to, tc, del);
    env.conn
        .execute(
            "UPDATE workflow_runs SET status=?1 WHERE id=?2",
            params![rst.as_db_str(), d.run.id],
        )
        .unwrap();
    let sql = if clear_sid {
        "UPDATE workflow_run_nodes SET status=?1, session_id=NULL, started_at=?2 WHERE run_id=?3 AND node_id='n0'"
    } else {
        "UPDATE workflow_run_nodes SET status=?1, started_at=?2 WHERE run_id=?3 AND node_id='n0'"
    };
    env.conn
        .execute(sql, params![nst.as_db_str(), old, d.run.id])
        .unwrap();
    (env, d.run.id, sid)
}
