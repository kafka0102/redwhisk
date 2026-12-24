use std::fs;
use std::io::{Cursor, ErrorKind};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::protocol::{
    handle_json_rpc_line, GateMcpMode, GateSubmissionOutcome, GateSubmissionPayload,
    MCP_PROTOCOL_VERSION, SUBMIT_GATE_RESULT_TOOL_NAME,
};
use super::server::{run_gate_mcp_command_from_process, run_gate_mcp_stdio, GateMcpProcessEnv};
use super::socket::{
    remove_owned_socket_file, send_gate_request, socket_file_identity, workflow_gate_socket_path,
    GateSocketAction, GateSocketRequest, WorkflowGateSocketServer,
};

fn ok_outcome() -> GateSubmissionOutcome {
    GateSubmissionOutcome {
        accepted: true,
        error_code: None,
        message: None,
        data: None,
    }
}

fn parse_resp(raw: Option<String>) -> Value {
    let text = raw.expect("expected json-rpc response");
    serde_json::from_str(&text).expect("valid response json")
}

#[test]
fn gate_mcp_initialize_ping_notifications_and_tools_list_protocol() {
    let init = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
        |_| unreachable!(),
    ));
    assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
    assert!(init["result"]["capabilities"]["tools"].is_object());

    assert!(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        |_| unreachable!(),
    )
    .is_none());

    let ping = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":"p1","method":"ping"}"#,
        |_| unreachable!(),
    ));
    assert_eq!(ping["id"], "p1");
    assert_eq!(ping["result"], json!({}));

    let list = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        |_| unreachable!(),
    ));
    let tools = list["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0]["name"], SUBMIT_GATE_RESULT_TOOL_NAME);
    assert_eq!(tools[0]["inputSchema"]["additionalProperties"], false);
    assert_eq!(
        tools[0]["inputSchema"]["properties"]["findings"]["items"]["additionalProperties"],
        false
    );
}

#[test]
fn gate_mcp_protocol_rejects_invalid_requests_unknown_tools_and_bad_arguments() {
    let parse_err = parse_resp(handle_json_rpc_line("{bad", |_| unreachable!()));
    assert_eq!(parse_err["error"]["code"], -32700);

    let unknown_method = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":3,"method":"prompts/list"}"#,
        |_| unreachable!(),
    ));
    assert_eq!(unknown_method["error"]["code"], -32601);

    let unknown_tool = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"other_tool","arguments":{}}}"#,
        |_| unreachable!(),
    ));
    assert_eq!(unknown_tool["error"]["code"], -32602);

    let bad_cases = [
        json!({"summary": "missing decision"}),
        json!({"decision": "ship_it", "summary": "bad decision"}),
        json!({"decision": "pass", "summary": "   "}),
        json!({"decision": "human", "summary": "need user"}),
        json!({"decision": "pass", "summary": "ok", "extraField": true}),
        json!({"decision": "pass", "summary": "ok", "artifacts": vec!["a"; 51]}),
        json!({"decision": "pass", "summary": "ok", "artifacts": [" "]}),
        json!({"decision": "pass", "summary": "ok", "findings": vec![json!({"severity":"info","title":"t"}); 51]}),
        json!({"decision": "pass", "summary": "ok", "findings": [{"severity":"fatal","title":"t"}]}),
        json!({"decision": "pass", "summary": "ok", "findings": [{"severity":"info","title":"t","extra":1}]}),
    ];
    for args in bad_cases {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": { "name": SUBMIT_GATE_RESULT_TOOL_NAME, "arguments": args }
        })
        .to_string();
        let resp = parse_resp(handle_json_rpc_line(&req, |_| unreachable!()));
        assert_eq!(resp["result"]["isError"], true, "expected error for {resp}");
    }
}

#[test]
fn gate_mcp_protocol_truncates_long_summary_and_passes_findings_and_human_action() {
    let long_summary = "x".repeat(4500);
    let req = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "method": "tools/call",
        "params": {
            "name": SUBMIT_GATE_RESULT_TOOL_NAME,
            "arguments": {
                "decision": "human",
                "summary": long_summary,
                "actionRequired": "Approve deploy",
                "artifacts": ["report.md"],
                "findings": [{"severity": "warn", "title": "Notice", "evidence": "line 1"}]
            }
        }
    })
    .to_string();

    let mut captured: Option<GateSubmissionPayload> = None;
    let resp = parse_resp(handle_json_rpc_line(&req, |payload| {
        captured = Some(payload);
        Ok(ok_outcome())
    }));
    assert_eq!(resp["result"]["isError"], false);
    let payload = captured.expect("payload captured");
    assert_eq!(payload.decision, "human");
    assert_eq!(payload.summary.chars().count(), 4000);
    assert_eq!(payload.action_required.as_deref(), Some("Approve deploy"));
    assert_eq!(payload.artifacts, vec!["report.md"]);
    assert_eq!(payload.findings.len(), 1);
    assert_eq!(payload.findings[0].severity, "warn");
}

