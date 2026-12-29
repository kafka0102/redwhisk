use std::path::PathBuf;

use tauri::State;

use super::service::{
    create_workflow_from_template_in_data_dir, delete_workflow_definition_in_data_dir,
    duplicate_workflow_definition_in_data_dir, get_workflow_definition_in_data_dir,
    get_workflow_delete_impact_in_data_dir, get_workflow_execution_snapshot_in_data_dir,
    list_workflow_definitions_in_data_dir, list_workflow_templates_response,
    save_workflow_definition_in_data_dir, set_default_workflow_definition_in_data_dir,
};
use super::wizard_service::{
    create_workflow_from_wizard_in_data_dir, list_workflow_template_suites_response,
};
use crate::app_state::AppState;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow::{
    CreateWorkflowFromTemplateInput, DeleteWorkflowDefinitionInput,
    DuplicateWorkflowDefinitionInput, GetWorkflowDefinitionInput, GetWorkflowDeleteImpactInput,
    GetWorkflowExecutionSnapshotInput, SaveWorkflowDefinitionInput,
    SetDefaultWorkflowDefinitionInput, WorkflowDefinitionListResponse, WorkflowDefinitionRecord,
    WorkflowDeleteImpact, WorkflowExecutionSnapshot, WorkflowTemplateListResponse,
};
use crate::types::workflow_wizard::{
    CreateWorkflowFromWizardInput, CreateWorkflowFromWizardResult,
    WorkflowTemplateSuiteListResponse,
};

#[tauri::command]
pub fn list_workflow_templates() -> Result<WorkflowTemplateListResponse, CommandError> {
    list_workflow_templates_response()
}

#[tauri::command]
// allow-sync-tauri-command: pure in-memory static JSON lookup matching list_workflow_templates
pub fn list_workflow_template_suites() -> Result<WorkflowTemplateSuiteListResponse, CommandError> {
    list_workflow_template_suites_response()
}

#[tauri::command]
pub async fn create_workflow_from_wizard(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateWorkflowFromWizardInput,
) -> Result<CreateWorkflowFromWizardResult, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        create_workflow_from_wizard_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to create workflow from wizard.", error))?
}

#[tauri::command]
pub async fn list_workflow_definitions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<WorkflowDefinitionListResponse, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || list_workflow_definitions_in_data_dir(data_dir))
        .await
        .map_err(|error| join_error("Failed to list workflow definitions.", error))?
}

#[tauri::command]
pub async fn get_workflow_definition(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_workflow_definition_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to load workflow definition.", error))?
}

#[tauri::command]
pub async fn create_workflow_from_template(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: CreateWorkflowFromTemplateInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        create_workflow_from_template_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to create workflow from template.", error))?
}

#[tauri::command]
pub async fn save_workflow_definition(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SaveWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        save_workflow_definition_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to save workflow definition.", error))?
}

#[tauri::command]
pub async fn duplicate_workflow_definition(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DuplicateWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        duplicate_workflow_definition_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to duplicate workflow definition.", error))?
}

#[tauri::command]
pub async fn set_default_workflow_definition(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: SetDefaultWorkflowDefinitionInput,
) -> Result<WorkflowDefinitionRecord, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        set_default_workflow_definition_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to set default workflow definition.", error))?
}

#[tauri::command]
pub async fn get_workflow_delete_impact(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetWorkflowDeleteImpactInput,
) -> Result<WorkflowDeleteImpact, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        get_workflow_delete_impact_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to inspect workflow delete impact.", error))?
}

#[tauri::command]
pub async fn delete_workflow_definition(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: DeleteWorkflowDefinitionInput,
) -> Result<(), CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        delete_workflow_definition_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to delete workflow definition.", error))?
}

#[tauri::command]
pub async fn get_workflow_execution_snapshot(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: Option<GetWorkflowExecutionSnapshotInput>,
) -> Result<WorkflowExecutionSnapshot, CommandError> {
    let data_dir = prepare_workflow_data_dir(&app, &state)?;
    let input = input.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        get_workflow_execution_snapshot_in_data_dir(data_dir, input)
    })
    .await
    .map_err(|error| join_error("Failed to load workflow execution snapshot.", error))?
}

fn prepare_workflow_data_dir(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<PathBuf, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to resolve application data directory.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    crate::local_data_service::initialize_shared_local_data(&state.local_data, &data_dir, || {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to acquire local data lock.",
        )
    })?;

    Ok(data_dir)
}

fn join_error(message: &str, error: tauri::Error) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
