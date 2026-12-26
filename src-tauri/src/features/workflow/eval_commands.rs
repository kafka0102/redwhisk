use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use super::engine::runtime_events::emit_workflow_session_list_changed;
use super::engine::runtime_manager::WorkflowRuntimeManager;
use super::telemetry::collector::list_run_node_telemetry;
use super::telemetry::retro_aggregator::{
    generate_retro_report as agg_generate_retro, list_retro_reports as agg_list_retro,
};
use super::telemetry::retro_deep_dive::launch_retro_deep_dive_session as launch_deep_dive_impl;
use super::telemetry::run_eval::{
    apply_run_eval_recommendation as eval_apply_rec, evaluate_and_persist_run_eval,
    get_run_eval_by_run_id, preview_run_eval_recommendation as eval_preview_rec,
};
use super::telemetry::run_eval_retro::launch_run_manual_retro as launch_manual_retro_impl;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
#[cfg(test)]
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::app_state::AppState;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::workflow_eval::{
    ApplyRunEvalRecommendationInput, GenerateRetroReportInput, GetWorkflowRunTelemetryAndEvalInput,
    LaunchRetroDeepDiveInput, LaunchRetroDeepDiveResponse, LaunchRunManualRetroInput,
    LaunchRunManualRetroResponse, ListRetroReportsInput, PreviewRunEvalRecommendationInput,
    RecalculateWorkflowRunEvalInput, RetroReportListResponse, RetroReportRecord,
    RunEvalRecommendationPreview, WorkflowRunEvalRecord, WorkflowRunTelemetryAndEvalResponse,
};
use crate::types::workflow_run::WorkflowRunStatus;

fn now_millis() -> Result<i64, CommandError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .map_err(|e| persistence_err("System clock error.", e))
}

fn persistence_err(message: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionPersistenceFailed, message)
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
}

fn open_migrated_db(data_dir: &PathBuf) -> Result<crate::db::connection::Database, CommandError> {
    let db = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&db.connection)
        .map_err(|e| persistence_err("Database migration failed.", e))?;
    Ok(db)
}

pub(crate) fn get_workflow_run_telemetry_and_eval_in_connection(
    conn: &Connection,
    run_id: i64,
) -> Result<WorkflowRunTelemetryAndEvalResponse, CommandError> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM workflow_runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| persistence_err("Failed to query workflow run.", e))?;
    if exists.is_none() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Workflow run was not found.",
        )
        .with_reason("workflowRunNotFound"));
    }
    let telemetry = list_run_node_telemetry(conn, run_id)?;
    let eval = get_run_eval_by_run_id(conn, run_id)?;
    Ok(WorkflowRunTelemetryAndEvalResponse {
        run_id,
        telemetry,
        eval,
    })
}

pub(crate) fn preview_run_eval_recommendation_in_connection(
    conn: &Connection,
    input: PreviewRunEvalRecommendationInput,
) -> Result<RunEvalRecommendationPreview, CommandError> {
    eval_preview_rec(
        conn,
        input.eval_id,
        &input.recommendation_id,
        input.anchor_id.as_deref(),
        input.instruction_text.as_deref(),
    )
}

pub(crate) fn apply_run_eval_recommendation_in_connection(
    conn: &Connection,
    input: ApplyRunEvalRecommendationInput,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let now_ms = now_millis()?;
    eval_apply_rec(
        conn,
        input.eval_id,
        &input.recommendation_id,
        input.anchor_id.as_deref(),
        input.instruction_text.as_deref(),
        now_ms,
    )
}

pub(crate) fn recalculate_workflow_run_eval_in_connection(
    conn: &Connection,
    input: RecalculateWorkflowRunEvalInput,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let detail = WorkflowRunRepository::new(conn)
        .get_run_detail(input.run_id)
        .map_err(|e| persistence_err("Failed to query workflow run for recalculation.", e))?
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Workflow run was not found for RunEval recalculation.",
            )
            .with_reason("runEvalNotFound")
        })?;
    if !matches!(
        detail.run.status,
        WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
    ) {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "RunEval can only be recalculated for terminal workflow runs.",
        )
        .with_reason("runEvalNotTerminal"));
    }
    let now_ms = now_millis()?;
    evaluate_and_persist_run_eval(conn, &detail, now_ms)
}

pub(crate) fn generate_retro_report_in_connection(
    conn: &Connection,
    input: GenerateRetroReportInput,
) -> Result<RetroReportRecord, CommandError> {
    let now_ms = now_millis()?;
    agg_generate_retro(conn, input, now_ms)
}

