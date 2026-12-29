use serde::{Deserialize, Serialize};

use crate::types::agent_profile::AgentType;
use crate::types::agent_team::AgentTeamRecord;
use crate::types::workflow::{WorkflowDefinitionRecord, WorkflowNodeType, WorkflowReportMode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateSkillMeta {
    pub name: String,
    pub summary: String,
    pub git_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateSuiteNode {
    pub id: String,
    pub name: String,
    pub node_type: WorkflowNodeType,
    pub optional: bool,
    pub reject_to_node_id: Option<String>,
    pub max_reworks: i64,
    pub report_mode: WorkflowReportMode,
    pub instruction: String,
    pub command: String,
    pub timeout_sec: i64,
    pub recommended_agent_type: Option<AgentType>,
    pub required_skill_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateSuiteWorkflow {
    pub key: String,
    pub name: String,
    pub default_workflow_name: String,
    pub description: String,
    pub nodes: Vec<WorkflowTemplateSuiteNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateSuiteDescriptor {
    pub key: String,
    pub name: String,
    pub tag: String,
    pub description: String,
    pub default_team_name: String,
    pub repo_base_url: String,
    pub skills: Vec<WorkflowTemplateSkillMeta>,
    pub workflows: Vec<WorkflowTemplateSuiteWorkflow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplateSuiteListResponse {
    pub suites: Vec<WorkflowTemplateSuiteDescriptor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WizardNodeAssignmentInput {
    pub node_id: String,
    #[serde(default)]
    pub agent_profile_id: Option<i64>,
    #[serde(default)]
    pub required_skill_ids: Vec<i64>,
    #[serde(default)]
    pub instruction: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorkflowFromWizardInput {
    pub suite_key: String,
    pub workflow_type_key: String,
    pub workflow_name: String,
    pub team_name: String,
    pub nodes: Vec<WizardNodeAssignmentInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateWorkflowFromWizardResult {
    pub workflow: WorkflowDefinitionRecord,
    pub team: AgentTeamRecord,
}
