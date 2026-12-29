use std::io::Cursor;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::protocol::{
    handle_json_rpc_line_with_mode, GateMcpMode, GateSubmissionOutcome,
    COMPLETE_DIRECTIVE_TOOL_NAME, CREATE_CHILD_ISSUE_TOOL_NAME,
    DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME, GET_RUN_STATUS_TOOL_NAME, PROPOSE_PLAN_REVISION_TOOL_NAME,
    RERUN_WORKFLOW_NODE_TOOL_NAME, SUBMIT_GATE_RESULT_TOOL_NAME,
};
use super::server::{
    run_gate_mcp_stdio, GateMcpProcessEnv, ENV_DIRECTIVE_MEMBER_ID, ENV_GATE_MODE, ENV_GATE_SOCKET,
    ENV_GATE_TOKEN, ENV_WORKFLOW_ATTEMPT, ENV_WORKFLOW_NODE_ID, ENV_WORKFLOW_RUN_ID,
};
use super::socket::{
    send_gate_request, workflow_gate_socket_path, GateSocketAction, GateSocketRequest,
    WorkflowGateSocketServer,
};

fn parse_resp(raw: Option<String>) -> Value {
    let text = raw.expect("expected json-rpc response");
    serde_json::from_str(&text).expect("valid response json")
}

#[test]
fn gate_mcp_env_parses_gate_mode_default_node_and_directive_and_rejects_invalid() {
    let default_env = GateMcpProcessEnv::from_lookup(|key| match key {
        ENV_GATE_SOCKET => Some("/tmp/gate.sock".to_string()),
        ENV_GATE_TOKEN => Some("tok".to_string()),
        ENV_WORKFLOW_RUN_ID => Some("1".to_string()),
        ENV_WORKFLOW_NODE_ID => Some("node-1".to_string()),
        ENV_WORKFLOW_ATTEMPT => Some("1".to_string()),
        _ => None,
    })
    .expect("default gate mode");
    assert_eq!(default_env.gate_mode, GateMcpMode::Node);
    assert_eq!(default_env.directive_member_id, None);

    let directive_env = GateMcpProcessEnv::from_lookup(|key| match key {
        ENV_GATE_SOCKET => Some("/tmp/gate.sock".to_string()),
        ENV_GATE_TOKEN => Some("tok".to_string()),
        ENV_WORKFLOW_RUN_ID => Some("1".to_string()),
        ENV_WORKFLOW_NODE_ID => Some("directive".to_string()),
        ENV_WORKFLOW_ATTEMPT => Some("2".to_string()),
        ENV_GATE_MODE => Some("directive".to_string()),
        ENV_DIRECTIVE_MEMBER_ID => Some("42".to_string()),
        _ => None,
    })
    .expect("directive gate mode");
    assert_eq!(directive_env.gate_mode, GateMcpMode::Directive);
    assert_eq!(directive_env.directive_member_id, Some(42));

    let invalid = GateMcpProcessEnv::from_lookup(|key| match key {
        ENV_GATE_SOCKET => Some("/tmp/gate.sock".to_string()),
        ENV_GATE_TOKEN => Some("tok".to_string()),
        ENV_WORKFLOW_RUN_ID => Some("1".to_string()),
        ENV_WORKFLOW_NODE_ID => Some("node-1".to_string()),
        ENV_WORKFLOW_ATTEMPT => Some("1".to_string()),
        ENV_GATE_MODE => Some("admin".to_string()),
        _ => None,
    });
    assert!(invalid.is_err(), "unknown REDWHISK_GATE_MODE must fail");
}

#[test]
fn gate_mcp_node_mode_lists_only_submit_gate_result_and_rejects_directive_tools() {
    let list_req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let list_resp = parse_resp(handle_json_rpc_line_with_mode(
        list_req,
        GateMcpMode::Node,
        |_| unreachable!(),
    ));
    let tools = list_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0]["name"], SUBMIT_GATE_RESULT_TOOL_NAME);

    for tool_name in [
        GET_RUN_STATUS_TOOL_NAME,
        CREATE_CHILD_ISSUE_TOOL_NAME,
        PROPOSE_PLAN_REVISION_TOOL_NAME,
        DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME,
        RERUN_WORKFLOW_NODE_TOOL_NAME,
        COMPLETE_DIRECTIVE_TOOL_NAME,
    ] {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": tool_name, "arguments": {} }
        })
        .to_string();
        let resp = parse_resp(handle_json_rpc_line_with_mode(
            &req,
            GateMcpMode::Node,
            |_| unreachable!(),
        ));
        assert_eq!(
            resp["error"]["code"], -32602,
            "node mode must reject {tool_name}: {resp}"
        );
    }
}

