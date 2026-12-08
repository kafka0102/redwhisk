use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::agent::acp_commands::{resolve_early_commands_event, EarlyAcpCommandsCollector};
use crate::agent::deepseek_streaming::session::{
    resume_session_id_from, SessionState, SESSION_NEW_METHOD, SESSION_RESUME_METHOD,
};
use crate::agent::deepseek_streaming::transport::{
    DeepSeekStreamingError, DeepSeekStreamingTransport,
};
use crate::types::agent_session_stream::AgentStreamEvent;

pub(super) fn attach_early_commands_collector(
    transport: &DeepSeekStreamingTransport,
) -> EarlyAcpCommandsCollector {
    let collector = EarlyAcpCommandsCollector::new();
    let collector_ref = collector.clone();
    transport.set_notification_handler(Arc::new(move |method, params| {
        collector_ref.record_notification(method, params);
    }));
    collector
}

pub(super) fn backfill_early_commands(
    early_commands: &EarlyAcpCommandsCollector,
    state: &Arc<Mutex<SessionState>>,
    session_id: &str,
) -> Option<AgentStreamEvent> {
    let mut guard = state.lock().ok()?;
    resolve_early_commands_event(
        early_commands,
        session_id,
        guard.mapper.has_commands_update(),
        |commands| guard.mapper.set_available_slash_commands(commands),
    )
}

pub(super) fn open_session(
    transport: &DeepSeekStreamingTransport,
    cwd: &str,
    resume_session_id: Option<&str>,
) -> Result<String, DeepSeekStreamingError> {
    if let Some(session_id) = resume_session_id_from(resume_session_id) {
        transport.request(
            SESSION_RESUME_METHOD,
            json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": [] }),
        )?;
        return Ok(session_id.to_string());
    }
    start_session(transport, cwd)
}

fn start_session(
    transport: &DeepSeekStreamingTransport,
    cwd: &str,
) -> Result<String, DeepSeekStreamingError> {
    let result = transport.request(SESSION_NEW_METHOD, json!({ "cwd": cwd, "mcpServers": [] }))?;
    result
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| DeepSeekStreamingError::Protocol("session/new missing sessionId".into()))
}

pub(super) fn resume_failure_fact(error: &DeepSeekStreamingError) -> String {
    match error {
        DeepSeekStreamingError::ServerError { message } if !message.trim().is_empty() => {
            message.clone()
        }
        _ => "session resume rejected".to_string(),
    }
}

pub(super) fn initialize_params() -> Value {
    json!({
        "protocolVersion": 1,
        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false } },
        "clientInfo": { "name": "redwhisk", "version": env!("CARGO_PKG_VERSION") },
    })
}
