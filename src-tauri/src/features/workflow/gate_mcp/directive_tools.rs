use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::types::workflow_directive::PlanRevisionOperation;

use super::protocol::{
    opt_trimmed_str, opt_trimmed_str_with_max, parse_artifacts, truncate_trimmed,
};
use super::socket::GateSocketAction;

pub const GET_RUN_STATUS_TOOL_NAME: &str = "get_run_status";
pub const CREATE_CHILD_ISSUE_TOOL_NAME: &str = "create_child_issue";
pub const PROPOSE_PLAN_REVISION_TOOL_NAME: &str = "propose_plan_revision";
pub const DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME: &str = "dispatch_member_directive";
pub const RERUN_WORKFLOW_NODE_TOOL_NAME: &str = "rerun_workflow_node";
pub const COMPLETE_DIRECTIVE_TOOL_NAME: &str = "complete_directive";

const MAX_PROMPT_CHARS: usize = 4000;
const MAX_TITLE_CHARS: usize = 500;
const MAX_NODE_ID_CHARS: usize = 200;
const MAX_REASON_CHARS: usize = 2000;
const MAX_PLAN_OPS: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveCreateChildIssueArgs {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<i64>,
    #[serde(default)]
    pub label_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveProposePlanRevisionArgs {
    pub reason: String,
    pub operations: Vec<PlanRevisionOperation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveDispatchMemberArgs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_member_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_member_name: Option<String>,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveRerunWorkflowNodeArgs {
    pub target_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectiveCompleteArgs {
    pub summary: String,
    #[serde(default)]
    pub artifacts: Vec<String>,
}

pub(super) fn directive_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": GET_RUN_STATUS_TOOL_NAME,
            "description": "Read current workflow run status, node states, child issues, revision, and available team members.",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {}
            }
        }),
        json!({
            "name": CREATE_CHILD_ISSUE_TOOL_NAME,
            "description": "Create a child issue under the current workflow run's parent issue with optional stage.",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "minLength": 1, "maxLength": MAX_TITLE_CHARS },
                    "description": { "type": "string", "maxLength": MAX_PROMPT_CHARS },
                    "stage": { "type": "integer", "minimum": 0 },
                    "labelIds": { "type": "array", "items": { "type": "integer", "minimum": 1 } }
                }
            }
        }),
        json!({
            "name": PROPOSE_PLAN_REVISION_TOOL_NAME,
            "description": "Propose a versioned revision for pending/unexecuted workflow nodes (requires human approval before applying).",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["reason", "operations"],
                "properties": {
                    "reason": { "type": "string", "minLength": 1, "maxLength": MAX_REASON_CHARS },
                    "operations": { "type": "array", "minItems": 1, "maxItems": MAX_PLAN_OPS, "items": { "type": "object" } }
                }
            }
        }),
        json!({
            "name": DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME,
            "description": "Dispatch a collaboration directive to another team member (subject to ping-pong circuit breaker limits).",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["prompt"],
                "properties": {
                    "targetMemberId": { "type": "integer", "minimum": 1 },
                    "targetMemberName": { "type": "string", "minLength": 1 },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": MAX_PROMPT_CHARS }
                }
            }
        }),
        json!({
            "name": RERUN_WORKFLOW_NODE_TOOL_NAME,
            "description": "Rerun a workflow node (or reopen a completed run from review to rerun from the target node). When reporting the outcome to the end user, state the action and next stage in plain, concise natural language matching the user's directive language without echoing internal node IDs or raw status enums.",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["targetNodeId"],
                "properties": {
                    "targetNodeId": { "type": "string", "minLength": 1, "maxLength": MAX_NODE_ID_CHARS },
                    "reason": { "type": "string", "maxLength": MAX_REASON_CHARS }
                }
            }
        }),
        json!({
            "name": COMPLETE_DIRECTIVE_TOOL_NAME,
            "description": "Report the completion outcome and next stage for the current directive assignment in plain, concise natural language for the end user (matching the user's directive language), plus any artifacts. Do not echo internal fields or raw status enums.",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "required": ["summary"],
                "properties": {
                    "summary": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": MAX_PROMPT_CHARS,
                        "description": "Concise, user-facing natural-language summary matching the user's directive language that states the outcome and next workflow stage. Do not output internal fields such as runId=, revision=, activeNodeId=, attempt=, nd-*, or raw status enums like running, stale, succeeded, or skipped."
                    },
                    "artifacts": { "type": "array", "maxItems": 50, "items": { "type": "string" } }
                }
            }
        }),
    ]
}

pub(super) fn parse_directive_tool_action(
    name: &str,
    arguments: &Value,
) -> Result<Option<GateSocketAction>, String> {
    match name {
        GET_RUN_STATUS_TOOL_NAME => {
            let map = arguments
                .as_object()
                .ok_or("arguments must be a JSON object")?;
            if let Some(first) = map.keys().next() {
                return Err(format!("unexpected property in arguments: {first}"));
            }
            Ok(Some(GateSocketAction::GetRunStatus))
        }
        CREATE_CHILD_ISSUE_TOOL_NAME => validate_create_child_issue(arguments)
            .map(|a| Some(GateSocketAction::CreateChildIssue(a))),
        PROPOSE_PLAN_REVISION_TOOL_NAME => validate_propose_plan_revision(arguments)
            .map(|a| Some(GateSocketAction::ProposePlanRevision(a))),
        DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME => validate_dispatch_member(arguments)
            .map(|a| Some(GateSocketAction::DispatchMemberDirective(a))),
        RERUN_WORKFLOW_NODE_TOOL_NAME => validate_rerun_workflow_node(arguments)
            .map(|a| Some(GateSocketAction::RerunWorkflowNode(a))),
        COMPLETE_DIRECTIVE_TOOL_NAME => validate_complete_directive(arguments)
            .map(|a| Some(GateSocketAction::CompleteDirective(a))),
        _ => Ok(None),
    }
}