#[test]
fn gate_mcp_directive_mode_lists_six_controlled_tools_and_blocks_submit_gate_result() {
    let list_req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let list_resp = parse_resp(handle_json_rpc_line_with_mode(
        list_req,
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    let tools = list_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    let names: Vec<&str> = tools
        .iter()
        .map(|t| t["name"].as_str().expect("tool name"))
        .collect();
    assert_eq!(
        names,
        vec![
            GET_RUN_STATUS_TOOL_NAME,
            CREATE_CHILD_ISSUE_TOOL_NAME,
            PROPOSE_PLAN_REVISION_TOOL_NAME,
            DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME,
            RERUN_WORKFLOW_NODE_TOOL_NAME,
            COMPLETE_DIRECTIVE_TOOL_NAME,
        ]
    );

    let forbidden = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "method": "tools/call",
        "params": {
            "name": SUBMIT_GATE_RESULT_TOOL_NAME,
            "arguments": { "decision": "pass", "summary": "should fail" }
        }
    })
    .to_string();
    let resp = parse_resp(handle_json_rpc_line_with_mode(
        &forbidden,
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    assert_eq!(resp["error"]["code"], -32602, "{resp}");
}

#[test]
fn gate_mcp_directive_mode_routes_all_five_tools_over_socket_and_enforces_mode_isolation() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);

    let server = WorkflowGateSocketServer::bind_with_handler(
        &sock_path,
        "dir-secret-token".to_string(),
        move |req| {
            calls_ref.fetch_add(1, Ordering::SeqCst);
            let label = match &req.action {
                GateSocketAction::GetRunStatus => "status",
                GateSocketAction::CreateChildIssue(_) => "child",
                GateSocketAction::ProposePlanRevision(_) => "revision",
                GateSocketAction::DispatchMemberDirective(_) => "dispatch",
                GateSocketAction::RerunWorkflowNode(_) => "rerun",
                GateSocketAction::CompleteDirective(_) => "complete",
                GateSocketAction::SubmitGateResult(_) => "submit",
            };
            GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: Some(format!("{label}:run={}", req.run_id)),
                data: Some(json!({ "action": label, "memberId": req.member_id })),
            }
        },
    )
    .expect("bind gate socket");

    // Socket boundary must reject cross-mode requests before calling handler
    let bad_node_action = send_gate_request(
        server.path(),
        &GateSocketRequest {
            token: "dir-secret-token".to_string(),
            mode: GateMcpMode::Node,
            run_id: 12,
            node_id: "n1".to_string(),
            attempt: 1,
            member_id: None,
            action: GateSocketAction::GetRunStatus,
        },
        std::time::Duration::from_secs(2),
    )
    .expect("socket response");
    assert!(!bad_node_action.accepted);
    assert_eq!(bad_node_action.error_code.as_deref(), Some("modeMismatch"));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    let rpc_lines = [
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":GET_RUN_STATUS_TOOL_NAME,"arguments":{}}}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":CREATE_CHILD_ISSUE_TOOL_NAME,"arguments":{"title":"Sub task","stage":1}}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":PROPOSE_PLAN_REVISION_TOOL_NAME,"arguments":{"reason":"Add review","operations":[{"kind":"skip_node","nodeId":"n2"}]}}}),
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME,"arguments":{"targetMemberId":7,"prompt":"Please review"}}}),
        json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":COMPLETE_DIRECTIVE_TOOL_NAME,"arguments":{"summary":"Done","artifacts":["out.md"]}}}),
    ]
    .into_iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join("\n")
        + "\n";

    let mut out = Vec::new();
    let env = GateMcpProcessEnv {
        socket_path: server.path().to_string_lossy().into_owned(),
        token: "dir-secret-token".to_string(),
        run_id: 12,
        node_id: "directive".to_string(),
        attempt: 1,
        gate_mode: GateMcpMode::Directive,
        directive_member_id: Some(5),
    };
    assert_eq!(
        run_gate_mcp_stdio(Cursor::new(rpc_lines.as_bytes()), &mut out, &env),
        0
    );
    assert_eq!(calls.load(Ordering::SeqCst), 5);
    let responses: Vec<Value> = String::from_utf8(out)
        .expect("utf8")
        .lines()
        .map(|line| serde_json::from_str(line).expect("json line"))
        .collect();
    assert_eq!(responses.len(), 5);
    for resp in responses {
        assert_eq!(resp["result"]["isError"], false, "{resp}");
    }
}

#[test]
fn create_child_issue_preserves_description_up_to_max_prompt_chars() {
    let long_desc = "a".repeat(2500);
    let req = json!({
        "jsonrpc": "2.0",
        "id": 10,
        "method": "tools/call",
        "params": {
            "name": CREATE_CHILD_ISSUE_TOOL_NAME,
            "arguments": {
                "title": "Long description child",
                "description": long_desc
            }
        }
    })
    .to_string();
    let mut captured_len = 0usize;
    let resp = parse_resp(handle_json_rpc_line_with_mode(
        &req,
        GateMcpMode::Directive,
        |action| {
            if let GateSocketAction::CreateChildIssue(args) = action {
                captured_len = args.description.as_deref().map_or(0, str::len);
            }
            Ok(GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: None,
                data: None,
            })
        },
    ));
    assert_eq!(resp["result"]["isError"], false, "{resp}");
    assert_eq!(captured_len, 2500);
}