#[test]
fn gate_mcp_stdio_forwards_submit_gate_result_and_handles_token_duplicate_and_disconnect() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);

    let server = WorkflowGateSocketServer::bind_with_handler(
        &sock_path,
        "secret-token-123".to_string(),
        move |req| {
            let count = calls_ref.fetch_add(1, Ordering::SeqCst);
            if count == 0 {
                GateSubmissionOutcome {
                    accepted: true,
                    error_code: None,
                    message: Some(format!("recorded:{}:{}", req.run_id, req.node_id)),
                    data: None,
                }
            } else {
                GateSubmissionOutcome {
                    accepted: false,
                    error_code: Some("alreadySubmitted".to_string()),
                    message: Some("duplicate submission".to_string()),
                    data: None,
                }
            }
        },
    )
    .expect("bind gate socket");

    let mode = fs::metadata(server.path())
        .expect("socket metadata")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o600);

    let bad_token = send_gate_request(
        server.path(),
        &GateSocketRequest {
            token: "wrong-token".to_string(),
            mode: GateMcpMode::Node,
            run_id: 7,
            node_id: "node-a".to_string(),
            attempt: 1,
            member_id: None,
            action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
                decision: "pass".to_string(),
                summary: "ok".to_string(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
            }),
        },
        Duration::from_secs(2),
    )
    .expect("bad token returns rejection");
    assert!(!bad_token.accepted);
    assert_eq!(bad_token.error_code.as_deref(), Some("invalidToken"));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    for (run_id, node_id, attempt) in [(0, "node-a", 1), (7, " ", 1), (7, "node-a", 0)] {
        let invalid_target = send_gate_request(
            server.path(),
            &GateSocketRequest {
                token: "secret-token-123".to_string(),
                mode: GateMcpMode::Node,
                run_id,
                node_id: node_id.to_string(),
                attempt,
                member_id: None,
                action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
                    decision: "pass".to_string(),
                    summary: "ok".to_string(),
                    action_required: None,
                    artifacts: vec![],
                    findings: vec![],
                    blocking: vec![],
                }),
            },
            Duration::from_secs(2),
        )
        .expect("invalid target returns rejection");
        assert!(!invalid_target.accepted);
        assert_eq!(invalid_target.error_code.as_deref(), Some("invalidTarget"));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    let input = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"submit_gate_result","arguments":{"decision":"pass","summary":"All tests green"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"submit_gate_result","arguments":{"decision":"pass","summary":"Retry"}}}"#,
        "\n"
    );
    let mut output = Vec::new();
    let env = GateMcpProcessEnv {
        socket_path: server.path().to_string_lossy().into_owned(),
        token: "secret-token-123".to_string(),
        run_id: 7,
        node_id: "node-a".to_string(),
        attempt: 1,
        gate_mode: GateMcpMode::Node,
        directive_member_id: None,
    };
    assert_eq!(
        run_gate_mcp_stdio(Cursor::new(input.as_bytes()), &mut output, &env),
        0
    );
    let lines: Vec<Value> = String::from_utf8(output)
        .expect("utf8")
        .lines()
        .map(|l| serde_json::from_str(l).expect("json line"))
        .collect();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[1]["result"]["isError"], false);
    assert_eq!(lines[2]["result"]["isError"], true);
    let dup_text = lines[2]["result"]["content"][0]["text"]
        .as_str()
        .expect("dup text");
    assert!(dup_text.contains("alreadySubmitted"), "{dup_text}");

    drop(server);
    assert!(!sock_path.exists());

    let mut disconnected_out = Vec::new();
    let call_only = r#"{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"submit_gate_result","arguments":{"decision":"fail","summary":"boom"}}}"#;
    assert_eq!(
        run_gate_mcp_stdio(
            Cursor::new(call_only.as_bytes()),
            &mut disconnected_out,
            &env
        ),
        0
    );
    let err_resp: Value =
        serde_json::from_slice(&disconnected_out).expect("disconnected json response");
    assert_eq!(err_resp["result"]["isError"], true);
}

