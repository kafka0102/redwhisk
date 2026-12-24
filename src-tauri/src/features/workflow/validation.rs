use std::collections::HashSet;

use rusqlite::Connection;

use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType};

pub(super) struct ValidatedSaveWorkflow {
    pub id: Option<i64>,
    pub name: String,
    pub default_team_id: i64,
    pub template_key: Option<String>,
    pub nodes: Vec<WorkflowNodeConfig>,
}

pub(super) fn validate_and_prepare_save_workflow(
    connection: &Connection,
    input: SaveWorkflowDefinitionInput,
) -> Result<ValidatedSaveWorkflow, CommandError> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(validation_error(
            "Workflow name is required.",
            "workflowNameRequired",
            "name",
        ));
    }

    if input.nodes.is_empty() {
        return Err(validation_error(
            "Workflow must contain at least one node.",
            "workflowNodesRequired",
            "nodes",
        ));
    }

    let team = AgentTeamRepository::new(connection)
        .find_team_by_id(input.default_team_id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| agent_team_not_found(input.default_team_id))?;

    let active_member_ids: HashSet<i64> = team.members.iter().map(|member| member.id).collect();
    let mut seen_node_ids: HashSet<String> = HashSet::with_capacity(input.nodes.len());
    let mut validated_nodes: Vec<WorkflowNodeConfig> = Vec::with_capacity(input.nodes.len());

    for mut node in input.nodes {
        node.id = node.id.trim().to_string();
        if node.id.is_empty() || !seen_node_ids.insert(node.id.clone()) {
            return Err(validation_error(
                "Each workflow node must have a unique non-empty id.",
                "workflowNodeIdInvalid",
                "nodes",
            ));
        }

        node.name = node.name.trim().to_string();
        if node.name.is_empty() {
            return Err(validation_error(
                "Workflow node name is required.",
                "workflowNodeNameRequired",
                "nodes",
            ));
        }

        if node.max_reworks < 0 {
            return Err(validation_error(
                "Workflow node max reworks must be greater than or equal to 0.",
                "workflowMaxReworksInvalid",
                "nodes",
            ));
        }

        if node.timeout_sec < 1 {
            return Err(validation_error(
                "Workflow node timeout must be at least 1 second.",
                "workflowTimeoutSecInvalid",
                "nodes",
            ));
        }

        node.reject_to_node_id = normalize_optional_string(node.reject_to_node_id.as_deref());
        if let Some(target_id) = node.reject_to_node_id.as_deref() {
            let is_strictly_upstream = validated_nodes
                .iter()
                .any(|upstream| upstream.id == target_id);
            if !is_strictly_upstream {
                return Err(validation_error(
                    "Reject target node must be a strictly upstream node.",
                    "workflowRejectTargetNotUpstream",
                    "rejectToNodeId",
                ));
            }
        }

        if let Some(member_id) = node.team_member_id {
            if !active_member_ids.contains(&member_id) {
                return Err(CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Assigned team member does not belong to the workflow's default team.",
                )
                .with_reason("workflowTeamMemberNotFound")
                .with_detail(ErrorDetail::new("TeamMember").with_value("memberId", member_id)));
            }
        }

        node.model_override = normalize_optional_string(node.model_override.as_deref());
        node.instruction = node.instruction.trim().to_string();
        node.command = node.command.trim().to_string();
        node.approval_checklist = node.approval_checklist.trim().to_string();
        node.pre_submit_check_command =
            normalize_optional_string(node.pre_submit_check_command.as_deref());
        if let Some(cmd) = node.pre_submit_check_command.as_deref() {
            if cmd.chars().count() > 500 {
                return Err(validation_error(
                    "Pre-submit check command must be at most 500 characters.",
                    "workflowPreSubmitCheckCommandTooLong",
                    "preSubmitCheckCommand",
                ));
            }
        }

        if node.enabled && node.node_type == WorkflowNodeType::Script && node.command.is_empty() {
            return Err(validation_error(
                "Enabled script node requires a non-empty command.",
                "workflowScriptCommandRequired",
                "command",
            ));
        }

        if node.enabled && node.node_type == WorkflowNodeType::SubWorkflow {
            let sub_id = node.sub_workflow_id.filter(|&id| id > 0).ok_or_else(|| {
                validation_error(
                    "Enabled sub-workflow node requires a target workflow.",
                    "workflowSubWorkflowRequired",
                    "subWorkflowId",
                )
            })?;
            let exists = WorkflowRepository::new(connection)
                .find_workflow_by_id(sub_id)
                .map_err(workflow_database_error)?
                .is_some();
            if !exists {
                return Err(workflow_definition_not_found(sub_id));
            }
        }

        validated_nodes.push(node);
    }

    validate_subworkflow_cycles(connection, input.id, &validated_nodes)?;

    Ok(ValidatedSaveWorkflow {
        id: input.id,
        name,
        default_team_id: input.default_team_id,
        template_key: normalize_optional_string(input.template_key.as_deref()),
        nodes: validated_nodes,
    })
}

