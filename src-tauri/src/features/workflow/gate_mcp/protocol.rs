use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::directive_tools::{directive_tool_definitions, parse_directive_tool_action};
use super::socket::GateSocketAction;

pub use super::directive_tools::{
    COMPLETE_DIRECTIVE_TOOL_NAME, CREATE_CHILD_ISSUE_TOOL_NAME,
    DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME, GET_RUN_STATUS_TOOL_NAME, PROPOSE_PLAN_REVISION_TOOL_NAME,
    RERUN_WORKFLOW_NODE_TOOL_NAME,
};

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const SUBMIT_GATE_RESULT_TOOL_NAME: &str = "submit_gate_result";
const MAX_SUMMARY_CHARS: usize = 4000;
const MAX_ACTION_REQUIRED_CHARS: usize = 2000;
const MAX_BLOCKING_LOCATION_CHARS: usize = 500;
const MAX_ARRAY_ITEMS: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GateMcpMode {
    #[default]
    Node,
    Directive,
}

impl GateMcpMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Directive => "directive",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateSubmissionPayload {
    pub decision: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_required: Option<String>,
    #[serde(default)]
    pub artifacts: Vec<String>,
    #[serde(default)]
    pub findings: Vec<GateSubmissionFinding>,
    #[serde(default)]
    pub blocking: Vec<GateSubmissionBlockingItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateSubmissionBlockingItem {
    pub category: String,
    pub location: String,
    pub blocking: bool,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix_requirement: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateSubmissionFinding {
    pub severity: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateSubmissionOutcome {
    pub accepted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

pub fn handle_json_rpc_line<F>(line: &str, mut submit: F) -> Option<String>
where
    F: FnMut(GateSubmissionPayload) -> Result<GateSubmissionOutcome, String>,
{
    handle_json_rpc_line_with_mode(line, GateMcpMode::Node, |action| match action {
        GateSocketAction::SubmitGateResult(payload) => submit(payload),
        _ => Err("unsupported action in node mode".to_string()),
    })
}

pub fn handle_json_rpc_line_with_mode<F>(
    line: &str,
    mode: GateMcpMode,
    mut dispatch: F,
) -> Option<String>
where
    F: FnMut(GateSocketAction) -> Result<GateSubmissionOutcome, String>,
{
    let value: Value = match serde_json::from_str(line.trim()) {
        Ok(value) => value,
        Err(err) => return Some(rpc_err(Value::Null, -32700, format!("Parse error: {err}"))),
    };
    let Some(obj) = value.as_object() else {
        return Some(rpc_err(
            Value::Null,
            -32600,
            "Invalid Request: expected object.",
        ));
    };
    let id = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(rpc_err(
            id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: missing method.",
        ));
    };
    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(rpc_err(
            id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: jsonrpc must be 2.0.",
        ));
    }
    let Some(resp_id) = id else {
        return None;
    };
    match method {
        "initialize" => Some(rpc_ok(
            resp_id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "redwhisk-gate-mcp", "version": env!("CARGO_PKG_VERSION") }
            }),
        )),
        "ping" => Some(rpc_ok(resp_id, json!({}))),
        "tools/list" => {
            let tools = match mode {
                GateMcpMode::Node => vec![submit_gate_result_tool()],
                GateMcpMode::Directive => directive_tool_definitions(),
            };
            Some(rpc_ok(resp_id, json!({ "tools": tools })))
        }
        "tools/call" => Some(handle_tools_call(
            resp_id,
            mode,
            obj.get("params"),
            &mut dispatch,
        )),
        other => Some(rpc_err(
            resp_id,
            -32601,
            format!("Method not found: {other}"),
        )),
    }
}

fn handle_tools_call<F>(
    id: Value,
    mode: GateMcpMode,
    params: Option<&Value>,
    dispatch: &mut F,
) -> String
where
    F: FnMut(GateSocketAction) -> Result<GateSubmissionOutcome, String>,
{
    let Some(params_obj) = params.and_then(Value::as_object) else {
        return rpc_err(id, -32602, "Invalid params: expected object.");
    };
    let Some(name) = params_obj.get("name").and_then(Value::as_str) else {
        return rpc_err(id, -32602, "Invalid params: missing tool name.");
    };
    let empty_args = Value::Object(Map::new());
    let args = params_obj.get("arguments").unwrap_or(&empty_args);

    let action = match mode {
        GateMcpMode::Node => {
            if name != SUBMIT_GATE_RESULT_TOOL_NAME {
                return rpc_err(
                    id,
                    -32602,
                    format!("Unknown or disallowed tool in node mode: {name}"),
                );
            }
            match validate_submit_gate_arguments(args) {
                Ok(payload) => GateSocketAction::SubmitGateResult(payload),
                Err((code, msg)) => return tool_err(id, code, msg),
            }
        }
        GateMcpMode::Directive => match parse_directive_tool_action(name, args) {
            Ok(Some(action)) => action,
            Ok(None) => {
                return rpc_err(
                    id,
                    -32602,
                    format!("Unknown or disallowed tool in directive mode: {name}"),
                );
            }
            Err(msg) => return tool_err(id, "invalidArguments", msg),
        },
    };

    match dispatch(action) {
        Ok(outcome) => tool_result(id, &outcome, !outcome.accepted),
        Err(err) => tool_err(id, "socketError", err),
    }
}

