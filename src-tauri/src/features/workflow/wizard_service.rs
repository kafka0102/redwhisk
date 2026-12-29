use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;

use super::service::save_workflow_definition_in_connection;
use super::template_suites::{
    builtin_workflow_template_suites, find_workflow_template_suite_workflow,
    resolve_effective_reject_target,
};
use super::validation::workflow_database_error;
use crate::db::agent_profile_repository::{AgentProfileRepository, AgentProfileRow};
use crate::db::agent_team_repository_helpers::with_savepoint;
use crate::db::connection::DatabaseConfig;
use crate::features::agent_team::service::save_agent_team_in_connection;
use crate::types::agent_team::{SaveAgentTeamInput, SaveTeamMemberInput, ToolPermission};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::workflow::{
    SaveWorkflowDefinitionInput, WorkflowGateEvidenceMode, WorkflowNodeConfig, WorkflowNodeType,
};
use crate::types::workflow_wizard::{
    CreateWorkflowFromWizardInput, CreateWorkflowFromWizardResult, WizardNodeAssignmentInput,
    WorkflowTemplateSuiteListResponse, WorkflowTemplateSuiteNode,
};

const MEMBER_AVATAR_PALETTE: [&str; 6] = [
    "#2563eb", "#0891b2", "#7c3aed", "#059669", "#d97706", "#dc2626",
];
const READ_ONLY_NODE_MARKERS: [&str; 4] = ["cr", "review", "diag", "repro"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSkillPathEntry {
    agent_type: String,
}

pub fn list_workflow_template_suites_response(
) -> Result<WorkflowTemplateSuiteListResponse, CommandError> {
    Ok(WorkflowTemplateSuiteListResponse {
        suites: builtin_workflow_template_suites()?,
    })
}

pub fn create_workflow_from_wizard_in_connection(
    connection: &Connection,
    input: CreateWorkflowFromWizardInput,
) -> Result<CreateWorkflowFromWizardResult, CommandError> {
    with_command_savepoint(connection, "create_workflow_from_wizard", || {
        let Some((suite, suite_workflow)) =
            find_workflow_template_suite_workflow(&input.suite_key, &input.workflow_type_key)?
        else {
            return Err(err(
                "Workflow template suite or workflow type was not found.",
                "workflowTemplateSuiteNotFound",
                "suiteKey",
            ));
        };
        let workflow_name = input.workflow_name.trim().to_string();
        if workflow_name.is_empty() {
            return Err(err(
                "Workflow name is required.",
                "workflowNameRequired",
                "workflowName",
            ));
        }
        let team_name = input.team_name.trim().to_string();
        if team_name.is_empty() {
            return Err(err(
                "Team name is required.",
                "teamNameRequired",
                "teamName",
            ));
        }
        if input.nodes.is_empty() {
            return Err(err(
                "Workflow must contain at least one node.",
                "workflowNodesRequired",
                "nodes",
            ));
        }

        let template_nodes_by_id: HashMap<&str, &WorkflowTemplateSuiteNode> = suite_workflow
            .nodes
            .iter()
            .map(|node| (node.id.as_str(), node))
            .collect();
        let assignments_by_id =
            validate_node_assignments(&suite_workflow.nodes, &template_nodes_by_id, input.nodes)?;
        let retained_ids: HashSet<&str> = assignments_by_id.keys().map(String::as_str).collect();

        let mut team_members: Vec<SaveTeamMemberInput> = Vec::new();
        let mut prepared_nodes: Vec<(WorkflowNodeConfig, Option<usize>)> =
            Vec::with_capacity(retained_ids.len());
        for template_node in &suite_workflow.nodes {
            let Some(assignment) = assignments_by_id.get(&template_node.id) else {
                continue;
            };
            let reject_to_node_id = resolve_effective_reject_target(
                template_node.reject_to_node_id.as_deref(),
                &retained_ids,
                &template_nodes_by_id,
            );
            if template_node.node_type == WorkflowNodeType::Script {
                let cmd = non_empty_override(assignment.command.as_deref(), &template_node.command);
                prepared_nodes.push((
                    build_node_config(
                        template_node,
                        reject_to_node_id,
                        template_node.instruction.clone(),
                        cmd,
                    ),
                    None,
                ));
                continue;
            }
            let profile_id = assignment.agent_profile_id.ok_or_else(|| {
                err(
                    "Agent profile is required for non-script workflow nodes.",
                    "workflowWizardAgentRequired",
                    "agentProfileId",
                )
            })?;
            let profile = validate_enabled_profile(connection, profile_id)?;
            let required_skill_ids = validate_node_skills(
                connection,
                template_node,
                &assignment.required_skill_ids,
                profile.agent_type.as_db_str(),
            )?;
            let instruction = non_empty_override(
                assignment.instruction.as_deref(),
                &template_node.instruction,
            );
            let member_index = team_members.len();
            team_members.push(build_member_input(
                template_node,
                member_index,
                profile_id,
                required_skill_ids,
            ));
            prepared_nodes.push((
                build_node_config(
                    template_node,
                    reject_to_node_id,
                    instruction,
                    template_node.command.clone(),
                ),
                Some(member_index),
            ));
        }

        let team = save_agent_team_in_connection(
            connection,
            SaveAgentTeamInput {
                id: None,
                name: team_name,
                description: suite.description.clone(),
                enable_leader: false,
                leader_member_id: None,
                leader_client_key: None,
                max_dispatch_rounds: 6,
                members: team_members,
            },
        )?;
        let workflow_nodes = prepared_nodes
            .into_iter()
            .map(|(mut config, member_index)| {
                config.team_member_id =
                    member_index.and_then(|i| team.members.get(i).map(|m| m.id));
                config
            })
            .collect();
        let workflow = save_workflow_definition_in_connection(
            connection,
            SaveWorkflowDefinitionInput {
                id: None,
                name: workflow_name,
                default_team_id: team.id,
                template_key: Some(format!("{}_{}", suite.key, suite_workflow.key)),
                nodes: workflow_nodes,
            },
        )?;
        Ok(CreateWorkflowFromWizardResult { workflow, team })
    })
}

pub fn create_workflow_from_wizard_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: CreateWorkflowFromWizardInput,
) -> Result<CreateWorkflowFromWizardResult, CommandError> {
    let database =
        DatabaseConfig::new(data_dir).open_or_migrate_with(CommandError::from, |error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to run database migrations for workflow wizard.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    create_workflow_from_wizard_in_connection(&database.connection, input)
}

fn validate_node_assignments(
    template_nodes: &[WorkflowTemplateSuiteNode],
    template_nodes_by_id: &HashMap<&str, &WorkflowTemplateSuiteNode>,
    raw_nodes: Vec<WizardNodeAssignmentInput>,
) -> Result<HashMap<String, WizardNodeAssignmentInput>, CommandError> {
    let mut assignments_by_id = HashMap::with_capacity(raw_nodes.len());
    for assignment in raw_nodes {
        let node_id = assignment.node_id.trim().to_string();
        if !template_nodes_by_id.contains_key(node_id.as_str())
            || assignments_by_id.contains_key(&node_id)
        {
            return Err(err(
                "Submitted wizard node list contains unknown or duplicate nodes.",
                "workflowWizardNodesInvalid",
                "nodes",
            ));
        }
        assignments_by_id.insert(node_id, assignment);
    }
    for node in template_nodes {
        if !node.optional && !assignments_by_id.contains_key(&node.id) {
            return Err(err(
                "Submitted wizard node list is missing required template nodes.",
                "workflowWizardNodesInvalid",
                "nodes",
            ));
        }
    }
    Ok(assignments_by_id)
}

pub(super) fn build_member_input(
    node: &WorkflowTemplateSuiteNode,
    member_index: usize,
    profile_id: i64,
    required_skill_ids: Vec<i64>,
) -> SaveTeamMemberInput {
    SaveTeamMemberInput {
        id: None,
        client_key: None,
        name: node.name.clone(),
        abbr: String::new(),
        avatar_color: MEMBER_AVATAR_PALETTE[member_index % MEMBER_AVATAR_PALETTE.len()].to_string(),
        summary: node.required_skill_name.clone().unwrap_or_default(),
        agent_profile_id: Some(profile_id),
        default_model: None,
        tool_permission: resolve_member_tool_permission(node),
        instructions: String::new(),
        required_skill_ids,
        available_skill_ids: Vec::new(),
    }
}

fn build_node_config(
    node: &WorkflowTemplateSuiteNode,
    reject_to_node_id: Option<String>,
    instruction: String,
    command: String,
) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: node.id.clone(),
        name: node.name.clone(),
        node_type: node.node_type,
        enabled: true,
        optional: node.optional,
        reject_to_node_id,
        max_reworks: node.max_reworks,
        report_mode: node.report_mode,
        instruction,
        team_member_id: None,
        model_override: None,
        require_confirm_after: false,
        command,
        timeout_sec: node.timeout_sec,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

pub(super) fn with_command_savepoint<T, F>(
    connection: &Connection,
    name: &str,
    action: F,
) -> Result<T, CommandError>
where
    F: FnOnce() -> Result<T, CommandError>,
{
    let mut command_error: Option<CommandError> = None;
    let result = with_savepoint(connection, name, || match action() {
        Ok(value) => Ok(value),
        Err(error) => {
            command_error = Some(error);
            Err(rusqlite::Error::InvalidQuery)
        }
    });
    match result {
        Ok(value) => Ok(value),
        Err(db_error) => Err(command_error.unwrap_or_else(|| workflow_database_error(db_error))),
    }
}

fn validate_enabled_profile(
    connection: &Connection,
    profile_id: i64,
) -> Result<AgentProfileRow, CommandError> {
    let profile = AgentProfileRepository::new(connection)
        .find_profile_by_id(profile_id)
        .map_err(workflow_database_error)?;
    let Some(row) = profile.filter(|item| item.del == 0) else {
        return Err(detail_err(
            "Bound agent profile was not found or has been deleted.",
            "agentProfileNotFound",
            ErrorDetail::new("AgentProfile").with_value("agentProfileId", profile_id),
        ));
    };
    if !row.enabled {
        return Err(detail_err(
            "Bound agent profile is disabled.",
            "workflowWizardAgentDisabled",
            ErrorDetail::new("AgentProfile").with_value("agentProfileId", profile_id),
        ));
    }
    Ok(row)
}

pub(super) fn validate_node_skills(
    connection: &Connection,
    template_node: &WorkflowTemplateSuiteNode,
    raw_skill_ids: &[i64],
    agent_type: &str,
) -> Result<Vec<i64>, CommandError> {
    let mut seen = HashSet::new();
    let deduped: Vec<i64> = raw_skill_ids
        .iter()
        .copied()
        .filter(|id| seen.insert(*id))
        .collect();
    if template_node.required_skill_name.is_some() && deduped.is_empty() {
        return Err(err(
            "Required skill must be bound for this workflow node.",
            "workflowWizardSkillRequired",
            "requiredSkillIds",
        ));
    }
    for &skill_id in &deduped {
        let row: Option<(String, String, String, i64)> = connection
            .query_row(
                "SELECT name, skill_paths_json, source_kind, del FROM saved_agent_skills WHERE id = ?1",
                params![skill_id],
                |item| Ok((item.get(0)?, item.get(1)?, item.get(2)?, item.get(3)?)),
            )
            .optional()
            .map_err(workflow_database_error)?;
        let Some((skill_name, skill_paths_json, source_kind_raw, _)) =
            row.filter(|item| item.3 == 0)
        else {
            return Err(detail_err(
                "Skill was not found or has been deleted.",
                "skillNotFound",
                ErrorDetail::new("SavedAgentSkill").with_value("skillId", skill_id),
            ));
        };
        let source_kind = SkillSourceKind::from_db_str(&source_kind_raw).ok_or_else(|| {
            db_err(
                "Invalid skill source kind in database.",
                ErrorDetail::new("SavedAgentSkill").with_value("skillId", skill_id),
            )
        })?;
        if source_kind == SkillSourceKind::Managed {
            continue;
        }
        let entries: Vec<RawSkillPathEntry> =
            serde_json::from_str(&skill_paths_json).map_err(|e| {
                db_err(
                    "Failed to parse skill paths JSON.",
                    ErrorDetail::new("Cause").with_value("message", e.to_string()),
                )
            })?;
        let covered = entries.iter().any(|entry| {
            let normalized = if entry.agent_type == "claude_code" {
                "claude"
            } else {
                entry.agent_type.as_str()
            };
            normalized == agent_type
        });
        if !covered {
            return Err(detail_err(
                "Local skill does not cover the selected agent type.",
                "workflowWizardSkillNotCovered",
                ErrorDetail::new("SavedAgentSkill")
                    .with_value("skillId", skill_id)
                    .with_value("skillName", skill_name)
                    .with_value("agentType", agent_type),
            ));
        }
    }
    Ok(deduped)
}

fn resolve_member_tool_permission(node: &WorkflowTemplateSuiteNode) -> ToolPermission {
    if node.node_type == WorkflowNodeType::Interactive {
        return ToolPermission::ReadOnly;
    }
    let id_lower = node.id.to_ascii_lowercase();
    let name_lower = node.name.to_lowercase();
    if READ_ONLY_NODE_MARKERS
        .iter()
        .any(|marker| id_lower.contains(marker) || name_lower.contains(marker))
    {
        ToolPermission::ReadOnly
    } else {
        ToolPermission::ReadWrite
    }
}

fn non_empty_override(override_value: Option<&str>, default_value: &str) -> String {
    match override_value.map(str::trim) {
        Some(value) if !value.is_empty() => value.to_string(),
        _ => default_value.to_string(),
    }
}

fn err(message: &str, reason: &'static str, field: &str) -> CommandError {
    detail_err(
        message,
        reason,
        ErrorDetail::new("Field").with_value("name", field),
    )
}

fn detail_err(message: &str, reason: &'static str, detail: ErrorDetail) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message)
        .with_reason(reason)
        .with_detail(detail)
}

fn db_err(message: &str, detail: ErrorDetail) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message).with_detail(detail)
}