#[test]
fn gate_mcp_socket_ownership_cleanup_and_env_validation() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    assert!(
        WorkflowGateSocketServer::bind_with_handler(&sock_path, " ".into(), |_| ok_outcome())
            .is_err()
    );

    let _first = UnixListener::bind(&sock_path).expect("bind first");
    let id1 = socket_file_identity(&sock_path);
    fs::remove_file(&sock_path).expect("unlink");
    let _second = UnixListener::bind(&sock_path).expect("bind second");
    assert!(!remove_owned_socket_file(&sock_path, id1));
    assert!(sock_path.exists());
    // Active listener cannot be stolen
    assert!(
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok".into(), |_| ok_outcome())
            .is_err()
    );
    // Stale socket file is cleaned up and rebound
    drop(_second);
    let _rebound =
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok".into(), |_| ok_outcome())
            .expect("rebind stale socket");

    let valid = GateMcpProcessEnv::from_lookup(|k| match k {
        "REDWHISK_GATE_SOCKET" => Some("/tmp/gate.sock".to_string()),
        "REDWHISK_GATE_TOKEN" => Some("tok".to_string()),
        "REDWHISK_WORKFLOW_RUN_ID" => Some("11".to_string()),
        "REDWHISK_WORKFLOW_NODE_ID" => Some("nd".to_string()),
        "REDWHISK_WORKFLOW_ATTEMPT" => Some("2".to_string()),
        _ => None,
    })
    .expect("valid env");
    assert_eq!(valid.run_id, 11);
    assert_eq!(valid.attempt, 2);

    assert!(GateMcpProcessEnv::from_lookup(|_| None).is_err());
    assert!(GateMcpProcessEnv::from_lookup(|k| match k {
        "REDWHISK_GATE_SOCKET" => Some("/tmp/gate.sock".to_string()),
        "REDWHISK_GATE_TOKEN" => Some("tok".to_string()),
        "REDWHISK_WORKFLOW_RUN_ID" => Some("0".to_string()),
        "REDWHISK_WORKFLOW_NODE_ID" => Some("nd".to_string()),
        "REDWHISK_WORKFLOW_ATTEMPT" => Some("1".to_string()),
        _ => None,
    })
    .is_err());
    assert_eq!(run_gate_mcp_command_from_process(), 1);
}

#[test]
fn gate_mcp_blocking_accept_handles_requests_without_idle_spinning() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);
    let server =
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok".into(), move |req| {
            calls_ref.fetch_add(1, Ordering::SeqCst);
            GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: Some(req.node_id),
                data: None,
            }
        })
        .expect("bind gate socket");

    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(
        server.accept_loops_for_test(),
        1,
        "idle server must block in accept() with zero polling wakeups"
    );

    let resp = send_gate_request(
        server.path(),
        &GateSocketRequest {
            token: "tok".to_string(),
            mode: GateMcpMode::Node,
            run_id: 9,
            node_id: "gate-block".to_string(),
            attempt: 1,
            member_id: None,
            action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
                decision: "pass".to_string(),
                summary: "ok".to_string(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
            }),
        },
        Duration::from_secs(2),
    )
    .expect("blocking accept handles request");
    assert!(resp.accepted);
    assert_eq!(resp.message.as_deref(), Some("gate-block"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn gate_mcp_drop_without_clients_exits_promptly_and_removes_socket() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let server = WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok".into(), |_| {
        panic!("drop wakeup must not invoke handler")
    })
    .expect("bind gate socket");
    let handled_streams = server.handled_streams_handle_for_test();
    assert!(sock_path.exists());

    let started = Instant::now();
    drop(server);
    assert!(
        started.elapsed() < Duration::from_millis(200),
        "drop must wake blocking accept and join promptly"
    );
    assert_eq!(
        handled_streams.load(Ordering::SeqCst),
        0,
        "drop wakeup stream must break before handle_client_stream"
    );
    assert!(!sock_path.exists());
}

#[test]
fn gate_mcp_drop_after_external_takeover_does_not_connect_or_remove_new_socket() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let old_server =
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok-old".into(), |_| ok_outcome())
            .expect("bind old server");

    fs::remove_file(&sock_path).expect("unlink old socket");
    let takeover = UnixListener::bind(&sock_path).expect("bind takeover listener");
    takeover.set_nonblocking(true).expect("set nonblocking");

    let started = Instant::now();
    drop(old_server);
    assert!(started.elapsed() < Duration::from_millis(200));
    assert!(sock_path.exists(), "must not remove takeover socket");
    assert!(
        matches!(takeover.accept(), Err(err) if err.kind() == ErrorKind::WouldBlock),
        "old server drop must not connect to takeover socket"
    );

    let _client = UnixStream::connect(&sock_path).expect("takeover listener still accepts");
    assert!(takeover.accept().is_ok());
    drop(takeover);

    let new_server =
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok-new".into(), |_| ok_outcome())
            .expect("bind new server");
    let resp = send_gate_request(
        new_server.path(),
        &GateSocketRequest {
            token: "tok-new".to_string(),
            mode: GateMcpMode::Node,
            run_id: 12,
            node_id: "node-new".to_string(),
            attempt: 1,
            member_id: None,
            action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
                decision: "pass".to_string(),
                summary: "new ok".to_string(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
            }),
        },
        Duration::from_secs(2),
    )
    .expect("new server handles request");
    assert!(resp.accepted);
}
