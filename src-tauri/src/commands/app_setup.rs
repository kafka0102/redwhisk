use std::path::Path;
use std::sync::{Arc, RwLock};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::agent::latest_output_writer::LatestOutputWriter;
use crate::agent::pty_title_writer::PtyTitleWriter;
use crate::app_state::AppState;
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
struct TerminalOutputEventPayload {
    project_id: i64,
    session_id: i64,
    sequence: u64,
    data: String,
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
        let _ = output_app_handle.emit(AGENT_SESSION_TERMINAL_OUTPUT_EVENT, payload);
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
    state.agent_event_broadcaster.register_stream_event_hook(
        move |_project_id, session_id, _event| {
            activity_sessions.touch_activity(session_id);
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

/// 后台串行启动数据库链路：先初始化共享 `local_data`（随即释放锁），再按序启动 outbox、
/// 恢复工作流、播种内置 agent，并在末尾低优先级回收增量空闲页。
pub(crate) fn run_startup_database_pipeline(app_handle: &tauri::AppHandle, data_dir: &Path) {
    let state = app_handle.state::<AppState>();
    run_startup_database_pipeline_with(
        &state.local_data,
        data_dir,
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

pub(crate) fn run_startup_database_pipeline_with<FStartOutbox, FRecover, FSeed>(
    local_data: &RwLock<LocalDataService>,
    data_dir: &Path,
    start_outbox: FStartOutbox,
    recover_workflows: FRecover,
    seed_builtin_agents: FSeed,
) where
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

    start_outbox();
    recover_workflows();
    if let Err(error) = seed_builtin_agents(data_dir) {
        eprintln!("[settings] builtin agent auto-seeding failed: {error:?}");
    }
    features::agent_session::session_log_gc::run_session_log_gc_in_data_dir(
        data_dir,
        features::agent_session::session_log_gc::SessionLogBudgetConfig::default(),
    );
    LocalDataService::reclaim_incremental_pages_in_data_dir(data_dir);
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex, RwLock};

    use rusqlite::params;

    use super::run_startup_database_pipeline_with;
    use crate::db::connection::DatabaseConfig;
    use crate::local_data_service::LocalDataService;
    use crate::types::errors::{CommandError, CommandErrorCode};

    fn create_freelist_bloat(data_dir: &Path) -> (i64, i64) {
        let database = DatabaseConfig::new(data_dir)
            .open()
            .expect("open initialized db for bloat");
        let padding = "p".repeat(4096);
        {
            let tx = database
                .connection
                .unchecked_transaction()
                .expect("begin tx");
            for id in 1..=120 {
                let name = format!("startup-bloat-{id}");
                let repo_path = format!("/tmp/startup-bloat-{id}-{padding}");
                tx.execute(
                    "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
                     VALUES (?1, ?2, 1, 1)",
                    params![name, repo_path],
                )
                .expect("insert bloat");
            }
            tx.commit().expect("commit bloat");
        }
        database
            .connection
            .execute("DELETE FROM projects WHERE name LIKE 'startup-bloat-%'", [])
            .expect("delete bloat");
        let freelist: i64 = database
            .connection
            .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
            .expect("freelist");
        let page_count: i64 = database
            .connection
            .query_row("PRAGMA page_count;", [], |row| row.get(0))
            .expect("page_count");
        assert!(freelist > 0);
        (freelist, page_count)
    }

    use std::path::Path;

    #[test]
    fn startup_database_pipeline_runs_steps_in_order_after_releasing_lock_and_reclaims_freelist() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        // 预先初始化并造出 freelist 碎片，验证启动链会复用已初始化目录并在末尾回收空闲页。
        let mut preload = LocalDataService::new();
        preload.initialize(temp_dir.path()).expect("preload");
        let (freelist_before, page_count_before) = create_freelist_bloat(temp_dir.path());

        let local_data = Arc::new(RwLock::new(LocalDataService::new()));
        let steps = Arc::new(Mutex::new(Vec::<&'static str>::new()));

        let steps_outbox = Arc::clone(&steps);
        let ld_outbox = Arc::clone(&local_data);
        let dir_outbox = temp_dir.path().to_path_buf();

        let steps_recover = Arc::clone(&steps);
        let steps_seed = Arc::clone(&steps);

        run_startup_database_pipeline_with(
            &local_data,
            temp_dir.path(),
            || {
                assert!(
                    ld_outbox.try_write().is_ok(),
                    "local_data lock must be released before outbox worker starts"
                );
                assert!(
                    ld_outbox
                        .read()
                        .expect("lock local_data")
                        .is_initialized(&dir_outbox),
                    "database must be initialized before outbox worker starts"
                );
                steps_outbox.lock().expect("steps").push("outbox");
            },
            || {
                steps_recover.lock().expect("steps").push("recover");
            },
            |_| {
                steps_seed.lock().expect("steps").push("seed");
                Ok(())
            },
        );

        assert_eq!(
            *steps.lock().expect("steps"),
            vec!["outbox", "recover", "seed"]
        );

        let reopened = DatabaseConfig::new(temp_dir.path())
            .open()
            .expect("reopen after pipeline");
        let freelist_after: i64 = reopened
            .connection
            .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
            .expect("freelist_after");
        let page_count_after: i64 = reopened
            .connection
            .query_row("PRAGMA page_count;", [], |row| row.get(0))
            .expect("page_count_after");
        assert!(freelist_after < freelist_before);
        assert!(page_count_after < page_count_before);
    }

    #[test]
    fn startup_database_pipeline_degrades_gracefully_on_init_failure_and_seed_error() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let file_instead_of_dir = temp_dir.path().join("not-a-dir");
        std::fs::write(&file_instead_of_dir, b"blocking").expect("write file");

        let local_data = RwLock::new(LocalDataService::new());
        let ran_downstream = std::cell::Cell::new(false);
        run_startup_database_pipeline_with(
            &local_data,
            &file_instead_of_dir,
            || ran_downstream.set(true),
            || ran_downstream.set(true),
            |_| {
                ran_downstream.set(true);
                Ok(())
            },
        );
        assert!(
            !ran_downstream.get(),
            "downstream steps must not run when initialize fails"
        );

        // 初始化成功但 seed 失败时，不应 panic，且仍执行末尾 freelist 回收。
        let ok_dir = tempfile::tempdir().expect("ok dir");
        let ok_local_data = RwLock::new(LocalDataService::new());
        let mut seed_called = false;
        run_startup_database_pipeline_with(
            &ok_local_data,
            ok_dir.path(),
            || {},
            || {},
            |_| {
                seed_called = true;
                Err(CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "seed failed",
                ))
            },
        );
        assert!(seed_called);

        // local_data 锁已 poison 时也应安全降级返回，不触发下游且不 panic。
        let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
        let poisoned_clone = Arc::clone(&poisoned);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_clone.write().expect("lock to poison");
            panic!("intentional poison");
        })
        .join();
        let poisoned_downstream = std::cell::Cell::new(false);
        run_startup_database_pipeline_with(
            &poisoned,
            ok_dir.path(),
            || poisoned_downstream.set(true),
            || poisoned_downstream.set(true),
            |_| {
                poisoned_downstream.set(true);
                Ok(())
            },
        );
        assert!(
            !poisoned_downstream.get(),
            "downstream steps must not run when local_data lock is poisoned"
        );
    }
}
