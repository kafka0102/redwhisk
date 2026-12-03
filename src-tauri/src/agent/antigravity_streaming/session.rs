//! Antigravity 结构化会话句柄（`agy acp`，JSON-RPC 2.0 over stdio）。
//!
//! 生命周期：`initialize` → `session/new` 或 `session/load`（失败回退 `session/resume`）→
//! 启动配置同步 → 每轮 `session/prompt` / `session/cancel` / `session/request_permission` /
//! 会话内 `set_model`、`set_effort`、`set_mode`。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::antigravity_streaming::argv::{
    build_antigravity_acp_args, ANTIGRAVITY_FALLBACK_BINARY,
};
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::pending_question::cancel_question_before_image_prompt;
use crate::agent::antigravity_streaming::prompt::{build_prompt_blocks, declares_image_input};
use crate::agent::antigravity_streaming::session_control::{
    initialize_params, open_session, resume_failure_fact, send_mode_switch, sync_startup_config,
    trimmed_non_empty, AUTO_MODE, CONFIG_ID_MODEL, CONFIG_ID_THOUGHT_LEVEL, FULL_ACCESS_MODE,
    INITIALIZE_METHOD, SESSION_SET_CONFIG_OPTION_METHOD,
};
use crate::agent::antigravity_streaming::session_runtime::{
    attach_transport_handlers, cancel_active_turn_runtime, canonical_cwd,
    drain_ended_subagent_events, emit, now_ms, resolve_permission_request, spawn_prompt_waiter,
    steer_active_turn_runtime, timeline_event, SessionState, SESSION_PROMPT_METHOD,
};
use crate::agent::antigravity_streaming::subagent_watcher::{SubagentTracker, SubagentWatcher};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::provider_spawn::program_from_command_snapshot;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{
    AgentMode, AgentModel, AgentStreamEvent, AgentTimelineItem,
};

pub(crate) use crate::agent::antigravity_streaming::session_control::resume_session_id_from;

static TURN_SEQUENCE: AtomicU64 = AtomicU64::new(1);

/// Antigravity 结构化会话启动配置。
#[derive(Clone)]
pub struct AntigravitySessionConfig {
    pub project_id: i64,
    pub session_id: i64,
    /// 命令快照；spawn 只取可执行首段，参数由 `build_antigravity_acp_args` 重建。
    pub binary: String,
    pub cwd: String,
    /// profile.dangerous；为真时启动传 `--dangerously-skip-permissions` 且自动放行权限请求。
    pub dangerous: bool,
    /// 启动模式；`full-access` 传 `--dangerously-skip-permissions` 且自动放行。
    pub mode_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// 已保存的 provider 会话标识；有值时走续接而非 `session/new`。
    pub resume_session_id: Option<String>,
    /// 用户主目录覆盖（测试/注入点，定位 `.gemini/antigravity-cli`）。
    pub config_home: Option<PathBuf>,
    pub broadcaster: AgentEventBroadcaster,
    #[cfg(test)]
    pub event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
    #[cfg(test)]
    pub subagent_poll_interval_ms: Option<u64>,
}

/// 长驻 `agy acp` 结构化会话句柄。
pub struct AntigravitySessionHandle {
    transport: Mutex<Option<AntigravityStreamingTransport>>,
    state: Arc<Mutex<SessionState>>,
    watcher: Arc<SubagentWatcher>,
    config: AntigravitySessionConfig,
    images_supported: bool,
}

