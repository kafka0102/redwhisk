use std::path::Path;

use rusqlite::Connection;

use super::templates::{
    bind_template_nodes_to_team, builtin_workflow_templates, find_workflow_template,
};
use super::validation::{
    agent_team_not_found, build_duplicate_workflow_name, validate_and_prepare_save_workflow,
    workflow_database_error, workflow_definition_not_found, workflow_template_not_found,
};
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow::{
    CreateWorkflowFromTemplateInput, DeleteWorkflowDefinitionInput,
    DuplicateWorkflowDefinitionInput, GetWorkflowDefinitionInput, GetWorkflowDeleteImpactInput,
    GetWorkflowExecutionSnapshotInput, SaveWorkflowDefinitionInput,
    SetDefaultWorkflowDefinitionInput, WorkflowDefinitionListResponse, WorkflowDefinitionRecord,
    WorkflowDeleteImpact, WorkflowExecutionSnapshot, WorkflowTemplateListResponse,
};

pub fn list_workflow_templates_response() -> Result<WorkflowTemplateListResponse, CommandError> {
    Ok(WorkflowTemplateListResponse {
        templates: builtin_workflow_templates()?,
    })
}

pub fn list_workflow_definitions_in_connection(
    connection: &Connection,
) -> Result<WorkflowDefinitionListResponse, CommandError> {
    let workflows = WorkflowRepository::new(connection)
        .list_workflows()
        .map_err(workflow_database_error)?;
    Ok(WorkflowDefinitionListResponse { workflows })
}

pub fn list_workflow_definitions_in_data_dir(
    data_dir: impl AsRef<Path>,
) -> Result<WorkflowDefinitionListResponse, CommandError> {
    let database = open_workflow_database(data_dir)?;
    list_workflow_definitions_in_connection(&database.connection)
}

pub fn get_workflow_definition_in_connection(
    connection: &Connection,
    input: GetWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    WorkflowRepository::new(connection)
        .find_workflow_by_id(input.id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.id))
}

pub fn get_workflow_definition_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let database = open_workflow_database(data_dir)?;
    get_workflow_definition_in_connection(&database.connection, input)
}

pub fn create_workflow_from_template_in_connection(
    connection: &Connection,
    input: CreateWorkflowFromTemplateInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let template = find_workflow_template(&input.template_key)?
        .ok_or_else(|| workflow_template_not_found(&input.template_key))?;

    let team_repo = AgentTeamRepository::new(connection);
    let team = match input.default_team_id {
        Some(team_id) => team_repo
            .find_team_by_id(team_id)
            .map_err(workflow_database_error)?
            .ok_or_else(|| agent_team_not_found(team_id))?,
        None => team_repo
            .find_default_team()
            .map_err(workflow_database_error)?
            .ok_or_else(|| agent_team_not_found(0))?,
    };

    let name = match input.name {
        Some(raw) => raw,
        None => template.name.clone(),
    };
    let nodes = bind_template_nodes_to_team(&template.key, template.nodes, &team.members);

    save_workflow_definition_in_connection(
        connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name,
            default_team_id: team.id,
            template_key: Some(template.key),
            nodes,
        },
    )
}

pub fn create_workflow_from_template_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: CreateWorkflowFromTemplateInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let database = open_workflow_database(data_dir)?;
    create_workflow_from_template_in_connection(&database.connection, input)
}

pub fn save_workflow_definition_in_connection(
    connection: &Connection,
    input: SaveWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let repo = WorkflowRepository::new(connection);
    if let Some(existing_id) = input.id {
        if repo
            .find_workflow_by_id(existing_id)
            .map_err(workflow_database_error)?
            .is_none()
        {
            return Err(workflow_definition_not_found(existing_id));
        }
    }

    let validated = validate_and_prepare_save_workflow(connection, input)?;
    repo.save_workflow(
        validated.id,
        &validated.name,
        validated.default_team_id,
        validated.template_key.as_deref(),
        &validated.nodes,
    )
    .map_err(workflow_database_error)
}

pub fn save_workflow_definition_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: SaveWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let database = open_workflow_database(data_dir)?;
    save_workflow_definition_in_connection(&database.connection, input)
}

