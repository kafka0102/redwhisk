use serde::{Deserialize, Serialize};

use crate::types::workflow::{
    WorkflowGateEvidenceMode, WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode,
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum StoredNodeType {
    Interactive,
    Agent,
    Script,
    Approval,
    SubWorkflow,
    ChildIssues,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum StoredReportMode {
    #[default]
    Card,
    Comment,
    None,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum StoredGateEvidenceMode {
    #[default]
    Auto,
    Required,
    Disabled,
}

fn default_max_reworks() -> i64 {
    1
}

fn default_timeout_sec() -> i64 {
    300
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredWorkflowNode {
    id: String,
    name: String,
    node_type: StoredNodeType,
    enabled: bool,
    optional: bool,
    reject_to_node_id: Option<String>,
    #[serde(default = "default_max_reworks")]
    max_reworks: i64,
    #[serde(default)]
    report_mode: StoredReportMode,
    #[serde(default)]
    instruction: String,
    team_member_id: Option<i64>,
    model_override: Option<String>,
    #[serde(default)]
    require_confirm_after: bool,
    #[serde(default)]
    command: String,
    #[serde(default = "default_timeout_sec")]
    timeout_sec: i64,
    #[serde(default)]
    approval_checklist: String,
    #[serde(default)]
    sub_workflow_id: Option<i64>,
    #[serde(default)]
    gate_evidence_mode: StoredGateEvidenceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pre_submit_check_command: Option<String>,
}

pub(crate) fn encode_workflow_nodes(nodes: &[WorkflowNodeConfig]) -> rusqlite::Result<String> {
    let stored: Vec<StoredWorkflowNode> = nodes
        .iter()
        .map(|node| StoredWorkflowNode {
            id: node.id.clone(),
            name: node.name.clone(),
            node_type: match node.node_type {
                WorkflowNodeType::Interactive => StoredNodeType::Interactive,
                WorkflowNodeType::Agent => StoredNodeType::Agent,
                WorkflowNodeType::Script => StoredNodeType::Script,
                WorkflowNodeType::Approval => StoredNodeType::Approval,
                WorkflowNodeType::SubWorkflow => StoredNodeType::SubWorkflow,
                WorkflowNodeType::ChildIssues => StoredNodeType::ChildIssues,
            },
            enabled: node.enabled,
            optional: node.optional,
            reject_to_node_id: node.reject_to_node_id.clone(),
            max_reworks: node.max_reworks,
            report_mode: match node.report_mode {
                WorkflowReportMode::Card => StoredReportMode::Card,
                WorkflowReportMode::Comment => StoredReportMode::Comment,
                WorkflowReportMode::None => StoredReportMode::None,
            },
            instruction: node.instruction.clone(),
            team_member_id: node.team_member_id,
            model_override: node.model_override.clone(),
            require_confirm_after: node.require_confirm_after,
            command: node.command.clone(),
            timeout_sec: node.timeout_sec,
            approval_checklist: node.approval_checklist.clone(),
            sub_workflow_id: node.sub_workflow_id,
            gate_evidence_mode: match node.gate_evidence_mode {
                WorkflowGateEvidenceMode::Auto => StoredGateEvidenceMode::Auto,
                WorkflowGateEvidenceMode::Required => StoredGateEvidenceMode::Required,
                WorkflowGateEvidenceMode::Disabled => StoredGateEvidenceMode::Disabled,
            },
            pre_submit_check_command: node.pre_submit_check_command.clone(),
        })
        .collect();
    serde_json::to_string(&stored).map_err(|_| rusqlite::Error::InvalidQuery)
}

pub(crate) fn decode_workflow_nodes(nodes_json: &str) -> rusqlite::Result<Vec<WorkflowNodeConfig>> {
    let stored: Vec<StoredWorkflowNode> =
        serde_json::from_str(nodes_json).map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(stored
        .into_iter()
        .map(|node| WorkflowNodeConfig {
            id: node.id,
            name: node.name,
            node_type: match node.node_type {
                StoredNodeType::Interactive => WorkflowNodeType::Interactive,
                StoredNodeType::Agent => WorkflowNodeType::Agent,
                StoredNodeType::Script => WorkflowNodeType::Script,
                StoredNodeType::Approval => WorkflowNodeType::Approval,
                StoredNodeType::SubWorkflow => WorkflowNodeType::SubWorkflow,
                StoredNodeType::ChildIssues => WorkflowNodeType::ChildIssues,
            },
            enabled: node.enabled,
            optional: node.optional,
            reject_to_node_id: node.reject_to_node_id,
            max_reworks: node.max_reworks,
            report_mode: match node.report_mode {
                StoredReportMode::Card => WorkflowReportMode::Card,
                StoredReportMode::Comment => WorkflowReportMode::Comment,
                StoredReportMode::None => WorkflowReportMode::None,
            },
            instruction: node.instruction,
            team_member_id: node.team_member_id,
            model_override: node.model_override,
            require_confirm_after: node.require_confirm_after,
            command: node.command,
            timeout_sec: node.timeout_sec,
            approval_checklist: node.approval_checklist,
            sub_workflow_id: node.sub_workflow_id,
            gate_evidence_mode: match node.gate_evidence_mode {
                StoredGateEvidenceMode::Auto => WorkflowGateEvidenceMode::Auto,
                StoredGateEvidenceMode::Required => WorkflowGateEvidenceMode::Required,
                StoredGateEvidenceMode::Disabled => WorkflowGateEvidenceMode::Disabled,
            },
            pre_submit_check_command: node.pre_submit_check_command,
        })
        .collect())
}
