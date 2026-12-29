//! Grok ACP 会话模型目录吸收与 `session/set_model` 切换（控制 `session.rs` 行数 ≤ 500）。

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::agent::acp_commands::{resolve_early_commands_event, EarlyAcpCommandsCollector};
use crate::agent::grok_streaming::session::{
    GrokSessionConfig, SessionState, SESSION_LOAD_METHOD, SESSION_NEW_METHOD,
};
use crate::agent::grok_streaming::transport::{GrokStreamingError, GrokStreamingTransport};
use crate::agent::provider_spawn::{acp_mcp_servers_json, StdioMcpServerSpec};
use crate::types::agent_session_stream::{AgentModel, AgentStreamEvent};

pub const SESSION_SET_MODEL_METHOD: &str = "session/set_model";

pub(super) struct OpenedGrokSession {
    pub(super) session_id: String,
    pub(super) available_models: Vec<AgentModel>,
}

pub(super) fn attach_early_commands_collector(
    transport: &GrokStreamingTransport,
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

pub(super) fn open_grok_session(
    transport: &GrokStreamingTransport,
    cwd: &str,
    resume_session_id: Option<&str>,
    mcp_servers: &[StdioMcpServerSpec],
) -> Result<OpenedGrokSession, GrokStreamingError> {
    let serialized_mcp = acp_mcp_servers_json(mcp_servers);
    if let Some(session_id) = resume_session_id {
        if let Ok(loaded) = transport.request(
            SESSION_LOAD_METHOD,
            json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": serialized_mcp }),
        ) {
            return Ok(OpenedGrokSession {
                session_id: session_id.to_string(),
                available_models: extract_available_models_from_session_new(&loaded),
            });
        }
    }
    let result = transport.request(
        SESSION_NEW_METHOD,
        json!({ "cwd": cwd, "mcpServers": serialized_mcp }),
    )?;
    let session_id = result
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            GrokStreamingError::Protocol("session/new response missing sessionId".into())
        })?;
    Ok(OpenedGrokSession {
        session_id,
        available_models: extract_available_models_from_session_new(&result),
    })
}

