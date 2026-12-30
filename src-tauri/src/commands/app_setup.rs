use std::path::Path;
use std::sync::{Arc, RwLock};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::agent::latest_output_writer::LatestOutputWriter;
use crate::agent::pty_title_writer::PtyTitleWriter;
use crate::app_state::AppState;
use crate::db::agent_session_maintenance_repository::{
    AgentSessionMaintenanceRepository, SOFT_DELETE_GC_BATCH_SIZE, SOFT_DELETE_GC_STARTUP_MAX_ROWS,
    SOFT_DELETE_GC_TTL_MS,
};
use crate::db::connection::{open_initialized, DatabaseConfig};
use crate::features;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandError;

const AGENT_SESSION_TERMINAL_OUTPUT_EVENT: &str = "agent-session-terminal-output";
const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedFromTitlePayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TerminalOutputEventPayload {
    pub(crate) project_id: i64,
    pub(crate) session_id: i64,
    pub(crate) sequence: u64,
    pub(crate) data: String,
}

pub(crate) fn emit_terminal_output_with<F>(payload: TerminalOutputEventPayload, emit_to_target: F)
where
    F: FnOnce(&str, &str, TerminalOutputEventPayload),
{
    emit_to_target(
        crate::MAIN_WINDOW_LABEL,
        AGENT_SESSION_TERMINAL_OUTPUT_EVENT,
        payload,
    );
}

fn emit_agent_session_list_changed_from_title(
    app_handle: &tauri::AppHandle,
    project_id: i64,
    session_id: i64,
) {
    let _ = app_handle.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        AgentSessionListChangedFromTitlePayload {
            project_id,
            session_id: Some(session_id),
            reason: "session_title_updated",
        },
    );
}

pub(crate) fn configure_runtime_sinks(app_handle: &tauri::AppHandle, data_dir: &Path) {
    let state = app_handle.state::<AppState>();
    let output_app_handle = app_handle.clone();
    let latest_output_writer = LatestOutputWriter::new(data_dir.to_path_buf());
    let output_writer_for_sink = latest_output_writer.clone();
    state.pty_sessions.set_output_sink(move |event| {
        output_writer_for_sink.record_terminal_output(&event);
        let payload = TerminalOutputEventPayload {
            project_id: event.project_id,
            session_id: event.session_id,
            sequence: event.sequence,
            data: STANDARD.encode(&event.data),
        };
        emit_terminal_output_with(payload, |target, event_name, payload| {
            let _ = output_app_handle.emit_to(target, event_name, payload);
        });
    });

    let title_app_handle = app_handle.clone();
    let pty_title_writer =
        PtyTitleWriter::new(data_dir.to_path_buf(), move |project_id, session_id| {
            emit_agent_session_list_changed_from_title(&title_app_handle, project_id, session_id);
        });
    let title_writer_for_sink = pty_title_writer.clone();
    state
        .pty_sessions
        .set_title_sink(move |project_id, session_id, title| {
            title_writer_for_sink.record_title(project_id, session_id, title);
        });
    state
        .pty_sessions
        .add_exit_sink(Arc::new(move |session_id| {
            latest_output_writer.finish_session(session_id);
            pty_title_writer.finish_session(session_id);
        }));

    state
        .agent_event_broadcaster
        .set_app_handle(app_handle.clone());
    let active_log_broadcaster = state.agent_event_broadcaster.clone();
    features::agent_session::session_log_gc::register_active_log_paths_provider(Arc::new(
        move || active_log_broadcaster.active_log_paths(),
    ));
    let slash_commands = state.agent_slash_commands.clone();
    state
        .agent_event_broadcaster
        .set_available_commands_handler(move |agent_type, project_id, commands| {
            slash_commands.update(agent_type, project_id, commands.to_vec());
        });
    let activity_sessions = state.agent_sessions.clone();
    let app_nap_guard = state.app_nap_guard.clone();
    state.agent_event_broadcaster.register_stream_event_hook(
        move |_project_id, session_id, event| {
            activity_sessions.touch_activity(session_id);
            if matches!(
                event,
                crate::types::agent_session_stream::AgentStreamEvent::TurnStarted { .. }
            ) {
                app_nap_guard.set_active(true);
            }
        },
    );

    let outbox_app_handle = app_handle.clone();
    let outbox_handle = state.outbox_worker.clone();
    state
        .agent_event_broadcaster
        .register_turn_lifecycle_hook(move |evt| {
            if let crate::agent::broadcaster_lifecycle::AgentTurnLifecycleEvent::TurnCompleted {
                session_id,
                turn_id,
                ..
            } = evt
            {
                let app_handle = outbox_app_handle.clone();
                let worker = outbox_handle.clone();
                let sid = *session_id;
                let tid = turn_id.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    features::issue::handle_turn_completed_for_outbox(
                        &app_handle,
                        &worker,
                        sid,
                        tid,
                    );
                });
            }
        });
}

fn current_startup_epoch_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok())
        .unwrap_or(0)
}