pub fn duplicate_workflow_definition_in_connection(
    connection: &Connection,
    input: DuplicateWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let repo = WorkflowRepository::new(connection);
    let source = repo
        .find_workflow_by_id(input.id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.id))?;
    let new_name =
        build_duplicate_workflow_name(connection, &source.name).map_err(workflow_database_error)?;
    repo.duplicate_workflow(input.id, &new_name)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.id))
}

pub fn duplicate_workflow_definition_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: DuplicateWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let database = open_workflow_database(data_dir)?;
    duplicate_workflow_definition_in_connection(&database.connection, input)
}

pub fn set_default_workflow_definition_in_connection(
    connection: &Connection,
    input: SetDefaultWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let repo = WorkflowRepository::new(connection);
    let updated = repo
        .set_default_workflow(input.id)
        .map_err(workflow_database_error)?;
    if !updated {
        return Err(workflow_definition_not_found(input.id));
    }
    repo.find_workflow_by_id(input.id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.id))
}

pub fn set_default_workflow_definition_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: SetDefaultWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let database = open_workflow_database(data_dir)?;
    set_default_workflow_definition_in_connection(&database.connection, input)
}

pub fn get_workflow_delete_impact_in_connection(
    connection: &Connection,
    input: GetWorkflowDeleteImpactInput,
) -> Result<WorkflowDeleteImpact, CommandError> {
    let repo = WorkflowRepository::new(connection);
    let workflow = repo
        .find_workflow_by_id(input.id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.id))?;
    let is_last_workflow = repo
        .count_active_workflows()
        .map_err(workflow_database_error)?
        <= 1;
    let bound_label_names = repo
        .list_bound_label_names(input.id)
        .map_err(workflow_database_error)?;
    Ok(WorkflowDeleteImpact {
        workflow_id: workflow.id,
        is_last_workflow,
        is_default: workflow.is_default,
        bound_project_names: workflow.bound_project_names,
        bound_label_names,
    })
}

pub fn get_workflow_delete_impact_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetWorkflowDeleteImpactInput,
) -> Result<WorkflowDeleteImpact, CommandError> {
    let database = open_workflow_database(data_dir)?;
    get_workflow_delete_impact_in_connection(&database.connection, input)
}

pub fn delete_workflow_definition_in_connection(
    connection: &Connection,
    input: DeleteWorkflowDefinitionInput,
) -> Result<(), CommandError> {
    let repo = WorkflowRepository::new(connection);
    if repo
        .find_workflow_by_id(input.id)
        .map_err(workflow_database_error)?
        .is_none()
    {
        return Err(workflow_definition_not_found(input.id));
    }

    let active_count = repo
        .count_active_workflows()
        .map_err(workflow_database_error)?;
    if active_count <= 1 {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "At least one workflow definition must remain; the last workflow cannot be deleted.",
        )
        .with_reason("lastWorkflowCannotDelete")
        .with_detail(ErrorDetail::new("WorkflowDefinition").with_value("workflowId", input.id)));
    }

    let deleted = repo
        .soft_delete_workflow(input.id)
        .map_err(workflow_database_error)?;
    if !deleted {
        return Err(workflow_definition_not_found(input.id));
    }
    Ok(())
}

pub fn delete_workflow_definition_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: DeleteWorkflowDefinitionInput,
) -> Result<(), CommandError> {
    let database = open_workflow_database(data_dir)?;
    delete_workflow_definition_in_connection(&database.connection, input)
}

pub fn get_workflow_execution_snapshot_in_connection(
    connection: &Connection,
    input: GetWorkflowExecutionSnapshotInput,
) -> Result<WorkflowExecutionSnapshot, CommandError> {
    WorkflowRepository::new(connection)
        .get_execution_snapshot(input.workflow_id)
        .map_err(workflow_database_error)?
        .ok_or_else(|| workflow_definition_not_found(input.workflow_id.unwrap_or(0)))
}

pub fn get_workflow_execution_snapshot_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetWorkflowExecutionSnapshotInput,
) -> Result<WorkflowExecutionSnapshot, CommandError> {
    let database = open_workflow_database(data_dir)?;
    get_workflow_execution_snapshot_in_connection(&database.connection, input)
}

fn open_workflow_database(data_dir: impl AsRef<Path>) -> Result<Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to run database migrations for workflow definitions.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    Ok(database)
}
