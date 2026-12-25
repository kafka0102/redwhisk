use serde::{Deserialize, Serialize};

use crate::types::agent_profile::AgentType;
use crate::types::agent_team::{AgentTeamRecord, TeamMemberRecord};
use crate::types::saved_agent_skill::SkillSourceKind;

fn default_true() -> bool {
    true
}

fn default_max_reworks() -> i64 {
    1
}

fn default_timeout_sec() -> i64 {
    300
}

fn is_default_gate_evidence_mode(mode: &WorkflowGateEvidenceMode) -> bool {
    *mode == WorkflowGateEvidenceMode::Auto
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowNodeType {
    Interactive,
    Agent,
    Script,
    Approval,
    SubWorkflow,
    ChildIssues,
}

impl WorkflowNodeType {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Interactive => "interactive",
            Self::Agent => "agent",
            Self::Script => "script",
            Self::Approval => "approval",
            Self::SubWorkflow => "sub_workflow",
            Self::ChildIssues => "child_issues",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "interactive" => Some(Self::Interactive),
            "agent" => Some(Self::Agent),
            "script" => Some(Self::Script),
            "approval" => Some(Self::Approval),
            "sub_workflow" => Some(Self::SubWorkflow),
            "child_issues" => Some(Self::ChildIssues),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowReportMode {
    #[default]
    Card,
    Comment,
    None,
}

impl WorkflowReportMode {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Card => "card",
            Self::Comment => "comment",
            Self::None => "none",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "card" => Some(Self::Card),
            "comment" => Some(Self::Comment),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowGateEvidenceMode {
    #[default]
    Auto,
    Required,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNodeConfig {
    pub id: String,
    pub name: String,
    pub node_type: WorkflowNodeType,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub optional: bool,
    #[serde(default)]
    pub reject_to_node_id: Option<String>,
    #[serde(default = "default_max_reworks")]
    pub max_reworks: i64,
    #[serde(default)]
    pub report_mode: WorkflowReportMode,
    #[serde(default)]
    pub instruction: String,
    #[serde(default)]
    pub team_member_id: Option<i64>,
    #[serde(default)]
    pub model_override: Option<String>,
    #[serde(default)]
    pub require_confirm_after: bool,
    #[serde(default)]
    pub command: String,
    #[serde(default = "default_timeout_sec")]
    pub timeout_sec: i64,
    #[serde(default)]
    pub approval_checklist: String,
    #[serde(default)]
    pub sub_workflow_id: Option<i64>,
    #[serde(default, skip_serializing_if = "is_default_gate_evidence_mode")]
    pub gate_evidence_mode: WorkflowGateEvidenceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_submit_check_command: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunStatsSummary {
    pub run_total: i64,
    pub run_active: i64,
    pub success_rate: Option<i64>,
    pub avg_score: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefinitionRecord {
    pub id: i64,
    pub name: String,
    pub default_team_id: i64,
    pub template_key: Option<String>,
    pub is_default: bool,
    pub nodes: Vec<WorkflowNodeConfig>,
    pub bound_project_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_stats: Option<WorkflowRunStatsSummary>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateDescriptor {
    pub key: String,
    pub name: String,
    pub description: String,
    pub nodes: Vec<WorkflowNodeConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateListResponse {
    pub templates: Vec<WorkflowTemplateDescriptor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefinitionListResponse {
    pub workflows: Vec<WorkflowDefinitionRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetWorkflowDefinitionInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorkflowFromTemplateInput {
    pub template_key: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub default_team_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkflowDefinitionInput {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    pub default_team_id: i64,
    #[serde(default)]
    pub template_key: Option<String>,
    #[serde(default)]
    pub nodes: Vec<WorkflowNodeConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateWorkflowDefinitionInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultWorkflowDefinitionInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetWorkflowDeleteImpactInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDeleteImpact {
    pub workflow_id: i64,
    pub is_last_workflow: bool,
    pub is_default: bool,
    pub bound_project_names: Vec<String>,
    pub bound_label_names: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteWorkflowDefinitionInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GetWorkflowExecutionSnapshotInput {
    #[serde(default)]
    pub workflow_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSnapshotAgentProfile {
    pub id: i64,
    pub name: String,
    pub agent_type: AgentType,
    pub command: String,
    pub mode: String,
    pub dangerous: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSnapshotSkill {
    pub id: i64,
    pub name: String,
    pub source_kind: SkillSourceKind,
    pub summary: String,
    pub managed_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSnapshotMember {
    pub member: TeamMemberRecord,
    pub agent_profile: Option<WorkflowSnapshotAgentProfile>,
    pub required_skills: Vec<WorkflowSnapshotSkill>,
    pub available_skills: Vec<WorkflowSnapshotSkill>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowExecutionSnapshot {
    pub workflow: WorkflowDefinitionRecord,
    pub team: AgentTeamRecord,
    pub members: Vec<WorkflowSnapshotMember>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workflow_node_config_deserializes_minimal_json_with_expected_defaults() {
        let minimal_json = r#"{
            "id": "node-1",
            "name": "implement",
            "nodeType": "agent"
        }"#;

        let node: WorkflowNodeConfig =
            serde_json::from_str(minimal_json).expect("deserialize minimal WorkflowNodeConfig");

        assert_eq!(node.id, "node-1");
        assert_eq!(node.name, "implement");
        assert_eq!(node.node_type, WorkflowNodeType::Agent);
        assert!(node.enabled);
        assert!(!node.optional);
        assert_eq!(node.reject_to_node_id, None);
        assert_eq!(node.max_reworks, 1);
        assert_eq!(node.report_mode, WorkflowReportMode::Card);
        assert_eq!(node.instruction, "");
        assert_eq!(node.team_member_id, None);
        assert_eq!(node.model_override, None);
        assert!(!node.require_confirm_after);
        assert_eq!(node.command, "");
        assert_eq!(node.timeout_sec, 300);
        assert_eq!(node.approval_checklist, "");
        assert_eq!(node.sub_workflow_id, None);
    }
}
