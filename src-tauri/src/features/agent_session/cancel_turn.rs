//! 中断运行中 Agent Turn 的同步编排与滞留运行态自愈兜底。

use rusqlite::Connection;

use super::commands::build_agent_session_service;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[cfg(test)]
pub(super) fn execute_cancel_agent_turn(
    connection: &Connection,
    agent_sessions: &AgentSessionRegistry,
    project_id: i64,
    session_id: i64,
    emit_stream_event: impl FnOnce(AgentStreamEvent),
) -> Result<(), CommandError> {
    execute_cancel_agent_turn_with_broadcaster(
        connection,
        agent_sessions,
        project_id,
        session_id,
        None,
        emit_stream_event,
    )
}

pub(crate) fn execute_cancel_agent_turn_with_broadcaster(
    connection: &Connection,
    agent_sessions: &AgentSessionRegistry,
    project_id: i64,
    session_id: i64,
    broadcaster: Option<&AgentEventBroadcaster>,
    emit_stream_event: impl FnOnce(AgentStreamEvent),
) -> Result<(), CommandError> {
    let service = build_agent_session_service(connection);
    let session = service.find_project_session_record(project_id, session_id)?;
    let reconcile_stale_running_turn = || -> Result<(), CommandError> {
        super::timeline::close_running_subagents_in_log_with_broadcaster(
            &session.log_path,
            session.provider_session_id.as_deref(),
            project_id,
            session_id,
            broadcaster,
        )?;
        emit_stream_event(AgentStreamEvent::TurnCanceled {
            turn_id: None,
            reason: "no_interruptible_turn".into(),
        });
        Ok(())
    };

    let Some(handle) = agent_sessions.get(session_id) else {
        // 进程已退出：没有可中断的 turn。收口日志里的 running 子智能体，
        // 并广播取消，让停止按钮回到可输入，而不是停在错误提示上。
        return reconcile_stale_running_turn();
    };

    match handle.cancel_turn() {
        Ok(()) => Ok(()),
        Err(AgentSessionError::NotRunning(_)) => {
            if let Some(removed) = agent_sessions.unregister(session_id) {
                removed.shutdown();
            }
            if AgentSessionRepository::new(connection)
                .is_turn_in_progress(session_id)
                .unwrap_or(false)
            {
                reconcile_stale_running_turn()?;
            }
            Ok(())
        }
        Err(AgentSessionError::NoInterruptibleTurn) => {
            let stale_running = AgentSessionRepository::new(connection)
                .is_turn_in_progress(session_id)
                .map_err(|error| {
                    CommandError::new(
                        CommandErrorCode::AgentSessionPersistenceFailed,
                        "Failed to read agent session turn state.",
                    )
                    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
                })?;
            if stale_running {
                reconcile_stale_running_turn()
            } else {
                Err(super::service::agent_session_error_to_command_error(
                    AgentSessionError::NoInterruptibleTurn,
                ))
            }
        }
        Err(error) => Err(super::service::agent_session_error_to_command_error(error)),
    }
}

#[cfg(test)]
#[path = "cancel_turn_tests.rs"]
mod tests;
