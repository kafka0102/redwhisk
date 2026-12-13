use std::collections::HashMap;

use serde::Deserialize;

use crate::types::agent_team::TeamMemberRecord;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow::{WorkflowNodeConfig, WorkflowTemplateDescriptor};

const BUILTIN_WORKFLOW_TEMPLATES_JSON: &str = include_str!("templates.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWorkflowTemplate {
    key: String,
    name: String,
    description: String,
    #[serde(default)]
    preferred_members: HashMap<String, Vec<String>>,
    nodes: Vec<WorkflowNodeConfig>,
}

pub fn parse_workflow_templates_json(
    raw_json: &str,
) -> Result<Vec<WorkflowTemplateDescriptor>, CommandError> {
    let raw: Vec<RawWorkflowTemplate> = serde_json::from_str(raw_json).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to load built-in workflow templates.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    Ok(raw
        .into_iter()
        .map(|item| WorkflowTemplateDescriptor {
            key: item.key,
            name: item.name,
            description: item.description,
            nodes: item.nodes,
        })
        .collect())
}

pub fn builtin_workflow_templates() -> Result<Vec<WorkflowTemplateDescriptor>, CommandError> {
    parse_workflow_templates_json(BUILTIN_WORKFLOW_TEMPLATES_JSON)
}

pub fn find_workflow_template(
    key: &str,
) -> Result<Option<WorkflowTemplateDescriptor>, CommandError> {
    let trimmed = key.trim();
    let templates = builtin_workflow_templates()?;
    Ok(templates
        .into_iter()
        .find(|template| template.key == trimmed))
}

pub fn bind_template_nodes_to_team(
    template_key: &str,
    mut nodes: Vec<WorkflowNodeConfig>,
    members: &[TeamMemberRecord],
) -> Vec<WorkflowNodeConfig> {
    let preferred_by_node: HashMap<String, Vec<String>> =
        serde_json::from_str::<Vec<RawWorkflowTemplate>>(BUILTIN_WORKFLOW_TEMPLATES_JSON)
            .ok()
            .and_then(|list| list.into_iter().find(|item| item.key == template_key))
            .map(|item| item.preferred_members)
            .unwrap_or_default();

    for node in &mut nodes {
        if let Some(preferred_names) = preferred_by_node.get(&node.id) {
            node.team_member_id = preferred_names.iter().find_map(|preferred| {
                members
                    .iter()
                    .find(|member| member.name == *preferred)
                    .map(|member| member.id)
            });
        }
    }
    nodes
}
