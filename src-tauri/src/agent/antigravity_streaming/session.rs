//! Antigravity 结构化会话句柄（`agy acp`，JSON-RPC 2.0 over stdio）。
//!
//! 生命周期：`initialize` → `session/new` 或 `session/load`（失败回退 `session/resume`）→
//! 启动配置同步 → 每轮 `session/prompt` / `session/cancel` / `session/request_permission` /
//! 会话内 `set_model`、`set_effort`、`set_mode`。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::antigravity_streaming::argv::{
    build_antigravity_acp_args, ANTIGRAVITY_FALLBACK_BINARY,
};
use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::prompt::{build_prompt_blocks, declares_image_input};
use crate::agent::antigravity_streaming::session_control::{
    attach_early_commands_collector, backfill_early_commands, initialize_params, open_session,
    resume_failure_fact, sync_startup_config, update_session_effort, update_session_mode,
    update_session_model, INITIALIZE_METHOD,
};
use crate::agent::antigravity_streaming::session_runtime::{
    attach_transport_handlers, begin_prompt_turn_runtime, cancel_active_turn_runtime,
    canonical_cwd, drain_ended_subagent_events, emit, now_ms, resolve_permission_request,
    steer_active_turn_runtime, SessionState,
};
use crate::agent::antigravity_streaming::subagent_watcher::{SubagentTracker, SubagentWatcher};
use crate::agent::antigravity_streaming::transient_retry::{spawn_prompt_waiter, RetryCoordinator};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::provider_spawn::{program_from_command_snapshot, ProviderSpawnOverrides};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle,
};
use crate::agent::skill_prompt::append_skill_instructions;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{
    AgentMode, AgentModel, AgentStreamEvent, AgentTimelineItem,
};
use crate::types::agent_slash_command::AgentSlashCommand;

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
    pub spawn_overrides: ProviderSpawnOverrides,
    #[cfg(test)]
    pub event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
    #[cfg(test)]
    pub subagent_poll_interval_ms: Option<u64>,
    #[cfg(test)]
    pub transient_retry_delays_ms: Option<Vec<u64>>,
    #[cfg(test)]
    pub detached_quiet_window_ms: Option<u64>,
    #[cfg(test)]
    pub stalled_bg_idle_quiet_window_ms: Option<u64>,
}

/// 长驻 `agy acp` 结构化会话句柄。
pub struct AntigravitySessionHandle {
    transport: Mutex<Option<AntigravityStreamingTransport>>,
    pub(super) state: Arc<Mutex<SessionState>>,
    emitter: AcpSessionEmitter<SessionState>,
    watcher: Arc<SubagentWatcher>,
    pub(super) retry: Arc<RetryCoordinator>,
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
        let mut args = build_antigravity_acp_args(config.dangerous, config.mode_id.as_deref());
        args.extend(config.spawn_overrides.extra_args.iter().cloned());
        let cwd = canonical_cwd(&config.cwd);
        let transport = AntigravityStreamingTransport::spawn_with_env(
            program,
            &args,
            Some(&cwd),
            &config.spawn_overrides.extra_env,
        )?;
        config
            .broadcaster
            .register_session_agent_type(config.session_id, AgentType::Antigravity);
        let early_commands = attach_early_commands_collector(&transport);

        let initialize = match transport.request(INITIALIZE_METHOD, initialize_params()) {
            Ok(value) => value,
            Err(error) => {
                transport.shutdown();
                return Err(error);
            }
        };
        let images_supported = declares_image_input(&initialize);