#[test]
fn gate_mcp_directive_exposes_rerun_workflow_node_schema_and_validates_args() {
    let list_req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let list_resp = parse_resp(handle_json_rpc_line_with_mode(
        list_req,
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    let tools = list_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    let rerun_tool = tools
        .iter()
        .find(|t| t["name"] == "rerun_workflow_node")
        .expect("tools/list must include rerun_workflow_node");
    assert_eq!(
        rerun_tool["inputSchema"]["required"],
        json!(["targetNodeId"])
    );
    assert_eq!(rerun_tool["inputSchema"]["additionalProperties"], false);

    let node_mode_resp = parse_resp(handle_json_rpc_line_with_mode(
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "rerun_workflow_node",
                "arguments": { "targetNodeId": "n1" }
            }
        })
        .to_string(),
        GateMcpMode::Node,
        |_| unreachable!(),
    ));
    assert_eq!(node_mode_resp["error"]["code"], -32602);

    let empty_target = parse_resp(handle_json_rpc_line_with_mode(
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "rerun_workflow_node",
                "arguments": { "targetNodeId": "   " }
            }
        })
        .to_string(),
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    assert_eq!(empty_target["result"]["isError"], true);

    let extra_field = parse_resp(handle_json_rpc_line_with_mode(
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": RERUN_WORKFLOW_NODE_TOOL_NAME,
                "arguments": { "targetNodeId": "n1", "unknown": 1 }
            }
        })
        .to_string(),
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    assert_eq!(extra_field["result"]["isError"], true);

    let too_long_reason = parse_resp(handle_json_rpc_line_with_mode(
        &json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": RERUN_WORKFLOW_NODE_TOOL_NAME,
                "arguments": { "targetNodeId": "n1", "reason": "r".repeat(2001) }
            }
        })
        .to_string(),
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    assert_eq!(too_long_reason["result"]["isError"], true);

    let bad_node_socket_action = {
        let tmp = tempfile::tempdir().expect("tempdir");
        let server = WorkflowGateSocketServer::bind_with_handler(
            &workflow_gate_socket_path(tmp.path()),
            "dir-secret-token".to_string(),
            |_| unreachable!(),
        )
        .expect("bind gate socket");
        send_gate_request(
            server.path(),
            &GateSocketRequest {
                token: "dir-secret-token".to_string(),
                mode: GateMcpMode::Node,
                run_id: 1,
                node_id: "n1".to_string(),
                attempt: 1,
                member_id: None,
                action: GateSocketAction::RerunWorkflowNode(
                    super::socket::DirectiveRerunWorkflowNodeArgs {
                        target_node_id: "n1".to_string(),
                        reason: None,
                    },
                ),
            },
            std::time::Duration::from_secs(2),
        )
        .expect("socket response")
    };
    assert!(!bad_node_socket_action.accepted);
    assert_eq!(
        bad_node_socket_action.error_code.as_deref(),
        Some("modeMismatch")
    );
}

#[test]
fn gate_mcp_directive_descriptions_require_user_facing_natural_language_summaries() {
    let list_req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let list_resp = parse_resp(handle_json_rpc_line_with_mode(
        list_req,
        GateMcpMode::Directive,
        |_| unreachable!(),
    ));
    let tools = list_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    let complete = tools
        .iter()
        .find(|t| t["name"] == COMPLETE_DIRECTIVE_TOOL_NAME)
        .expect("complete_directive tool");
    let complete_desc = complete["description"].as_str().expect("description");
    let summary_desc = complete["inputSchema"]["properties"]["summary"]["description"]
        .as_str()
        .expect("summary description");
    let rerun = tools
        .iter()
        .find(|t| t["name"] == RERUN_WORKFLOW_NODE_TOOL_NAME)
        .expect("rerun_workflow_node tool");
    let rerun_desc = rerun["description"].as_str().expect("description");

    assert!(
        complete_desc.contains("natural language"),
        "{complete_desc}"
    );
    assert!(complete_desc.contains("end user"), "{complete_desc}");
    assert!(complete_desc.contains("internal fields"), "{complete_desc}");
    assert!(summary_desc.contains("natural-language"), "{summary_desc}");
    assert!(
        summary_desc.contains("runId=")
            && summary_desc.contains("revision=")
            && summary_desc.contains("activeNodeId=")
            && summary_desc.contains("attempt=")
            && summary_desc.contains("nd-*"),
        "{summary_desc}"
    );
    assert!(
        rerun_desc.contains("natural language") && rerun_desc.contains("end user"),
        "{rerun_desc}"
    );
}
