use serde_json::{json, Value};

use super::protocol::{handle_json_rpc_line, SUBMIT_GATE_RESULT_TOOL_NAME};

fn parse_resp(raw: Option<String>) -> Value {
    let text = raw.expect("expected json-rpc response");
    serde_json::from_str(&text).expect("valid response json")
}

#[test]
fn gate_mcp_protocol_rejects_non_object_missing_method_bad_version_and_invalid_human_action() {
    let array_err = parse_resp(handle_json_rpc_line("[]", |_| unreachable!()));
    assert_eq!(array_err["error"]["code"], -32600);

    let missing_method = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":10}"#,
        |_| unreachable!(),
    ));
    assert_eq!(missing_method["id"], 10);
    assert_eq!(missing_method["error"]["code"], -32600);

    let bad_version = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"1.0","id":11,"method":"ping"}"#,
        |_| unreachable!(),
    ));
    assert_eq!(bad_version["id"], 11);
    assert_eq!(bad_version["error"]["code"], -32600);

    let missing_params = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":12,"method":"tools/call"}"#,
        |_| unreachable!(),
    ));
    assert_eq!(missing_params["id"], 12);
    assert_eq!(missing_params["error"]["code"], -32602);

    let missing_name = parse_resp(handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"arguments":{}}}"#,
        |_| unreachable!(),
    ));
    assert_eq!(missing_name["id"], 13);
    assert_eq!(missing_name["error"]["code"], -32602);

    for bad_action in [json!("   "), json!(123)] {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 14,
            "method": "tools/call",
            "params": {
                "name": SUBMIT_GATE_RESULT_TOOL_NAME,
                "arguments": {
                    "decision": "human",
                    "summary": "need decision",
                    "actionRequired": bad_action
                }
            }
        })
        .to_string();
        let resp = parse_resp(handle_json_rpc_line(&req, |_| unreachable!()));
        assert_eq!(resp["result"]["isError"], true, "{resp}");
    }
}