impl AntigravitySessionHandle {
    /// 启动子进程并完成 ACP 握手、新建/续接与启动期配置同步。
    pub fn start(config: AntigravitySessionConfig) -> Result<Self, AntigravityStreamingError> {
        let program = program_from_command_snapshot(&config.binary);
        let program = if program.is_empty() {
            ANTIGRAVITY_FALLBACK_BINARY
        } else {
            program
        };
        let args = build_antigravity_acp_args(config.dangerous, config.mode_id.as_deref());
        let cwd = canonical_cwd(&config.cwd);
        let transport = AntigravityStreamingTransport::spawn(program, &args, Some(&cwd))?;

        let initialize = match transport.request(INITIALIZE_METHOD, initialize_params()) {
            Ok(value) => value,
            Err(error) => {
                transport.shutdown();
                return Err(error);
            }
        };
        let images_supported = declares_image_input(&initialize);

        let mut opened = match open_session(&transport, &cwd, config.resume_session_id.as_deref()) {
            Ok(opened) => opened,
            Err(error) => {
                if resume_session_id_from(config.resume_session_id.as_deref()).is_some() {
                    emit(
                        &config,
                        AgentStreamEvent::TurnFailed {
                            turn_id: None,
                            error: resume_failure_fact(&error),
                            code: None,
                        },
                    );
                }
                transport.shutdown();
                return Err(error);
            }
        };

        let startup =
            match sync_startup_config(&transport, &opened.session_id, &config, &mut opened.catalog)
            {
                Ok(startup) => startup,
                Err(error) => {
                    transport.shutdown();
                    return Err(error);
                }
            };

        let session_id = opened.session_id;
        let mut mapper = AntigravityStreamMapper::new();
        mapper.set_parent_session_id(session_id.clone());
        let (subagents, initial_has_running) = SubagentTracker::seed_baseline(&config, &session_id);
        let state = Arc::new(Mutex::new(SessionState {
            session_id: Some(session_id.clone()),
            current_mode_id: startup.current_mode_id,
            full_access_override: startup.full_access_override,
            catalog: opened.catalog,
            mapper,
            pending_permissions: HashMap::new(),
            subagents,
        }));

        let watcher = Arc::new(SubagentWatcher::start(
            session_id.clone(),
            transport.clone(),
            Arc::clone(&state),
            config.clone(),
            initial_has_running,
        ));
        attach_transport_handlers(&transport, &state, &config, &watcher);

        emit(
            &config,
            AgentStreamEvent::ThreadStarted {
                thread_id: session_id,
            },
        );
        for event in startup.events {
            emit(&config, event);
        }

        Ok(Self {
            transport: Mutex::new(Some(transport)),
            state,
            watcher,
            config,
            images_supported,
        })
    }

    /// 发送纯文本消息（测试及便捷入口）。
    pub fn send_message(&self, text: String) -> Result<(), AntigravityStreamingError> {
        self.send_prompt(text, Vec::new())
    }

    fn send_prompt(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AntigravityStreamingError> {
        let transport = self.current_transport()?;
        let prompt = build_prompt_blocks(&text, &attachments, self.images_supported)?;
        let seq = TURN_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let local_turn_id = format!("antigravity-turn-{}-{seq}", now_ms());
        let (pending, started, prompt_gen) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AntigravityStreamingError::Protocol("session lock poisoned".into()))?;
            if state.mapper.is_turn_active() {
                return Err(AntigravityStreamingError::Protocol(
                    "prompt turn is already active".into(),
                ));
            }
            let session_id = state.session_id.clone().ok_or_else(|| {
                AntigravityStreamingError::Protocol("antigravity session missing sessionId".into())
            })?;
            cancel_question_before_image_prompt(&state.mapper, &transport, &session_id, &prompt)?;
            let pending = transport.start_request(
                SESSION_PROMPT_METHOD,
                json!({ "sessionId": session_id, "prompt": prompt }),
            )?;
            let started = state.mapper.begin_turn(local_turn_id.clone());
            let prompt_gen = state.mapper.active_prompt_gen();
            (pending, started, prompt_gen)
        };

        emit(
            &self.config,
            timeline_event(
                Some(local_turn_id.clone()),
                AgentTimelineItem::UserMessage {
                    text,
                    message_id: Some(format!("user-{local_turn_id}")),
                },
            ),
        );
        emit(&self.config, started);
        self.watcher.notify_turn_started();
        spawn_prompt_waiter(
            pending,
            Arc::clone(&self.state),
            self.config.clone(),
            transport,
            Arc::clone(&self.watcher),
            local_turn_id,
            prompt_gen,
        );
        Ok(())
    }

    pub fn thread_id(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.session_id.clone())
    }

    #[cfg(test)]
    pub(super) fn is_turn_active(&self) -> bool {
        self.state
            .lock()
            .map(|state| state.mapper.is_turn_active())
            .unwrap_or(false)
    }

    pub fn shutdown(&self) {
        self.watcher.stop();
        if let Ok(mut guard) = self.transport.lock() {
            if let Some(transport) = guard.take() {
                transport.shutdown();
            }
        }
        self.watcher.stop_and_join();
        let ended_events = if let Ok(mut state) = self.state.lock() {
            state.pending_permissions.clear();
            drain_ended_subagent_events(&mut state)
        } else {
            Vec::new()
        };
        for event in ended_events {
            emit(&self.config, event);
        }
        self.config
            .broadcaster
            .unregister_session(self.config.session_id);
    }

    fn current_transport(
        &self,
    ) -> Result<AntigravityStreamingTransport, AntigravityStreamingError> {
        let transport = self
            .transport
            .lock()
            .map_err(|_| AntigravityStreamingError::Protocol("transport lock poisoned".into()))?
            .clone()
            .ok_or_else(|| {
                AntigravityStreamingError::Closed("antigravity session is closed".into())
            })?;
        if transport.is_closed() {
            return Err(AntigravityStreamingError::Closed(
                "antigravity session is closed".into(),
            ));
        }
        Ok(transport)
    }

    fn active_session_id(&self) -> Result<String, AgentSessionError> {
        self.state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?
            .session_id
            .clone()
            .ok_or_else(|| {
                AgentSessionError::Protocol("antigravity session missing sessionId".into())
            })
    }
}

