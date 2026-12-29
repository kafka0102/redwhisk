//! Antigravity ACP 会话握手、启动配置同步与动态配置切换辅助模块。

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::agent::acp_commands::{resolve_early_commands_event, EarlyAcpCommandsCollector};
use crate::agent::antigravity_streaming::catalog::{
    is_supported_antigravity_mode, parse_session_catalog, AntigravityCatalog,
};
use crate::agent::antigravity_streaming::effort_guard::{
    apply_unsupported_effort_fallback, is_unsupported_thinking_level_error,
    should_skip_startup_effort,
};
use crate::agent::antigravity_streaming::event_mapper::METHOD_SESSION_UPDATE;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_runtime::SessionState;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::provider_spawn::{acp_mcp_servers_json, StdioMcpServerSpec};
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session_stream::{AgentMode, AgentStreamEvent};

pub(super) const INITIALIZE_METHOD: &str = "initialize";
pub(super) const SESSION_NEW_METHOD: &str = "session/new";
pub(super) const SESSION_LOAD_METHOD: &str = "session/load";
pub(super) const SESSION_RESUME_METHOD: &str = "session/resume";
pub(super) const SESSION_SET_CONFIG_OPTION_METHOD: &str = "session/set_config_option";
pub(super) const SESSION_SET_MODE_METHOD: &str = "session/set_mode";

pub(super) const CONFIG_ID_MODEL: &str = "model";
pub(super) const CONFIG_ID_THOUGHT_LEVEL: &str = "thought_level";
pub(super) const FULL_ACCESS_MODE: &str = "full-access";
pub(super) const AUTO_MODE: &str = "auto";

pub(super) struct OpenedSession {
    pub(super) session_id: String,
    pub(super) catalog: AntigravityCatalog,
}

pub(super) struct StartupSyncResult {
    pub(super) current_mode_id: Option<String>,
    pub(super) full_access_override: bool,
    pub(super) events: Vec<AgentStreamEvent>,
}

/// 空白标识不算续接。factory 的回填判断与会话启动共用同一规则。
pub(crate) fn resume_session_id_from(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}

pub(super) fn initialize_params() -> Value {
    json!({
        "protocolVersion": 1,
        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false } },
        "clientInfo": { "name": "redwhisk", "version": env!("CARGO_PKG_VERSION") },
    })
}

/// 新建或续接 Antigravity ACP 会话。
///
/// 续接优先 `session/load`，失败回退 `session/resume`；两者均失败时不回退 `session/new`。
pub(super) fn open_session(
    transport: &AntigravityStreamingTransport,
    cwd: &str,
    resume_session_id: Option<&str>,
    mcp_servers: &[StdioMcpServerSpec],
) -> Result<OpenedSession, AntigravityStreamingError> {
    let serialized_mcp = acp_mcp_servers_json(mcp_servers);
    if let Some(resume_id) = resume_session_id_from(resume_session_id) {
        let params = json!({
            "sessionId": resume_id,
            "cwd": cwd,
            "mcpServers": serialized_mcp,
        });
        let result = match transport.request(SESSION_LOAD_METHOD, params.clone()) {
            Ok(value) => value,
            Err(_) => transport.request(SESSION_RESUME_METHOD, params)?,
        };
        let session_id = result
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| resume_id.to_string());
        let catalog = parse_session_catalog(&result);
        return Ok(OpenedSession {
            session_id,
            catalog,
        });
    }

    let result = transport.request(
        SESSION_NEW_METHOD,
        json!({ "cwd": cwd, "mcpServers": serialized_mcp }),
    )?;
    let session_id = result
        .get("sessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            AntigravityStreamingError::Protocol("session/new response missing sessionId".into())
        })?;
    let catalog = parse_session_catalog(&result);
    Ok(OpenedSession {
        session_id,
        catalog,
    })
}