pub(super) fn build_duplicate_workflow_name(
    connection: &Connection,
    source_name: &str,
) -> Result<String, rusqlite::Error> {
    let mut statement =
        connection.prepare("SELECT name FROM workflow_definitions WHERE del = 0")?;
    let existing_lower: HashSet<String> = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|name| name.to_lowercase())
        .collect();

    let base = format!("{} \u{526f}\u{672c}", source_name.trim());
    if !existing_lower.contains(&base.to_lowercase()) {
        return Ok(base);
    }

    let mut index = 2_usize;
    loop {
        let candidate = format!("{base} {index}");
        if !existing_lower.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
        index += 1;
    }
}

pub(super) fn workflow_definition_not_found(workflow_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Workflow definition was not found or has been deleted.",
    )
    .with_reason("workflowDefinitionNotFound")
    .with_detail(ErrorDetail::new("WorkflowDefinition").with_value("workflowId", workflow_id))
}

pub(super) fn workflow_template_not_found(template_key: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Workflow template was not found.",
    )
    .with_reason("workflowTemplateNotFound")
    .with_detail(ErrorDetail::new("WorkflowTemplate").with_value("templateKey", template_key))
}

pub(super) fn agent_team_not_found(team_id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Agent team was not found or has been deleted.",
    )
    .with_reason("agentTeamNotFound")
    .with_detail(ErrorDetail::new("AgentTeam").with_value("teamId", team_id))
}

pub(super) fn workflow_database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to persist or query workflow definitions.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn normalize_optional_string(value: Option<&str>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn validation_error(message: &str, reason: &'static str, field: &str) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Field").with_value("name", field))
}

fn validate_subworkflow_cycles(
    connection: &Connection,
    root_id: Option<i64>,
    root_nodes: &[WorkflowNodeConfig],
) -> Result<(), CommandError> {
    let mut visiting = HashSet::new();
    let mut visited = HashSet::new();
    if let Some(id) = root_id {
        visiting.insert(id);
    }
    let repo = WorkflowRepository::new(connection);
    for node in root_nodes {
        if node.enabled && node.node_type == WorkflowNodeType::SubWorkflow {
            if let Some(sub_id) = node.sub_workflow_id {
                dfs_subworkflow_cycle(&repo, sub_id, &mut visiting, &mut visited)?;
            }
        }
    }
    Ok(())
}

fn dfs_subworkflow_cycle(
    repo: &WorkflowRepository<'_>,
    workflow_id: i64,
    visiting: &mut HashSet<i64>,
    visited: &mut HashSet<i64>,
) -> Result<(), CommandError> {
    if visiting.contains(&workflow_id) {
        return Err(validation_error(
            "Sub-workflow reference cannot form a cycle.",
            "workflowSubWorkflowCycle",
            "subWorkflowId",
        ));
    }
    if visited.contains(&workflow_id) {
        return Ok(());
    }
    visiting.insert(workflow_id);
    if let Some(def) = repo
        .find_workflow_by_id(workflow_id)
        .map_err(workflow_database_error)?
    {
        for node in &def.nodes {
            if node.enabled && node.node_type == WorkflowNodeType::SubWorkflow {
                if let Some(next_id) = node.sub_workflow_id {
                    dfs_subworkflow_cycle(repo, next_id, visiting, visited)?;
                }
            }
        }
    }
    visiting.remove(&workflow_id);
    visited.insert(workflow_id);
    Ok(())
}