        let mut opened = match open_session(
            &transport,
            &cwd,
            config.resume_session_id.as_deref(),
            &config.spawn_overrides.mcp_servers,
        ) {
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
            subagents,
            ..SessionState::default()
        }));
        let emitter = AcpSessionEmitter::new(
            Arc::clone(&state),
            config.broadcaster.clone(),
            config.project_id,
            config.session_id,
            #[cfg(test)]
            Some(Arc::clone(&config.event_log)),
        );

        let retry = Arc::new(RetryCoordinator::default());
        let watcher = Arc::new(SubagentWatcher::start(
            session_id.clone(),
            transport.client(),
            Arc::clone(&state),
            emitter.clone(),
            config.clone(),
            initial_has_running,
        ));
        if let Ok(mut guard) = state.lock() {
            guard.watcher = Some(Arc::downgrade(&watcher));
            guard.retry = Some(Arc::downgrade(&retry));
        }
        attach_transport_handlers(&transport, &state, &emitter, &config, &watcher, &retry);
        let early_slash_commands = backfill_early_commands(&early_commands, &state, &session_id);

        emitter.emit_event(AgentStreamEvent::ThreadStarted {
            thread_id: session_id,
        });
        emitter.emit_events(startup.events);
        if let Some(event) = early_slash_commands {
            emitter.emit_event(event);
        }

        Ok(Self {
            transport: Mutex::new(Some(transport)),
            state,
            emitter,
            watcher,
            retry,
            config,
            images_supported,
        })
    }

    /// 发送纯文本消息（测试及便捷入口）。
    pub fn send_message(&self, text: String) -> Result<(), AntigravityStreamingError> {
        self.send_prompt_with_wire(text.clone(), text, Vec::new())
    }

    fn send_prompt_with_wire(
        &self,
        display_text: String,
        wire_text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AntigravityStreamingError> {
        let transport = self.current_transport()?;
        let prompt = build_prompt_blocks(&wire_text, &attachments, self.images_supported)?;
        let seq = TURN_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let local_turn_id = format!("antigravity-turn-{}-{seq}", now_ms());
        let (pending, prompt_gen) = begin_prompt_turn_runtime(
            &self.emitter,
            &transport,
            prompt,
            display_text,
            attachments,
            &local_turn_id,
        )?;

        self.watcher.notify_turn_started();
        spawn_prompt_waiter(
            pending,
            self.emitter.clone(),
            self.config.clone(),
            transport,
            Arc::clone(&self.watcher),
            Arc::clone(&self.retry),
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

    #[cfg(test)]
    pub(super) fn is_retry_backoff_active(&self) -> bool {
        self.retry.is_sleeping()
    }

    #[cfg(test)]
    pub(super) fn is_detached_active(&self) -> bool {
        self.state
            .lock()
            .map(|state| state.detached.is_active())
            .unwrap_or(false)
    }

    pub fn shutdown(&self) {
        self.retry.notify_shutdown();
        self.watcher.stop();
        if let Ok(mut guard) = self.transport.lock() {
            if let Some(transport) = guard.take() {
                transport.shutdown();
            }
        }
        self.watcher.stop_and_join();
        self.emitter.stop_and_flush_with(|state, now| {
            state.pending_permissions.clear();
            state.detached.clear();
            state.idle_reconcile.clear();
            let mut events = state.mapper.flush_pending_at(now);
            events.extend(drain_ended_subagent_events(state));
            events
        });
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
        self.send_prompt_with_wire(text.clone(), text, attachments)
            .map_err(AgentSessionError::from)
    }

    fn send_message_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        let wire_text = append_skill_instructions(&text, &context.resolved_skills);
        self.send_prompt_with_wire(text, wire_text, attachments)
            .map_err(AgentSessionError::from)
    }

    fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.steer_turn_with_context(text, attachments, AgentMessageDispatchContext::default())
    }

    fn steer_turn_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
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
        let wire_text = append_skill_instructions(&text, &context.resolved_skills);
        steer_active_turn_runtime(
            &self.state,
            &self.emitter,
            &self.config,
            &transport,
            &self.watcher,
            &self.retry,
            text,
            wire_text,
            attachments,
            self.images_supported,
        )
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        cancel_active_turn_runtime(&self.emitter, &transport, &self.watcher, &self.retry)
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        resolve_permission_request(&self.state, &self.emitter, request_id, decision)
    }

    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.active_session_id()?;
        let model_id = update_session_model(&transport, &self.state, &session_id, &model_id)?;
        self.emitter
            .emit_event(AgentStreamEvent::ModelChanged { model_id });
        Ok(())
    }

    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.active_session_id()?;
        let normalized =
            update_session_effort(&transport, &self.state, &session_id, effort.as_deref())?;
        self.emitter
            .emit_event(AgentStreamEvent::EffortChanged { effort: normalized });
        Ok(())
    }

    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.active_session_id()?;
        let (current_mode_id, available_modes) =
            update_session_mode(&transport, &self.state, &session_id, mode_id)?;
        self.emitter.emit_event(AgentStreamEvent::ModeChanged {
            current_mode_id,
            available_modes,
        });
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

    fn cached_models(&self) -> Option<Vec<AgentModel>> {
        self.state
            .lock()
            .ok()
            .map(|state| state.catalog.models.clone())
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

    fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        self.state
            .lock()
            .map(|state| state.mapper.available_slash_commands())
            .unwrap_or_default()
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        super::session_emitter::is_idle_for_hibernation(&self.state, &self.retry)
    }
    fn hibernation_snapshot(&self) -> crate::agent::session_handle::HibernatedRuntimeSnapshot {
        super::session_emitter::hibernation_snapshot(&self.state)
    }
}

#[cfg(test)]
#[path = "session_steer_edge_tests.rs"]
mod steer_edge_tests;