pub(super) fn is_unknown_model_error(error: &AntigravityStreamingError) -> bool {
    matches!(error, AntigravityStreamingError::ServerError { message } if message.contains("Unknown model ID"))
}

/// 对瞬时 `Unknown model ID` 按 `delays_ms` 退避重试；其它错误与重试耗尽后的错误原样返回。
pub(super) fn retry_unknown_model<T>(
    delays_ms: &[u64],
    sleep: impl Fn(std::time::Duration),
    mut attempt: impl FnMut() -> Result<T, AntigravityStreamingError>,
) -> Result<T, AntigravityStreamingError> {
    let mut delays = delays_ms.iter();
    loop {
        match attempt() {
            Err(error) if is_unknown_model_error(&error) => match delays.next() {
                Some(delay) => sleep(std::time::Duration::from_millis(*delay)),
                None => return Err(error),
            },
            other => return other,
        }
    }
}

/// 握手后同步启动期请求的 `model` / `effort` / `mode_id`（非 `full-access`），并产出待广播配置事件。
pub(super) fn sync_startup_config(
    transport: &AntigravityStreamingTransport,
    session_id: &str,
    config: &AntigravitySessionConfig,
    catalog: &mut AntigravityCatalog,
    unknown_model_retry_delays_ms: &[u64],
) -> Result<StartupSyncResult, AntigravityStreamingError> {
    let mut events = Vec::new();

    if let Some(model_id) = trimmed_non_empty(config.model.as_deref()) {
        let response =
            retry_unknown_model(unknown_model_retry_delays_ms, std::thread::sleep, || {
                transport.request(
                    SESSION_SET_CONFIG_OPTION_METHOD,
                    json!({
                        "sessionId": session_id,
                        "configId": CONFIG_ID_MODEL,
                        "value": model_id,
                    }),
                )
            })?;
        catalog.apply_update(&response);
        catalog.set_current_model(model_id.clone());
        events.push(AgentStreamEvent::ModelChanged { model_id });
    } else if let Some(model_id) = catalog.current_model_id.clone() {
        events.push(AgentStreamEvent::ModelChanged { model_id });
    }

    if let Some(effort) = trimmed_non_empty(config.effort.as_deref()) {
        if should_skip_startup_effort(catalog, &effort) {
            events.push(AgentStreamEvent::EffortChanged {
                effort: catalog.current_effort.clone(),
            });
        } else {
            match transport.request(
                SESSION_SET_CONFIG_OPTION_METHOD,
                json!({
                    "sessionId": session_id,
                    "configId": CONFIG_ID_THOUGHT_LEVEL,
                    "value": effort,
                }),
            ) {
                Ok(response) => {
                    catalog.apply_update(&response);
                    catalog.set_current_effort(Some(effort.clone()));
                    events.push(AgentStreamEvent::EffortChanged {
                        effort: Some(effort),
                    });
                }
                Err(err) if is_unsupported_thinking_level_error(&err) => {
                    apply_unsupported_effort_fallback(catalog);
                    events.push(AgentStreamEvent::EffortChanged {
                        effort: catalog.current_effort.clone(),
                    });
                }
                Err(err) => return Err(err),
            }
        }
    } else if catalog.current_effort.is_some() {
        events.push(AgentStreamEvent::EffortChanged {
            effort: catalog.current_effort.clone(),
        });
    }

    let (current_mode_id, full_access_override) =
        sync_startup_mode(transport, session_id, config, catalog, &mut events)?;

    Ok(StartupSyncResult {
        current_mode_id,
        full_access_override,
        events,
    })
}