fn validate_submit_gate_arguments(
    arguments: &Value,
) -> Result<GateSubmissionPayload, (&'static str, String)> {
    let invalid = |msg: String| ("invalidArguments", msg);
    let map = arguments
        .as_object()
        .ok_or_else(|| invalid("arguments must be a JSON object".to_string()))?;
    for key in map.keys() {
        if !matches!(
            key.as_str(),
            "decision" | "summary" | "actionRequired" | "artifacts" | "findings" | "blocking"
        ) {
            return Err(invalid(format!("unexpected property in arguments: {key}")));
        }
    }
    let decision = map
        .get("decision")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| invalid("decision is required".to_string()))?;
    if !matches!(decision, "pass" | "rework" | "fail" | "human") {
        return Err(invalid(format!("invalid decision: {decision}")));
    }
    let raw_summary = map
        .get("summary")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("summary is required".to_string()))?;
    let summary = truncate_trimmed(raw_summary, MAX_SUMMARY_CHARS)
        .ok_or_else(|| invalid("summary must not be empty".to_string()))?;
    let action_required =
        opt_trimmed_str(map.get("actionRequired"), "actionRequired").map_err(invalid)?;
    if decision == "human" && action_required.is_none() {
        return Err(invalid(
            "actionRequired is required when decision is human".to_string(),
        ));
    }
    let artifacts = parse_artifacts(map.get("artifacts")).map_err(invalid)?;
    let findings = parse_findings(map.get("findings")).map_err(invalid)?;
    let blocking = parse_blocking(map.get("blocking")).map_err(invalid)?;
    if decision == "rework" && !blocking.iter().any(|item| item.blocking) {
        return Err((
            "gateBlockingRequired",
            "rework decision requires at least one blocking item with blocking=true".to_string(),
        ));
    }
    Ok(GateSubmissionPayload {
        decision: decision.to_string(),
        summary,
        action_required,
        artifacts,
        findings,
        blocking,
    })
}

pub(super) fn opt_trimmed_str(raw: Option<&Value>, field: &str) -> Result<Option<String>, String> {
    opt_trimmed_str_with_max(raw, field, MAX_ACTION_REQUIRED_CHARS)
}

pub(super) fn opt_trimmed_str_with_max(
    raw: Option<&Value>,
    field: &str,
    max_chars: usize,
) -> Result<Option<String>, String> {
    match raw {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(truncate_trimmed(s, max_chars)),
        Some(_) => Err(format!("{field} must be a string")),
    }
}

pub(super) fn parse_artifacts(raw: Option<&Value>) -> Result<Vec<String>, String> {
    let Some(items) = raw.filter(|v| !v.is_null()) else {
        return Ok(Vec::new());
    };
    let items = items
        .as_array()
        .ok_or("artifacts must be an array of strings")?;
    if items.len() > MAX_ARRAY_ITEMS {
        return Err("artifacts exceeds maximum of 50 items".to_string());
    }
    items
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or_else(|| "each artifact must be a non-empty string".to_string())
        })
        .collect()
}

fn parse_findings(raw: Option<&Value>) -> Result<Vec<GateSubmissionFinding>, String> {
    let Some(items) = raw.filter(|v| !v.is_null()) else {
        return Ok(Vec::new());
    };
    let items = items.as_array().ok_or("findings must be an array")?;
    if items.len() > MAX_ARRAY_ITEMS {
        return Err("findings exceeds maximum of 50 items".to_string());
    }
    items
        .iter()
        .map(|item| {
            let obj = item.as_object().ok_or("each finding must be an object")?;
            for key in obj.keys() {
                if !matches!(key.as_str(), "severity" | "title" | "evidence") {
                    return Err(format!("unexpected property in finding: {key}"));
                }
            }
            let severity = obj
                .get("severity")
                .and_then(Value::as_str)
                .map(str::trim)
                .ok_or("finding.severity is required")?;
            if !matches!(severity, "info" | "warn" | "error") {
                return Err(format!("invalid finding.severity: {severity}"));
            }
            let title = obj
                .get("title")
                .and_then(Value::as_str)
                .and_then(|s| truncate_trimmed(s, MAX_ACTION_REQUIRED_CHARS))
                .ok_or("finding.title is required")?;
            let evidence = opt_trimmed_str(obj.get("evidence"), "finding.evidence")?;
            Ok(GateSubmissionFinding {
                severity: severity.to_string(),
                title,
                evidence,
            })
        })
        .collect()
}

