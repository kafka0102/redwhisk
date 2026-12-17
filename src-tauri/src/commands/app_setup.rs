use std::path::Path;
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::agent::latest_output_writer::LatestOutputWriter;
use crate::agent::pty_title_writer::PtyTitleWriter;
use crate::app_state::AppState;
use crate::features;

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
    let slash_commands = state.agent_slash_commands.clone();
    state
        .agent_event_broadcaster
        .set_available_commands_handler(move |agent_type, project_id, commands| {
            slash_commands.update(agent_type, project_id, commands.to_vec());
        });

    state.outbox_worker.start(
        app_handle.clone(),
        data_dir.to_path_buf(),
        state.secret_store.clone(),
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