fn sync_startup_mode(
    transport: &AntigravityStreamingTransport,
    session_id: &str,
    config: &AntigravitySessionConfig,
    catalog: &mut AntigravityCatalog,
    events: &mut Vec<AgentStreamEvent>,
) -> Result<(Option<String>, bool), AntigravityStreamingError> {
    if let Some(mode_id) = trimmed_non_empty(config.mode_id.as_deref()) {
        if mode_id == FULL_ACCESS_MODE {
            catalog.set_current_mode(FULL_ACCESS_MODE.to_string());
            events.push(AgentStreamEvent::ModeChanged {
                current_mode_id: FULL_ACCESS_MODE.to_string(),
                available_modes: catalog.effective_modes(),
            });
            return Ok((Some(FULL_ACCESS_MODE.to_string()), true));
        }
        if is_supported_antigravity_mode(&mode_id) {
            let response = transport.request(
                SESSION_SET_MODE_METHOD,
                json!({
                    "sessionId": session_id,
                    "modeId": mode_id,
                }),
            )?;
            catalog.apply_update(&response);
            catalog.set_current_mode(mode_id.clone());
            events.push(AgentStreamEvent::ModeChanged {
                current_mode_id: mode_id.clone(),
                available_modes: catalog.effective_modes(),
            });
            return Ok((Some(mode_id), false));
        }
    }

    if let Some(mode_id) = catalog.current_mode_id.clone() {
        events.push(AgentStreamEvent::ModeChanged {
            current_mode_id: mode_id.clone(),
            available_modes: catalog.effective_modes(),
        });
        return Ok((Some(mode_id), false));
    }

    Ok((None, false))
}

/// 校验并执行会话内模式切换请求。
pub(super) fn send_mode_switch(
    transport: &AntigravityStreamingTransport,
    session_id: &str,
    normalized_mode: &str,
    acp_supports_auto: bool,
) -> Result<Option<Value>, AgentSessionError> {
    if !is_supported_antigravity_mode(normalized_mode) {
        return Err(AgentSessionError::UnsupportedMode(
            normalized_mode.to_string(),
        ));
    }
    if normalized_mode == FULL_ACCESS_MODE {
        if acp_supports_auto {
            match transport.request(
                SESSION_SET_MODE_METHOD,
                json!({ "sessionId": session_id, "modeId": AUTO_MODE }),
            ) {
                Ok(response) => return Ok(Some(response)),
                Err(AntigravityStreamingError::Closed(reason)) => {
                    return Err(AgentSessionError::NotRunning(reason));
                }
                Err(_) => return Ok(None),
            }
        }
        return Ok(None);
    }

    let response = transport
        .request(
            SESSION_SET_MODE_METHOD,
            json!({ "sessionId": session_id, "modeId": normalized_mode }),
        )
        .map_err(AgentSessionError::from)?;
    Ok(Some(response))
}

/// 处理 `config_option_update` / `current_mode_update` 通知，增量刷新目录并返回配置变更事件。
///
/// 当 `parent_session_id` 非空且通知携带非空且不同的 `sessionId` 时视为子会话事件，直接忽略。
pub(super) fn apply_catalog_notification(
    parent_session_id: Option<&str>,
    catalog: &mut AntigravityCatalog,
    current_mode_id: &mut Option<String>,
    full_access_override: bool,
    method: &str,
    params: &Value,
) -> Vec<AgentStreamEvent> {
    if method != METHOD_SESSION_UPDATE {
        return Vec::new();
    }
    if is_non_parent_session(parent_session_id, params) {
        return Vec::new();
    }
    let update = params.get("update").unwrap_or(&Value::Null);
    let kind = update.get("sessionUpdate").and_then(Value::as_str);
    if !matches!(kind, Some("config_option_update" | "current_mode_update")) {
        return Vec::new();
    }

    let prev_model = catalog.current_model_id.clone();
    let prev_effort = catalog.current_effort.clone();
    let prev_mode = current_mode_id.clone();

    catalog.apply_update(update);

    let mut events = Vec::new();
    if catalog.current_model_id != prev_model {
        if let Some(model_id) = catalog.current_model_id.clone() {
            events.push(AgentStreamEvent::ModelChanged { model_id });
        }
    }
    if catalog.current_effort != prev_effort {
        events.push(AgentStreamEvent::EffortChanged {
            effort: catalog.current_effort.clone(),
        });
    }
    if !full_access_override && catalog.current_mode_id != prev_mode {
        if let Some(mode_id) = catalog.current_mode_id.clone() {
            *current_mode_id = Some(mode_id.clone());
            events.push(AgentStreamEvent::ModeChanged {
                current_mode_id: mode_id,
                available_modes: catalog.effective_modes(),
            });
        }
    }
    events
}