fn parse_blocking(raw: Option<&Value>) -> Result<Vec<GateSubmissionBlockingItem>, String> {
    let Some(items) = raw.filter(|v| !v.is_null()) else {
        return Ok(Vec::new());
    };
    let items = items.as_array().ok_or("blocking must be an array")?;
    if items.len() > MAX_ARRAY_ITEMS {
        return Err("blocking exceeds maximum of 50 items".to_string());
    }
    items
        .iter()
        .map(|item| {
            let obj = item
                .as_object()
                .ok_or("each blocking item must be an object")?;
            for key in obj.keys() {
                if !matches!(
                    key.as_str(),
                    "category" | "location" | "blocking" | "message" | "fixRequirement"
                ) {
                    return Err(format!("unexpected property in blocking item: {key}"));
                }
            }
            let category = obj
                .get("category")
                .and_then(Value::as_str)
                .map(str::trim)
                .ok_or("blocking.category is required")?;
            if !matches!(
                category,
                "correctness" | "spec" | "test_quality" | "docs" | "evidence" | "other"
            ) {
                return Err(format!("invalid blocking.category: {category}"));
            }
            let location = obj
                .get("location")
                .and_then(Value::as_str)
                .and_then(|s| truncate_trimmed(s, MAX_BLOCKING_LOCATION_CHARS))
                .ok_or("blocking.location is required")?;
            let blocking = obj
                .get("blocking")
                .and_then(Value::as_bool)
                .ok_or("blocking.blocking must be a boolean")?;
            let message = obj
                .get("message")
                .and_then(Value::as_str)
                .and_then(|s| truncate_trimmed(s, MAX_ACTION_REQUIRED_CHARS))
                .ok_or("blocking.message is required")?;
            let fix_requirement =
                opt_trimmed_str(obj.get("fixRequirement"), "blocking.fixRequirement")?;
            Ok(GateSubmissionBlockingItem {
                category: category.to_string(),
                location,
                blocking,
                message,
                fix_requirement,
            })
        })
        .collect()
}

pub(super) fn truncate_trimmed(raw: &str, max_chars: usize) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.chars().take(max_chars).collect())
}

fn submit_gate_result_tool() -> Value {
    json!({
        "name": SUBMIT_GATE_RESULT_TOOL_NAME,
        "description": "Submit the structured workflow gate decision and summary for the current workflow node attempt.",
        "inputSchema": {
            "type": "object", "additionalProperties": false, "required": ["decision", "summary"],
            "properties": {
                "decision": { "type": "string", "enum": ["pass", "rework", "fail", "human"] },
                "summary": { "type": "string", "minLength": 1, "maxLength": MAX_SUMMARY_CHARS },
                "actionRequired": { "type": "string", "maxLength": MAX_ACTION_REQUIRED_CHARS },
                "artifacts": { "type": "array", "maxItems": MAX_ARRAY_ITEMS, "items": { "type": "string" } },
                "findings": {
                    "type": "array", "maxItems": MAX_ARRAY_ITEMS,
                    "items": {
                        "type": "object", "additionalProperties": false, "required": ["severity", "title"],
                        "properties": {
                            "severity": { "type": "string", "enum": ["info", "warn", "error"] },
                            "title": { "type": "string" }, "evidence": { "type": "string" }
                        }
                    }
                },
                "blocking": {
                    "type": "array", "maxItems": MAX_ARRAY_ITEMS,
                    "items": {
                        "type": "object", "additionalProperties": false,
                        "required": ["category", "location", "blocking", "message"],
                        "properties": {
                            "category": { "type": "string", "enum": ["correctness", "spec", "test_quality", "docs", "evidence", "other"] },
                            "location": { "type": "string", "minLength": 1, "maxLength": MAX_BLOCKING_LOCATION_CHARS },
                            "blocking": { "type": "boolean" },
                            "message": { "type": "string", "minLength": 1, "maxLength": MAX_ACTION_REQUIRED_CHARS },
                            "fixRequirement": { "type": "string", "maxLength": MAX_ACTION_REQUIRED_CHARS }
                        }
                    }
                }
            }
        }
    })
}

fn tool_err(id: Value, code: &str, msg: String) -> String {
    tool_result(
        id,
        &GateSubmissionOutcome {
            accepted: false,
            error_code: Some(code.into()),
            message: Some(msg),
            data: None,
        },
        true,
    )
}

fn tool_result(id: Value, outcome: &GateSubmissionOutcome, is_error: bool) -> String {
    let text = serde_json::to_string(outcome).unwrap_or_else(|_| "{}".to_string());
    rpc_ok(
        id,
        json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }),
    )
}

fn rpc_ok(id: Value, result: Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
}

fn rpc_err(id: Value, code: i64, message: impl Into<String>) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message.into() } })
        .to_string()
}
