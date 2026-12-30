//! DeepSeek 结构化会话：`initialize` → `session/new` 或 `session/resume` → 每轮 `session/prompt`。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::json;

use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::deepseek_streaming::argv::{build_deepseek_acp_args, DEEPSEEK_FALLBACK_BINARY};
use crate::agent::deepseek_streaming::event_mapper::DeepSeekStreamMapper;
use crate::agent::deepseek_streaming::handshake::{
    attach_early_commands_collector, backfill_early_commands, initialize_params, open_session,
    resume_failure_fact,
};
use crate::agent::deepseek_streaming::prompt::{build_prompt_blocks, declares_image_input};
#[cfg(test)]
pub(super) use crate::agent::deepseek_streaming::session_permission::handle_notification;
pub(super) use crate::agent::deepseek_streaming::session_permission::{
    canonical_cwd, emit, handle_notification_with_emitter, handle_server_request, now_ms,
    resolve_permission, timeline_event, SessionState,
};
use crate::agent::deepseek_streaming::transport::{
    DeepSeekStreamingError, DeepSeekStreamingTransport,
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

const INITIALIZE_METHOD: &str = "initialize";
pub(super) const SESSION_NEW_METHOD: &str = "session/new";
pub(super) const SESSION_RESUME_METHOD: &str = "session/resume";
const SESSION_PROMPT_METHOD: &str = "session/prompt";
const SESSION_CANCEL_METHOD: &str = "session/cancel";

/// DeepSeek 结构化会话配置。
#[derive(Clone)]
pub struct DeepSeekSessionConfig {
    pub project_id: i64,
    pub session_id: i64,
    /// 命令快照。spawn 只取可执行首段，参数固定为 `--profile acp`。
    pub binary: String,
    pub cwd: String,
    /// profile.dangerous。为真时自动允许，不发权限卡。
    pub dangerous: bool,
    /// 启动时冻结的 mode。`full-access` 时自动允许。
    pub mode_id: Option<String>,
    /// 已保存的 provider 会话标识。有值时续接，而不是再 `session/new`。
    pub resume_session_id: Option<String>,
    pub broadcaster: AgentEventBroadcaster,
    pub spawn_overrides: ProviderSpawnOverrides,
    #[cfg(test)]
    pub event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
}

/// 长驻 `dsh --profile acp` 会话。
pub struct DeepSeekSessionHandle {
    pub(super) transport: Mutex<Option<DeepSeekStreamingTransport>>,
    pub(super) state: Arc<Mutex<SessionState>>,
    emitter: AcpSessionEmitter<SessionState>,
    config: DeepSeekSessionConfig,
    images_supported: bool,
}

impl DeepSeekSessionHandle {
    /// 启动子进程并完成 `initialize`，然后 `session/new` 或 `session/resume`。
    pub fn start(config: DeepSeekSessionConfig) -> Result<Self, DeepSeekStreamingError> {
        let program = program_from_command_snapshot(&config.binary);
        let program = if program.is_empty() {
            DEEPSEEK_FALLBACK_BINARY
        } else {
            program
        };
        let cwd = canonical_cwd(&config.cwd);
        let mut args = build_deepseek_acp_args();
        args.extend(config.spawn_overrides.extra_args.iter().cloned());
        let transport = DeepSeekStreamingTransport::spawn_with_env(
            program,
            &args,
            Some(&cwd),
            &config.spawn_overrides.extra_env,
        )?;
        config
            .broadcaster
            .register_session_agent_type(config.session_id, AgentType::DeepSeek);
        let early_commands = attach_early_commands_collector(&transport);
        let initialize = transport.request(INITIALIZE_METHOD, initialize_params())?;
        let images_supported = declares_image_input(&initialize);
        let session_id = match open_session(
            &transport,
            &cwd,
            config.resume_session_id.as_deref(),
            &config.spawn_overrides.mcp_servers,
        ) {
            Ok(session_id) => session_id,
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
                    transport.shutdown();
                }
                return Err(error);
            }
        };
        let state = Arc::new(Mutex::new(SessionState {
            session_id: Some(session_id.clone()),
            mapper: DeepSeekStreamMapper::new(),
            pending_permissions: HashMap::new(),
        }));
        let emitter = AcpSessionEmitter::new(
            Arc::clone(&state),
            config.broadcaster.clone(),
            config.project_id,
            config.session_id,
            #[cfg(test)]
            Some(Arc::clone(&config.event_log)),
        );
        let handler_emitter = emitter.clone();
        transport.set_notification_handler(Arc::new(move |method, params| {
            handle_notification_with_emitter(&handler_emitter, method, params);
        }));
        let request_state = Arc::clone(&state);
        let request_emitter = emitter.clone();
        let request_config = config.clone();
        transport.set_server_request_handler(Arc::new(move |rpc_id, method, params| {
            handle_server_request(
                &request_state,
                &request_emitter,
                &request_config,
                rpc_id,
                method,
                params,
            )
        }));
        let early_slash_commands = backfill_early_commands(&early_commands, &state, &session_id);
        emitter.emit_event(AgentStreamEvent::ThreadStarted {
            thread_id: session_id,
        });
        if let Some(event) = early_slash_commands {
            emitter.emit_event(event);
        }
        Ok(Self {
            transport: Mutex::new(Some(transport)),
            state,
            emitter,
            config,
            images_supported,
        })
    }

    /// 发送一条文字 prompt。
    pub fn send_message(&self, text: String) -> Result<(), DeepSeekStreamingError> {
        self.send_prompt_with_wire(text.clone(), text, Vec::new())
    }

    fn send_prompt_with_wire(
        &self,
        display_text: String,
        wire_text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), DeepSeekStreamingError> {
        let transport = self.current_transport()?;
        let prompt = build_prompt_blocks(&wire_text, &attachments, self.images_supported)?;
        let local_turn_id = format!("deepseek-turn-{}", now_ms());
        let emit_guard = self.emitter.lock_emit();
        let (session_id, turn_events, next_due) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| DeepSeekStreamingError::Protocol("session lock poisoned".into()))?;
            if state.mapper.is_turn_active() {
                return Err(DeepSeekStreamingError::Protocol(
                    "已有未结束的 prompt".into(),
                ));
            }
            let session_id = state.session_id.clone().ok_or_else(|| {
                DeepSeekStreamingError::Protocol("deepseek session is missing sessionId".into())
            })?;
            let mut turn_events = state
                .mapper
                .begin_turn_at(local_turn_id.clone(), Instant::now());
            let user_event = timeline_event(
                Some(local_turn_id.clone()),
                AgentTimelineItem::UserMessage {
                    text: display_text,
                    message_id: Some(format!("user-{local_turn_id}")),
                    attachments,
                },
            );
            let insert_at = turn_events.len().saturating_sub(1);
            turn_events.insert(insert_at, user_event);
            (session_id, turn_events, state.mapper.next_flush_deadline())
        };
        self.emitter
            .sync_and_emit_with_guard(&emit_guard, next_due, turn_events);
        drop(emit_guard);

        let emitter = self.emitter.clone();
        let params = json!({
            "sessionId": session_id,
            "prompt": prompt,
        });
        std::thread::spawn(move || {
            let result = transport.request(SESSION_PROMPT_METHOD, params);
            emitter.run_and_emit(|guard| {
                let now = Instant::now();
                let events = match result {
                    Ok(value) => guard
                        .mapper
                        .on_prompt_result_at(&local_turn_id, &value, now),
                    Err(error) => {
                        guard
                            .mapper
                            .on_prompt_error_at(&local_turn_id, error.to_string(), now)
                    }
                };
                (events, guard.mapper.next_flush_deadline())
            });
        });
        Ok(())
    }

    pub fn thread_id(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.session_id.clone())
    }

    pub fn shutdown(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.pending_permissions.clear();
        }
        let transport = self
            .transport
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(transport) = transport {
            transport.shutdown();
        }
        self.emitter.stop_and_flush();
        self.config
            .broadcaster
            .unregister_session(self.config.session_id);
    }

    fn current_transport(&self) -> Result<DeepSeekStreamingTransport, DeepSeekStreamingError> {
        let transport = self
            .transport
            .lock()
            .map_err(|_| DeepSeekStreamingError::Protocol("transport 锁中毒".into()))?
            .clone()
            .ok_or_else(|| DeepSeekStreamingError::Closed("deepseek 会话已关闭".into()))?;
        if transport.is_closed() {
            return Err(DeepSeekStreamingError::Closed("deepseek 会话已关闭".into()));
        }
        Ok(transport)
    }
}

