use serde_json::{json, Value};

use super::protocol::{
    handle_json_rpc_line, GateSubmissionOutcome, GateSubmissionPayload,
    SUBMIT_GATE_RESULT_TOOL_NAME,
};

fn rpc_submit(args: Value) -> (Value, Option<GateSubmissionPayload>) {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": SUBMIT_GATE_RESULT_TOOL_NAME, "arguments": args }
    })
    .to_string();
    let mut captured = None;
    let raw = handle_json_rpc_line(&req, |payload| {
        captured = Some(payload);
        Ok(GateSubmissionOutcome {
            accepted: true,
            error_code: None,
            message: None,
            data: None,
        })
    })
    .expect("json-rpc response");
    (serde_json::from_str(&raw).expect("valid json"), captured)
}

fn parse_tool_outcome(resp: &Value) -> GateSubmissionOutcome {
    let text = resp["result"]["content"][0]["text"]
        .as_str()
        .expect("tool content text");
    serde_json::from_str(text).expect("outcome json")
}

#[test]
fn protocol_rework_requires_blocking_true_and_validates_blocking_schema() {
    let list_raw = handle_json_rpc_line(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        |_| unreachable!(),
    )
    .expect("tools/list response");
    let list: Value = serde_json::from_str(&list_raw).expect("valid list json");
    let props = &list["result"]["tools"][0]["inputSchema"]["properties"];
    let blocking_schema = &props["blocking"];
    assert_eq!(blocking_schema["type"], "array");
    assert_eq!(blocking_schema["maxItems"], 50);
    assert_eq!(blocking_schema["items"]["additionalProperties"], false);
    assert_eq!(
        blocking_schema["items"]["required"],
        json!(["category", "location", "blocking", "message"])
    );
    assert_eq!(
        blocking_schema["items"]["properties"]["category"]["enum"],
        json!([
            "correctness",
            "spec",
            "test_quality",
            "docs",
            "evidence",
            "other"
        ])
    );
    assert!(props["findings"].is_object());

    for args in [
        json!({"decision": "rework", "summary": "missing field"}),
        json!({"decision": "rework", "summary": "null field", "blocking": null}),
        json!({"decision": "rework", "summary": "empty", "blocking": []}),
        json!({
            "decision": "rework",
            "summary": "only notes",
            "blocking": [{"category": "docs", "location": "README.md:1", "blocking": false, "message": "nit"}]
        }),
    ] {
        let (resp, captured) = rpc_submit(args);
        assert!(captured.is_none());
        assert_eq!(resp["result"]["isError"], true, "{resp}");
        assert_eq!(
            parse_tool_outcome(&resp).error_code.as_deref(),
            Some("gateBlockingRequired"),
            "{resp}"
        );
    }

    let bad_blocking_cases = [
        json!("not-an-array"),
        json!(vec![
            json!({"category":"spec","location":"a:1","blocking":true,"message":"m"});
            51
        ]),
        json!(["not-an-object"]),
        json!([{"category":"spec","location":"a:1","blocking":true,"message":"m","extra":1}]),
        json!([{"location":"a:1","blocking":true,"message":"m"}]),
        json!([{"category":"style","location":"a:1","blocking":true,"message":"m"}]),
        json!([{"category":123,"location":"a:1","blocking":true,"message":"m"}]),
        json!([{"category":"spec","blocking":true,"message":"m"}]),
        json!([{"category":"spec","location":"   ","blocking":true,"message":"m"}]),
        json!([{"category":"spec","location":123,"blocking":true,"message":"m"}]),
        json!([{"category":"spec","location":"a:1","message":"m"}]),
        json!([{"category":"spec","location":"a:1","blocking":"true","message":"m"}]),
        json!([{"category":"spec","location":"a:1","blocking":true}]),
        json!([{"category":"spec","location":"a:1","blocking":true,"message":"   "}]),
        json!([{"category":"spec","location":"a:1","blocking":true,"message":42}]),
        json!([{"category":"spec","location":"a:1","blocking":true,"message":"m","fixRequirement":99}]),
    ];
    for bad in bad_blocking_cases {
        for decision in ["rework", "pass"] {
            let (resp, captured) = rpc_submit(json!({
                "decision": decision,
                "summary": "validate",
                "blocking": bad,
            }));
            assert!(captured.is_none());
            assert_eq!(resp["result"]["isError"], true, "{decision} {bad} {resp}");
            assert_eq!(
                parse_tool_outcome(&resp).error_code.as_deref(),
                Some("invalidArguments"),
                "{decision} {bad} {resp}"
            );
        }
    }

    let (pass_ok, pass_cap) = rpc_submit(json!({"decision": "pass", "summary": "ok"}));
    assert_eq!(pass_ok["result"]["isError"], false);
    assert!(pass_cap.expect("pass payload").blocking.is_empty());

    let (pass_null, pass_null_cap) =
        rpc_submit(json!({"decision": "pass", "summary": "ok", "blocking": null}));
    assert_eq!(pass_null["result"]["isError"], false);
    assert!(pass_null_cap
        .expect("pass null payload")
        .blocking
        .is_empty());

    let (exact_ok, exact_cap) = rpc_submit(json!({
        "decision": "rework",
        "summary": "fifty items",
        "blocking": vec![json!({"category":"other","location":"a.rs:1","blocking":true,"message":"fix"}); 50],
    }));
    assert_eq!(exact_ok["result"]["isError"], false);
    assert_eq!(exact_cap.expect("50 items").blocking.len(), 50);

    let (rw_ok, rw_cap) = rpc_submit(json!({
        "decision": "rework",
        "summary": "fix bugs",
        "blocking": [
            {
                "category": "correctness",
                "location": "x".repeat(600),
                "blocking": true,
                "message": "m".repeat(2200),
                "fixRequirement": "f".repeat(2300)
            },
            {
                "category": "docs",
                "location": "README.md:3",
                "blocking": false,
                "message": "polish",
                "fixRequirement": "   "
            },
            {
                "category": "evidence",
                "location": "log.txt:1",
                "blocking": true,
                "message": "missing output",
                "fixRequirement": null
            }
        ]
    }));
    assert_eq!(rw_ok["result"]["isError"], false);
    let items = rw_cap.expect("captured rework").blocking;
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].location.chars().count(), 500);
    assert_eq!(items[0].message.chars().count(), 2000);
    assert_eq!(
        items[0]
            .fix_requirement
            .as_deref()
            .map(|s| s.chars().count()),
        Some(2000)
    );
    assert_eq!(items[1].fix_requirement, None);
    assert_eq!(items[2].fix_requirement, None);
}
