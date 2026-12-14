use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::agent::acp_commands::{resolve_early_commands_event, EarlyAcpCommandsCollector};
use crate::agent::deepseek_streaming::session::{
    resume_session_id_from, SessionState, SESSION_NEW_METHOD, SESSION_RESUME_METHOD,
};
use crate::agent::deepseek_streaming::transport::{
    DeepSeekStreamingError, DeepSeekStreamingTransport,
};
use crate::agent::provider_spawn::{acp_mcp_servers_json, StdioMcpServerSpec};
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
    mcp_servers: &[StdioMcpServerSpec],
) -> Result<String, DeepSeekStreamingError> {
    let serialized_mcp = acp_mcp_servers_json(mcp_servers);
    if let Some(session_id) = resume_session_id_from(resume_session_id) {
        transport.request(
            SESSION_RESUME_METHOD,
            json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": serialized_mcp }),
        )?;
        return Ok(session_id.to_string());
    }
    start_session(transport, cwd, serialized_mcp)
}

fn start_session(
    transport: &DeepSeekStreamingTransport,
    cwd: &str,
    serialized_mcp: Vec<Value>,
) -> Result<String, DeepSeekStreamingError> {
    let result = transport.request(
        SESSION_NEW_METHOD,
        json!({ "cwd": cwd, "mcpServers": serialized_mcp }),
    )?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
    use crate::agent::deepseek_streaming::session::{DeepSeekSessionConfig, DeepSeekSessionHandle};
    use crate::agent::provider_spawn::ProviderSpawnOverrides;

    #[test]
    fn open_session_serializes_empty_and_non_empty_mcp_servers_for_new_and_resume() {
        let dir = tempfile::tempdir().expect("tempdir");
        let log = dir.path().join("ds-mcp.log");
        let script = dir.path().join("fake-ds.sh");
        let body = format!(
            "#!/usr/bin/env bash\nlog=\"{}\"\nwhile IFS= read -r line; do\n  printf '%s\\n' \"$line\" >> \"$log\"\n  id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\\([0-9][0-9]*\\).*/\\1/p')\n  method=$(printf '%s' \"$line\" | sed -n 's/.*\"method\":\"\\([^\"]*\\)\".*/\\1/p')\n  case \"$method\" in\n    initialize) printf '{{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":{{\"protocolVersion\":1}}}}\\n' \"$id\" ;;\n    session/new) printf '{{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":{{\"sessionId\":\"ds-1\"}}}}\\n' \"$id\" ;;\n    session/resume) printf '{{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":{{\"sessionId\":\"ds-r\"}}}}\\n' \"$id\" ;;\n  esac\ndone\n",
            log.display()
        );
        std::fs::write(&script, body).expect("write script");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&script).expect("meta").permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&script, perms).expect("chmod");
        }

        let h1 = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
            project_id: 1,
            session_id: 10,
            binary: script.to_string_lossy().into_owned(),
            cwd: dir.path().to_string_lossy().into_owned(),
            dangerous: false,
            mode_id: None,
            resume_session_id: None,
            broadcaster: AgentEventBroadcaster::new(),
            spawn_overrides: ProviderSpawnOverrides::default(),
            event_log: Arc::new(Mutex::new(Vec::new())),
        })
        .expect("start empty");
        h1.shutdown();

        let h2 = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
            project_id: 1,
            session_id: 11,
            binary: script.to_string_lossy().into_owned(),
            cwd: dir.path().to_string_lossy().into_owned(),
            dangerous: false,
            mode_id: None,
            resume_session_id: Some("ds-r".to_string()),
            broadcaster: AgentEventBroadcaster::new(),
            spawn_overrides: ProviderSpawnOverrides {
                extra_args: vec![],
                extra_env: vec![],
                mcp_servers: vec![StdioMcpServerSpec {
                    name: "redwhisk_gate".to_string(),
                    command: "/bin/redwhisk".to_string(),
                    args: vec!["gate-mcp".to_string()],
                    env: vec![("REDWHISK_GATE_TOKEN".to_string(), "tok-2".to_string())],
                }],
            },
            event_log: Arc::new(Mutex::new(Vec::new())),
        })
        .expect("start resume with mcp");
        h2.shutdown();

        let logged = std::fs::read_to_string(&log).expect("log");
        let new_line = logged
            .lines()
            .find(|l| l.contains(r#""method":"session/new""#))
            .expect("session/new");
        let new_json: Value = serde_json::from_str(new_line).expect("json");
        assert_eq!(new_json["params"]["mcpServers"], json!([]));

        let resume_line = logged
            .lines()
            .find(|l| l.contains(r#""method":"session/resume""#))
            .expect("session/resume");
        let resume_json: Value = serde_json::from_str(resume_line).expect("json");
        assert_eq!(
            resume_json["params"]["mcpServers"],
            json!([{
                "name": "redwhisk_gate",
                "command": "/bin/redwhisk",
                "args": ["gate-mcp"],
                "env": [{ "name": "REDWHISK_GATE_TOKEN", "value": "tok-2" }]
            }])
        );
    }
}