pub(crate) fn list_retro_reports_in_connection(
    conn: &Connection,
    input: ListRetroReportsInput,
) -> Result<RetroReportListResponse, CommandError> {
    let reports = agg_list_retro(conn, input)?;
    Ok(RetroReportListResponse { reports })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn launch_retro_deep_dive_session_in_connection(
    conn: &Connection,
    data_dir: &std::path::Path,
    input: LaunchRetroDeepDiveInput,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    agent_skills: &AgentSkillIndex,
    #[cfg(test)] factory: &dyn AgentSessionProviderFactory,
) -> Result<(LaunchRetroDeepDiveResponse, i64), CommandError> {
    let report_project_id: i64 = conn
        .query_row(
            "SELECT project_id FROM retro_reports WHERE id = ?1",
            params![input.report_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| persistence_err("Failed to query retro report.", e))?
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Retro report was not found.",
            )
            .with_reason("retroReportNotFound")
        })?;
    let resp = launch_deep_dive_impl(
        conn,
        data_dir,
        input,
        pty_sessions,
        agent_registry,
        broadcaster,
        agent_skills,
        #[cfg(test)]
        factory,
    )?;
    Ok((resp, report_project_id))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn launch_run_manual_retro_in_connection(
    conn: &Connection,
    data_dir: &std::path::Path,
    input: LaunchRunManualRetroInput,
    pty_sessions: &PtySessionManager,
    agent_registry: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    agent_skills: &AgentSkillIndex,
    #[cfg(test)] factory: &dyn AgentSessionProviderFactory,
) -> Result<(LaunchRunManualRetroResponse, i64), CommandError> {
    let run_project_id: i64 = conn
        .query_row(
            "SELECT project_id FROM workflow_runs WHERE id = ?1",
            params![input.run_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| persistence_err("Failed to query workflow run for manual retro.", e))?
        .ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Workflow run was not found.",
            )
            .with_reason("workflowRunNotFound")
        })?;
    let resp = launch_manual_retro_impl(
        conn,
        data_dir,
        input,
        pty_sessions,
        agent_registry,
        broadcaster,
        agent_skills,
        #[cfg(test)]
        factory,
    )?;
    Ok((resp, run_project_id))
}

#[tauri::command]
pub async fn get_workflow_run_telemetry_and_eval(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetWorkflowRunTelemetryAndEvalInput,
) -> Result<WorkflowRunTelemetryAndEvalResponse, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        get_workflow_run_telemetry_and_eval_in_connection(&db.connection, input.run_id)
    })
    .await
    .map_err(|e| persistence_err("Failed to query run telemetry and eval.", e))?
}

#[tauri::command]
pub async fn preview_run_eval_recommendation(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: PreviewRunEvalRecommendationInput,
) -> Result<RunEvalRecommendationPreview, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        preview_run_eval_recommendation_in_connection(&db.connection, input)
    })
    .await
    .map_err(|e| persistence_err("Failed to preview run eval recommendation.", e))?
}

#[tauri::command]
pub async fn apply_run_eval_recommendation(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ApplyRunEvalRecommendationInput,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        apply_run_eval_recommendation_in_connection(&db.connection, input)
    })
    .await
    .map_err(|e| persistence_err("Failed to apply run eval recommendation.", e))?
}

#[tauri::command]
pub async fn recalculate_workflow_run_eval(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RecalculateWorkflowRunEvalInput,
) -> Result<WorkflowRunEvalRecord, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        recalculate_workflow_run_eval_in_connection(&db.connection, input)
    })
    .await
    .map_err(|e| persistence_err("Failed to recalculate workflow run eval.", e))?
}

#[tauri::command]
pub async fn generate_retro_report(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GenerateRetroReportInput,
) -> Result<RetroReportRecord, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        generate_retro_report_in_connection(&db.connection, input)
    })
    .await
    .map_err(|e| persistence_err("Failed to generate retro report.", e))?
}

#[tauri::command]
pub async fn list_retro_reports(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListRetroReportsInput,
) -> Result<RetroReportListResponse, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        list_retro_reports_in_connection(&db.connection, input)
    })
    .await
    .map_err(|e| persistence_err("Failed to list retro reports.", e))?
}

#[tauri::command]
pub async fn launch_retro_deep_dive_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: LaunchRetroDeepDiveInput,
) -> Result<LaunchRetroDeepDiveResponse, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_registry = state.agent_sessions.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let agent_skills = state.agent_skills.clone();
    let runtime = state.workflow_runtime.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        let (resp, project_id) = launch_retro_deep_dive_session_in_connection(
            &db.connection,
            &data_dir,
            input,
            &pty_sessions,
            &agent_registry,
            &broadcaster,
            &agent_skills,
            #[cfg(test)]
            runtime.provider_factory().as_ref(),
        )?;
        let _ = &runtime;
        emit_workflow_session_list_changed(
            Some(&app_handle),
            None,
            project_id,
            Some(resp.session_id),
            "session_started",
        );
        Ok(resp)
    })
    .await
    .map_err(|e| persistence_err("Failed to launch retro deep dive session.", e))?
}

#[tauri::command]
pub async fn launch_run_manual_retro(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: LaunchRunManualRetroInput,
) -> Result<LaunchRunManualRetroResponse, CommandError> {
    let data_dir = prepare_eval_data_dir(&app, &state)?;
    let pty_sessions = state.pty_sessions.clone();
    let agent_registry = state.agent_sessions.clone();
    let broadcaster = state.agent_event_broadcaster.clone();
    let agent_skills = state.agent_skills.clone();
    let runtime = state.workflow_runtime.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = open_migrated_db(&data_dir)?;
        let (resp, project_id) = launch_run_manual_retro_in_connection(
            &db.connection,
            &data_dir,
            input,
            &pty_sessions,
            &agent_registry,
            &broadcaster,
            &agent_skills,
            #[cfg(test)]
            runtime.provider_factory().as_ref(),
        )?;
        emit_workflow_session_list_changed(
            Some(&app_handle),
            Some(&runtime),
            project_id,
            Some(resp.session_id),
            "session_started",
        );
        Ok(resp)
    })
    .await
    .map_err(|e| persistence_err("Failed to launch manual retro session.", e))?
}

fn prepare_eval_data_dir(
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
    let _ = WorkflowRuntimeManager::app_handle;
    Ok(data_dir)
}