pub fn extract_available_models_from_session_new(result: &Value) -> Vec<AgentModel> {
    let Some(models_obj) = result.get("models") else {
        return Vec::new();
    };
    let current_model_id = models_obj
        .get("currentModelId")
        .or_else(|| models_obj.get("currentModel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let Some(items) = models_obj.get("availableModels").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in items {
        let Some(model_id) = item
            .get("modelId")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let display_name = item
            .get("name")
            .or_else(|| item.get("displayName"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let is_default = match current_model_id {
            Some(current) => model_id == current,
            None => out.is_empty(),
        };
        out.push(AgentModel {
            model_id: model_id.to_string(),
            wire_model: None,
            display_name,
            is_default: Some(is_default),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        });
    }
    out
}

pub(super) fn send_set_model_request(
    transport: &GrokStreamingTransport,
    session_id: &str,
    model_id: &str,
) -> Result<(), GrokStreamingError> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() {
        return Err(GrokStreamingError::Protocol(
            "modelId must not be empty".into(),
        ));
    }
    transport
        .request(
            SESSION_SET_MODEL_METHOD,
            json!({ "sessionId": session_id, "modelId": trimmed }),
        )
        .map(|_| ())
}

pub(super) fn mark_active_model(models: &mut [AgentModel], model_id: &str) {
    let trimmed = model_id.trim();
    if models.iter().any(|model| model.model_id == trimmed) {
        for model in models.iter_mut() {
            model.is_default = Some(model.model_id == trimmed);
        }
    }
}

pub(super) fn emit_model_changed(config: &GrokSessionConfig, model_id: String) {
    let event = AgentStreamEvent::ModelChanged { model_id };
    #[cfg(test)]
    {
        if let Ok(mut log) = config.event_log.lock() {
            log.push(event.clone());
        }
    }
    config
        .broadcaster
        .emit_stream_event(config.project_id, config.session_id, event);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::grok_streaming::session::session_test_support::{
        grok_session_config, write_fake_template,
    };
    use crate::agent::grok_streaming::session::GrokSessionHandle;
    use crate::agent::session_handle::AgentSessionHandle;

    #[test]
    fn grok_session_absorbs_available_models_and_switches_via_acp() {
        let dir = tempfile::tempdir().unwrap();
        let (script, log) = write_fake_template(
            dir.path(),
            "grok-models.log",
            r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-m-1","models":{"currentModelId":"grok-4","availableModels":[{"modelId":"grok-4","name":"Grok 4"},{"modelId":"grok-4-fast","name":"Grok 4 Fast"}]}}}\n' "$id"
      ;;
    session/set_model)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
  esac
done
"#,
        );
        let config = grok_session_config(&script, dir.path(), None);
        let event_log = config.event_log.clone();
        let handle = GrokSessionHandle::start(config).expect("start");
        let as_trait: &dyn AgentSessionHandle = &handle;

        let models = as_trait.list_models().expect("list_models");
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].model_id, "grok-4");
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(models[1].model_id, "grok-4-fast");
        assert_eq!(models[1].is_default, Some(false));

        as_trait
            .set_model("grok-4-fast".to_string())
            .expect("set_model");
        let logged = std::fs::read_to_string(&log).unwrap();
        assert!(logged.contains(r#""method":"session/set_model""#));
        assert!(logged.contains(r#""modelId":"grok-4-fast""#));
        let updated = as_trait.list_models().expect("list_models after switch");
        assert_eq!(updated[0].is_default, Some(false));
        assert_eq!(updated[1].is_default, Some(true));
        let events = event_log.lock().unwrap();
        assert!(events.iter().any(|e| matches!(
            e,
            AgentStreamEvent::ModelChanged { model_id } if model_id == "grok-4-fast"
        )));

        handle.shutdown();
    }

    #[test]
    fn grok_session_set_model_error_does_not_emit_model_changed() {
        let dir = tempfile::tempdir().unwrap();
        let (script, _log) = write_fake_template(
            dir.path(),
            "grok-models-err.log",
            r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-m-err","models":{"currentModelId":"grok-4","availableModels":[{"modelId":"grok-4"}]}}}\n' "$id"
      ;;
    session/set_model)
      printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32602,"message":"unknown model"}}\n' "$id"
      ;;
  esac
done
"#,
        );
        let config = grok_session_config(&script, dir.path(), None);
        let event_log = config.event_log.clone();
        let handle = GrokSessionHandle::start(config).expect("start");
        let as_trait: &dyn AgentSessionHandle = &handle;

        let err = as_trait.set_model("nonexistent".to_string());
        assert!(err.is_err());
        let events = event_log.lock().unwrap();
        assert!(!events
            .iter()
            .any(|e| matches!(e, AgentStreamEvent::ModelChanged { .. })));

        handle.shutdown();
    }

    #[test]
    fn open_grok_session_serializes_empty_and_non_empty_mcp_servers_for_new_and_load() {
        let dir = tempfile::tempdir().unwrap();
        let (script, log) = write_fake_template(
            dir.path(),
            "grok-mcp.log",
            r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-mcp-1"}}\n' "$id"
      ;;
    session/load)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-mcp-load"}}\n' "$id"
      ;;
  esac
done
"#,
        );
        let h1 = GrokSessionHandle::start(grok_session_config(&script, dir.path(), None))
            .expect("start empty");
        h1.shutdown();

        let mut cfg = grok_session_config(&script, dir.path(), None);
        cfg.resume_session_id = Some("grok-mcp-load".to_string());
        cfg.spawn_overrides.mcp_servers = vec![StdioMcpServerSpec {
            name: "redwhisk_gate".to_string(),
            command: "/bin/redwhisk".to_string(),
            args: vec!["gate-mcp".to_string()],
            env: vec![("REDWHISK_GATE_TOKEN".to_string(), "tok-3".to_string())],
        }];
        let h2 = GrokSessionHandle::start(cfg).expect("start load with mcp");
        h2.shutdown();

        let logged = std::fs::read_to_string(&log).unwrap();
        let new_line = logged
            .lines()
            .find(|l| l.contains(r#""method":"session/new""#))
            .expect("session/new");
        let new_json: Value = serde_json::from_str(new_line).unwrap();
        assert_eq!(new_json["params"]["mcpServers"], json!([]));

        let load_line = logged
            .lines()
            .find(|l| l.contains(r#""method":"session/load""#))
            .expect("session/load");
        let load_json: Value = serde_json::from_str(load_line).unwrap();
        assert_eq!(
            load_json["params"]["mcpServers"],
            json!([{
                "name": "redwhisk_gate",
                "command": "/bin/redwhisk",
                "args": ["gate-mcp"],
                "env": [{ "name": "REDWHISK_GATE_TOKEN", "value": "tok-3" }]
            }])
        );
    }
}