impl AgentSessionHandle for DeepSeekSessionHandle {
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

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = {
            let state = self
                .state
                .lock()
                .map_err(|_| AgentSessionError::Protocol("session 锁中毒".into()))?;
            if !state.mapper.is_turn_active() {
                return Err(AgentSessionError::NoInterruptibleTurn);
            }
            state
                .session_id
                .clone()
                .ok_or_else(|| AgentSessionError::Protocol("deepseek 会话缺少 sessionId".into()))?
        };
        transport
            .notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))
            .map_err(AgentSessionError::from)
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        resolve_permission(&self.state, &self.emitter, request_id, decision)
    }

    fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::UnsupportedMode(
            "deepseek 不支持切换模型".into(),
        ))
    }

    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::UnsupportedMode(
            "deepseek 不支持推理强度".into(),
        ))
    }

    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::UnsupportedMode(
            "deepseek 不支持 mode".into(),
        ))
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn shutdown(&self) {
        DeepSeekSessionHandle::shutdown(self);
    }

    fn thread_id(&self) -> Option<String> {
        DeepSeekSessionHandle::thread_id(self)
    }

    fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        self.state
            .lock()
            .map(|state| state.mapper.available_slash_commands())
            .unwrap_or_default()
    }

    fn is_alive(&self) -> bool {
        self.transport
            .lock()
            .is_ok_and(|guard| guard.as_ref().is_some_and(|t| !t.is_closed()))
    }
    fn has_resident_process(&self) -> bool {
        true
    }

    fn is_idle_for_hibernation(&self) -> bool {
        self.state.lock().is_ok_and(|state| {
            !state.mapper.is_turn_active() && state.pending_permissions.is_empty()
        })
    }

    fn hibernation_snapshot(&self) -> crate::agent::session_handle::HibernatedRuntimeSnapshot {
        crate::agent::session_handle::HibernatedRuntimeSnapshot {
            mode_id: self.config.mode_id.clone(),
            model: None,
            effort: None,
            last_known_cwd: None,
        }
    }

    fn pending_permission_count(&self) -> usize {
        self.state
            .lock()
            .map(|state| state.pending_permissions.len())
            .unwrap_or(0)
    }
}

impl From<DeepSeekStreamingError> for AgentSessionError {
    fn from(error: DeepSeekStreamingError) -> Self {
        match error {
            DeepSeekStreamingError::BinaryNotFound(_)
            | DeepSeekStreamingError::SpawnFailed(_)
            | DeepSeekStreamingError::Closed(_) => AgentSessionError::NotRunning(error.to_string()),
            DeepSeekStreamingError::RequestTimeout { .. }
            | DeepSeekStreamingError::ServerError { .. }
            | DeepSeekStreamingError::Protocol(_)
            | DeepSeekStreamingError::Serialize(_)
            | DeepSeekStreamingError::Io(_) => AgentSessionError::Protocol(error.to_string()),
        }
    }
}

/// 空白标识不算续接。factory 的回填判断与这里共用，避免两处规则分叉。
pub(crate) fn resume_session_id_from(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}
