//! Grok ACP 会话运行时状态、退出监听与 `AcpSessionEmitter` 桥接辅助。

#[cfg(test)]
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_session_flush::{AcpFlushState, AcpSessionEmitter};
use crate::agent::grok_streaming::event_mapper::GrokStreamMapper;
use crate::agent::grok_streaming::session::format_unexpected_exit_error;
#[cfg(test)]
use crate::agent::grok_streaming::session::GrokSessionConfig;
#[cfg(test)]
use crate::agent::grok_streaming::steer::emit_all;
use crate::agent::grok_streaming::transport::{
    GrokStreamingTransport, CLIENT_INITIATED_CLOSE_REASON,
};
use crate::types::agent_session_stream::{AgentModel, AgentStreamEvent};

pub(super) struct SessionState {
    pub(super) session_id: Option<String>,
    pub(super) available_models: Vec<AgentModel>,
    pub(super) mapper: GrokStreamMapper,
}

impl AcpFlushState for SessionState {
    fn flush_due_events(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        self.mapper.flush_due_at(now)
    }

    fn flush_pending_events(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        self.mapper.flush_pending_at(now)
    }
}

pub(super) fn watch_process_exit(
    transport: &GrokStreamingTransport,
    emitter: AcpSessionEmitter<SessionState>,
) {
    let rx = transport.subscribe_eof();
    let stderr = transport.stderr_tail_handle();
    std::thread::spawn(move || {
        let Ok(reason) = rx.recv() else { return };
        if reason == CLIENT_INITIATED_CLOSE_REASON {
            return;
        }
        let error = format_unexpected_exit_error(&reason, &stderr.stderr_tail());
        emitter.run_and_emit(|guard| {
            let events = guard.mapper.on_process_exit_at(error, Instant::now());
            (events, guard.mapper.next_flush_deadline())
        });
    });
}

pub(super) fn handle_notification_with_emitter(
    emitter: &AcpSessionEmitter<SessionState>,
    method: &str,
    params: &Value,
) {
    emitter.run_and_emit(|guard| {
        let events = guard
            .mapper
            .on_notification_at(method, params, Instant::now());
        (events, guard.mapper.next_flush_deadline())
    });
}

#[cfg(test)]
pub(super) fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &GrokSessionConfig,
    method: &str,
    params: &Value,
) {
    let events = match state.lock() {
        Ok(mut guard) => guard.mapper.on_notification(method, params),
        Err(_) => return,
    };
    emit_all(config, events);
}

pub(super) fn canonical_cwd(cwd: &str) -> String {
    std::fs::canonicalize(cwd)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| cwd.trim().to_string())
}