fn reconcile_startup_orphan_sessions<FIsActive>(data_dir: &Path, is_active: &FIsActive, now_ms: i64)
where
    FIsActive: Fn(i64) -> bool,
{
    let config = DatabaseConfig::new(data_dir);
    let database = match open_initialized(&config) {
        Ok(database) => database,
        Err(error) => {
            eprintln!("[startup] failed to open db for orphan session reconcile: {error}");
            return;
        }
    };
    let targets = match AgentSessionMaintenanceRepository::new(&database.connection)
        .reconcile_orphan_running_sessions_globally_with(is_active, now_ms)
    {
        Ok(targets) => targets,
        Err(error) => {
            eprintln!("[startup] global orphan running session reconcile failed: {error}");
            return;
        }
    };
    for target in targets {
        if let Err(error) = features::agent_session::close_running_subagents_in_log(
            &target.log_path,
            target.provider_session_id.as_deref(),
            target.project_id,
            target.session_id,
        ) {
            eprintln!(
                "[startup] failed to close orphan subagents for session {}: {error:?}",
                target.session_id
            );
        }
    }
}

fn purge_startup_expired_soft_deleted_sessions(data_dir: &Path, now_ms: i64) {
    let config = DatabaseConfig::new(data_dir);
    let database = match open_initialized(&config) {
        Ok(database) => database,
        Err(error) => {
            eprintln!("[startup] failed to open db for soft-delete gc: {error}");
            return;
        }
    };
    match AgentSessionMaintenanceRepository::new(&database.connection)
        .purge_expired_soft_deleted_sessions_capped(
            now_ms,
            SOFT_DELETE_GC_TTL_MS,
            SOFT_DELETE_GC_BATCH_SIZE,
            SOFT_DELETE_GC_STARTUP_MAX_ROWS,
        ) {
        Ok(purged) if !purged.is_empty() => {
            features::agent_session::cleanup_pruned_sessions_disk_storage(data_dir, &purged);
        }
        Ok(_) => {}
        Err(error) => {
            eprintln!("[startup] soft-delete gc failed: {error}");
        }
    }
}

/// 后台串行启动数据库链路：先初始化共享 `local_data`（随即释放锁），再按序收敛孤儿
/// `running` 会话、启动 outbox、恢复工作流、播种内置 agent、分批物理清理过期软删行，
/// 并在末尾低优先级回收增量空闲页。
pub(crate) fn run_startup_database_pipeline(app_handle: &tauri::AppHandle, data_dir: &Path) {
    let state = app_handle.state::<AppState>();
    let now_ms = current_startup_epoch_millis();
    run_startup_database_pipeline_with(
        &state.local_data,
        data_dir,
        |session_id| {
            state.pty_sessions.contains(session_id) || state.agent_sessions.contains(session_id)
        },
        now_ms,
        || {
            state.outbox_worker.start(
                app_handle.clone(),
                data_dir.to_path_buf(),
                state.secret_store.clone(),
            );
            state
                .hibernation_worker
                .start(data_dir.to_path_buf(), state.agent_sessions.clone());
        },
        || {
            features::workflow::run_commands::recover_workflow_runs_on_startup(&state, data_dir);
        },
        |dir| features::settings::SettingsService::seed_builtin_agents_in_data_dir(dir),
    );
}

pub(crate) fn run_startup_database_pipeline_with<FIsActive, FStartOutbox, FRecover, FSeed>(
    local_data: &RwLock<LocalDataService>,
    data_dir: &Path,
    is_active: FIsActive,
    now_ms: i64,
    start_outbox: FStartOutbox,
    recover_workflows: FRecover,
    seed_builtin_agents: FSeed,
) where
    FIsActive: Fn(i64) -> bool,
    FStartOutbox: FnOnce(),
    FRecover: FnOnce(),
    FSeed: FnOnce(&Path) -> Result<(), CommandError>,
{
    let init_result = {
        let mut guard = match local_data.write() {
            Ok(guard) => guard,
            Err(poisoned) => {
                eprintln!("[startup] local_data lock poisoned during startup pipeline: {poisoned}");
                return;
            }
        };
        guard.initialize(data_dir)
    };
    if let Err(error) = init_result {
        eprintln!("[startup] local data initialization failed: {error}");
        return;
    }

    reconcile_startup_orphan_sessions(data_dir, &is_active, now_ms);
    start_outbox();
    recover_workflows();
    if let Err(error) = seed_builtin_agents(data_dir) {
        eprintln!("[settings] builtin agent auto-seeding failed: {error:?}");
    }
    purge_startup_expired_soft_deleted_sessions(data_dir, now_ms);
    features::agent_session::prune_active_projects_in_data_dir(data_dir, now_ms);
    features::agent_session::session_log_gc::run_session_log_gc_in_data_dir(
        data_dir,
        features::agent_session::session_log_gc::SessionLogBudgetConfig::default(),
    );
    LocalDataService::reclaim_incremental_pages_in_data_dir(data_dir);
}

#[cfg(test)]
#[path = "app_setup_tests.rs"]
mod tests;
