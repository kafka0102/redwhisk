use std::collections::{HashMap, HashSet};

use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow_wizard::{
    WorkflowTemplateSuiteDescriptor, WorkflowTemplateSuiteNode, WorkflowTemplateSuiteWorkflow,
};

const BUILTIN_WORKFLOW_TEMPLATE_SUITES_JSON: &str = include_str!("template_suites.json");

pub fn parse_workflow_template_suites_json(
    raw_json: &str,
) -> Result<Vec<WorkflowTemplateSuiteDescriptor>, CommandError> {
    serde_json::from_str(raw_json).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to load built-in workflow template suites.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })
}

pub fn builtin_workflow_template_suites(
) -> Result<Vec<WorkflowTemplateSuiteDescriptor>, CommandError> {
    parse_workflow_template_suites_json(BUILTIN_WORKFLOW_TEMPLATE_SUITES_JSON)
}

pub fn find_workflow_template_suite_workflow(
    suite_key: &str,
    workflow_type_key: &str,
) -> Result<
    Option<(
        WorkflowTemplateSuiteDescriptor,
        WorkflowTemplateSuiteWorkflow,
    )>,
    CommandError,
> {
    let suite_key = suite_key.trim();
    let workflow_type_key = workflow_type_key.trim();
    let suites = builtin_workflow_template_suites()?;
    let Some(suite) = suites.into_iter().find(|item| item.key == suite_key) else {
        return Ok(None);
    };
    let Some(workflow_pos) = suite
        .workflows
        .iter()
        .position(|item| item.key == workflow_type_key)
    else {
        return Ok(None);
    };
    let workflow = suite.workflows[workflow_pos].clone();
    Ok(Some((suite, workflow)))
}

pub(super) fn resolve_effective_reject_target(
    start_target: Option<&str>,
    retained_ids: &HashSet<&str>,
    template_nodes_by_id: &HashMap<&str, &WorkflowTemplateSuiteNode>,
) -> Option<String> {
    let mut visited = HashSet::new();
    let mut cursor = start_target;
    while let Some(target_id) = cursor {
        if !visited.insert(target_id) {
            return None;
        }
        if retained_ids.contains(target_id) {
            return Some(target_id.to_string());
        }
        cursor = template_nodes_by_id
            .get(target_id)
            .and_then(|node| node.reject_to_node_id.as_deref());
    }
    None
}