pub(super) fn resume_failure_fact(error: &AntigravityStreamingError) -> String {
    match error {
        AntigravityStreamingError::ServerError { message } if !message.trim().is_empty() => {
            message.clone()
        }
        _ => "session resume rejected".to_string(),
    }
}

pub(super) fn trimmed_non_empty(value: Option<&str>) -> Option<String> {
    let text = value?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn is_non_parent_session(parent_session_id: Option<&str>, params: &Value) -> bool {
    let Some(parent) = trimmed_non_empty(parent_session_id) else {
        return false;
    };
    let Some(incoming) = trimmed_non_empty(params.get("sessionId").and_then(Value::as_str)) else {
        return false;
    };
    incoming != parent
}

pub(super) fn attach_early_commands_collector(
    transport: &AntigravityStreamingTransport,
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

pub(super) fn update_session_model(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    session_id: &str,
    model_id: &str,
) -> Result<(String, Option<Option<String>>), AgentSessionError> {
    let model_id = trimmed_non_empty(Some(model_id))
        .ok_or_else(|| AgentSessionError::Protocol("model id cannot be empty".into()))?;
    let response = transport
        .request(
            SESSION_SET_CONFIG_OPTION_METHOD,
            json!({
                "sessionId": session_id,
                "configId": CONFIG_ID_MODEL,
                "value": model_id,
            }),
        )
        .map_err(AgentSessionError::from)?;
    let mut guard = state
        .lock()
        .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
    let prev_effort = guard.catalog.current_effort.clone();
    guard.catalog.apply_update(&response);
    guard.catalog.set_current_model(model_id.clone());
    let next_effort = guard.catalog.current_effort.clone();
    let effort_update = (next_effort != prev_effort).then_some(next_effort);
    Ok((model_id, effort_update))
}

pub(super) fn update_session_effort(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    session_id: &str,
    effort: Option<&str>,
) -> Result<Option<String>, AgentSessionError> {
    let normalized = trimmed_non_empty(effort);
    let response = if let Some(value) = normalized.as_deref() {
        Some(
            transport
                .request(
                    SESSION_SET_CONFIG_OPTION_METHOD,
                    json!({
                        "sessionId": session_id,
                        "configId": CONFIG_ID_THOUGHT_LEVEL,
                        "value": value,
                    }),
                )
                .map_err(AgentSessionError::from)?,
        )
    } else {
        None
    };
    let mut guard = state
        .lock()
        .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
    if let Some(ref value) = response {
        guard.catalog.apply_update(value);
    }
    guard.catalog.set_current_effort(normalized.clone());
    Ok(normalized)
}

pub(super) fn update_session_mode(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    session_id: &str,
    mode_id: &str,
) -> Result<(String, Vec<AgentMode>), AgentSessionError> {
    let normalized = mode_id.trim();
    let acp_supports_auto = {
        let guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        guard.catalog.modes.is_empty()
            || guard
                .catalog
                .modes
                .iter()
                .any(|mode| mode.mode_id == AUTO_MODE)
    };
    let response = send_mode_switch(transport, session_id, normalized, acp_supports_auto)?;
    let mut guard = state
        .lock()
        .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
    if let Some(ref value) = response {
        guard.catalog.apply_update(value);
    }
    guard.current_mode_id = Some(normalized.to_string());
    guard.full_access_override = normalized == FULL_ACCESS_MODE;
    guard.catalog.set_current_mode(normalized.to_string());
    Ok((normalized.to_string(), guard.catalog.effective_modes()))
}