impl Drop for AntigravitySessionHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl AgentSessionHandle for AntigravitySessionHandle {
    fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.send_prompt(text, attachments)
            .map_err(AgentSessionError::from)
    }

    fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        let active = self
            .state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?
            .mapper
            .is_turn_active();
        if !active {
            return Err(AgentSessionError::NoSteerableTurn);
        }
        let transport = self
            .current_transport()
            .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;
        steer_active_turn_runtime(
            &self.state,
            &self.config,
            &transport,
            &self.watcher,
            text,
            attachments,
            self.images_supported,
        )
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        cancel_active_turn_runtime(&self.state, &self.config, &transport, &self.watcher)
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        resolve_permission_request(&self.state, &self.config, request_id, decision)
    }

    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        let model_id = trimmed_non_empty(Some(&model_id))
            .ok_or_else(|| AgentSessionError::Protocol("model id cannot be empty".into()))?;
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.active_session_id()?;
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
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
            state.catalog.apply_update(&response);
            state.catalog.set_current_model(model_id.clone());
        }
        emit(&self.config, AgentStreamEvent::ModelChanged { model_id });
        Ok(())
    }

    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError> {
        let normalized = trimmed_non_empty(effort.as_deref());
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.active_session_id()?;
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
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
            if let Some(ref value) = response {
                state.catalog.apply_update(value);
            }
            state.catalog.set_current_effort(normalized.clone());
        }
        emit(
            &self.config,
            AgentStreamEvent::EffortChanged { effort: normalized },
        );
        Ok(())
    }

    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        let normalized = mode_id.trim();
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let (session_id, acp_supports_auto) = {
            let state = self
                .state
                .lock()
                .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
            let session_id = state.session_id.clone().ok_or_else(|| {
                AgentSessionError::Protocol("antigravity session missing sessionId".into())
            })?;
            let acp_supports_auto = state.catalog.modes.is_empty()
                || state
                    .catalog
                    .modes
                    .iter()
                    .any(|mode| mode.mode_id == AUTO_MODE);
            (session_id, acp_supports_auto)
        };
        let response = send_mode_switch(&transport, &session_id, normalized, acp_supports_auto)?;
        let available_modes = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
            if let Some(ref value) = response {
                state.catalog.apply_update(value);
            }
            state.current_mode_id = Some(normalized.to_string());
            state.full_access_override = normalized == FULL_ACCESS_MODE;
            state.catalog.set_current_mode(normalized.to_string());
            state.catalog.effective_modes()
        };
        emit(
            &self.config,
            AgentStreamEvent::ModeChanged {
                current_mode_id: normalized.to_string(),
                available_modes,
            },
        );
        Ok(())
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        let _ = self.current_transport().map_err(AgentSessionError::from)?;
        let state = self
            .state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        Ok(state.catalog.models.clone())
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        self.state
            .lock()
            .map(|state| state.catalog.effective_modes())
            .unwrap_or_default()
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn shutdown(&self) {
        AntigravitySessionHandle::shutdown(self);
    }

    fn thread_id(&self) -> Option<String> {
        AntigravitySessionHandle::thread_id(self)
    }
}

#[cfg(test)]
#[path = "session_steer_edge_tests.rs"]
mod steer_edge_tests;