fn check_allowed_keys(
    map: &serde_json::Map<String, Value>,
    allowed: &[&str],
) -> Result<(), String> {
    for key in map.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("unexpected property in arguments: {key}"));
        }
    }
    Ok(())
}

fn validate_create_child_issue(arguments: &Value) -> Result<DirectiveCreateChildIssueArgs, String> {
    let map = arguments
        .as_object()
        .ok_or("arguments must be a JSON object")?;
    check_allowed_keys(map, &["title", "description", "stage", "labelIds"])?;
    let raw_title = map
        .get("title")
        .and_then(Value::as_str)
        .ok_or("title is required")?;
    let title = truncate_trimmed(raw_title, MAX_TITLE_CHARS).ok_or("title must not be empty")?;
    let description =
        opt_trimmed_str_with_max(map.get("description"), "description", MAX_PROMPT_CHARS)?;
    let stage = match map.get("stage") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let n = v.as_i64().ok_or("stage must be an integer")?;
            if n < 0 {
                return Err("stage must be non-negative".to_string());
            }
            Some(n)
        }
    };
    let label_ids = match map.get("labelIds") {
        None | Some(Value::Null) => Vec::new(),
        Some(v) => {
            let arr = v
                .as_array()
                .ok_or("labelIds must be an array of integers")?;
            arr.iter()
                .map(|item| {
                    item.as_i64()
                        .filter(|&id| id > 0)
                        .ok_or_else(|| "each labelId must be a positive integer".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?
        }
    };
    Ok(DirectiveCreateChildIssueArgs {
        title,
        description,
        stage,
        label_ids,
    })
}

fn validate_propose_plan_revision(
    arguments: &Value,
) -> Result<DirectiveProposePlanRevisionArgs, String> {
    let map = arguments
        .as_object()
        .ok_or("arguments must be a JSON object")?;
    check_allowed_keys(map, &["reason", "operations"])?;
    let raw_reason = map
        .get("reason")
        .and_then(Value::as_str)
        .ok_or("reason is required")?;
    let reason =
        truncate_trimmed(raw_reason, MAX_REASON_CHARS).ok_or("reason must not be empty")?;
    let ops_val = map.get("operations").ok_or("operations is required")?;
    let operations: Vec<PlanRevisionOperation> = serde_json::from_value(ops_val.clone())
        .map_err(|err| format!("invalid operations: {err}"))?;
    if operations.is_empty() {
        return Err("operations must not be empty".to_string());
    }
    if operations.len() > MAX_PLAN_OPS {
        return Err(format!(
            "operations exceeds maximum of {MAX_PLAN_OPS} items"
        ));
    }
    Ok(DirectiveProposePlanRevisionArgs { reason, operations })
}

fn validate_dispatch_member(arguments: &Value) -> Result<DirectiveDispatchMemberArgs, String> {
    let map = arguments
        .as_object()
        .ok_or("arguments must be a JSON object")?;
    check_allowed_keys(map, &["targetMemberId", "targetMemberName", "prompt"])?;
    let target_member_id = match map.get("targetMemberId") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let id = v
                .as_i64()
                .filter(|&id| id > 0)
                .ok_or("targetMemberId must be a positive integer")?;
            Some(id)
        }
    };
    let target_member_name = opt_trimmed_str(map.get("targetMemberName"), "targetMemberName")?;
    let raw_prompt = map
        .get("prompt")
        .and_then(Value::as_str)
        .ok_or("prompt is required")?;
    let prompt =
        truncate_trimmed(raw_prompt, MAX_PROMPT_CHARS).ok_or("prompt must not be empty")?;
    Ok(DirectiveDispatchMemberArgs {
        target_member_id,
        target_member_name,
        prompt,
    })
}

fn validate_rerun_workflow_node(
    arguments: &Value,
) -> Result<DirectiveRerunWorkflowNodeArgs, String> {
    let map = arguments
        .as_object()
        .ok_or("arguments must be a JSON object")?;
    check_allowed_keys(map, &["targetNodeId", "reason"])?;
    let raw_target = map
        .get("targetNodeId")
        .and_then(Value::as_str)
        .ok_or("targetNodeId is required")?;
    let trimmed_target = raw_target.trim();
    if trimmed_target.is_empty() {
        return Err("targetNodeId must not be empty".to_string());
    }
    if trimmed_target.chars().count() > MAX_NODE_ID_CHARS {
        return Err(format!(
            "targetNodeId exceeds maximum of {MAX_NODE_ID_CHARS} characters"
        ));
    }
    let reason = match map.get("reason") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.chars().count() > MAX_REASON_CHARS {
                return Err(format!(
                    "reason exceeds maximum of {MAX_REASON_CHARS} characters"
                ));
            }
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Some(_) => return Err("reason must be a string".to_string()),
    };
    Ok(DirectiveRerunWorkflowNodeArgs {
        target_node_id: trimmed_target.to_string(),
        reason,
    })
}

fn validate_complete_directive(arguments: &Value) -> Result<DirectiveCompleteArgs, String> {
    let map = arguments
        .as_object()
        .ok_or("arguments must be a JSON object")?;
    check_allowed_keys(map, &["summary", "artifacts"])?;
    let raw_summary = map
        .get("summary")
        .and_then(Value::as_str)
        .ok_or("summary is required")?;
    let summary =
        truncate_trimmed(raw_summary, MAX_PROMPT_CHARS).ok_or("summary must not be empty")?;
    let artifacts = parse_artifacts(map.get("artifacts"))?;
    Ok(DirectiveCompleteArgs { summary, artifacts })
}
