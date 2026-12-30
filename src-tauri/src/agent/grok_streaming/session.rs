//! Grok 结构化会话句柄。
//!
//! 每个会话持有一个长驻 `grok agent stdio`（ACP）子进程：
//! 握手 `initialize` → `session/new`（新建）/ `session/load`（续接）→
//! 每轮 `session/prompt`，中断 `session/cancel`。

use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};

use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::grok_streaming::argv::build_grok_agent_args;
use crate::agent::grok_streaming::event_mapper::GrokStreamMapper;
use crate::agent::grok_streaming::models::{
    attach_early_commands_collector, backfill_early_commands, emit_model_changed,
    mark_active_model, open_grok_session, send_set_model_request,
};
use crate::agent::grok_streaming::permission::{self, PermissionLedger};
#[cfg(test)]
pub(super) use crate::agent::grok_streaming::session_runtime::handle_notification;
pub(super) use crate::agent::grok_streaming::session_runtime::{
    canonical_cwd, handle_notification_with_emitter, watch_process_exit, SessionState,
};
use crate::agent::grok_streaming::steer::{send_prompt_with_wire, steer_active_turn_with_wire};
use crate::agent::grok_streaming::transport::{GrokStreamingError, GrokStreamingTransport};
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

pub const INITIALIZE_METHOD: &str = "initialize";
pub const SESSION_NEW_METHOD: &str = "session/new";
pub const SESSION_LOAD_METHOD: &str = "session/load";
pub const SESSION_PROMPT_METHOD: &str = "session/prompt";
pub const SESSION_CANCEL_METHOD: &str = "session/cancel";

const NO_INTERRUPTIBLE_TURN: &str = "没有可中断的 Turn";

/// Grok 结构化会话配置。
#[derive(Clone)]
pub struct GrokSessionConfig {
    pub project_id: i64,
    pub session_id: i64,
    /// provider 命令快照（结构化路径由 `build_launch_command_snapshot` 注入
    /// `agent stdio`；spawn 只取可执行首段）。
    pub binary: String,
    pub cwd: String,
    pub model: Option<String>,
    pub dangerous: bool,
    pub mode_id: Option<String>,
    pub broadcaster: AgentEventBroadcaster,
    /// 测试期权限事件采集（无 `AppHandle` 时 broadcaster 按设计丢弃事件）。
    #[cfg(test)]
    pub event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
    pub resume_session_id: Option<String>,
    pub spawn_overrides: ProviderSpawnOverrides,
}

/// 单个 Grok 结构化会话句柄：持有一个长驻 `grok agent stdio` 子进程。
pub struct GrokSessionHandle {
    transport: Mutex<Option<GrokStreamingTransport>>,
    pub(super) state: Arc<Mutex<SessionState>>,
    pub(super) emitter: AcpSessionEmitter<SessionState>,
    /// 反向请求挂起表。等用户决策时会阻塞传输层读线程，故独立于 `state` 锁。
    pub(super) permissions: Arc<PermissionLedger>,
    pub(super) config: GrokSessionConfig,
}

impl GrokSessionHandle {
    /// 启子进程并完成 ACP 握手（`initialize` + `session/new` 或 `session/load`）。
    ///
    /// 握手成功后以 `ThreadStarted` 事件回流 `sessionId`；失败返回传输层错误。
    pub fn start(config: GrokSessionConfig) -> Result<Self, GrokStreamingError> {
        let program = program_from_command_snapshot(&config.binary);
        let program = if program.is_empty() { "grok" } else { program };
        let mut args = build_grok_agent_args(
            config.mode_id.as_deref(),
            config.dangerous,
            config.model.as_deref(),
        );
        args.extend(config.spawn_overrides.extra_args.iter().cloned());
        let cwd = canonical_cwd(&config.cwd);
        let transport = GrokStreamingTransport::spawn_with_env(
            &program,
            &args,
            Some(&cwd),
            &config.spawn_overrides.extra_env,
        )?;
        config
            .broadcaster
            .register_session_agent_type(config.session_id, AgentType::Grok);
        let early_commands = attach_early_commands_collector(&transport);

        transport.request(INITIALIZE_METHOD, initialize_params())?;
        let opened = open_grok_session(
            &transport,
            &cwd,
            config.resume_session_id.as_deref(),
            &config.spawn_overrides.mcp_servers,
        )?;
        let session_id = opened.session_id;
        let state = Arc::new(Mutex::new(SessionState {
            session_id: Some(session_id.clone()),
            available_models: opened.available_models,
            mapper: GrokStreamMapper::new(),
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
        let permissions = Arc::new(PermissionLedger::new());
        let request_emitter = emitter.clone();
        let request_config = config.clone();
        let request_permissions = Arc::clone(&permissions);
        transport.set_server_request_handler(Arc::new(move |rpc_id, method, params| {
            permission::handle_server_request(
                &request_emitter,
                &request_config,
                &request_permissions,
                rpc_id,
                method,
                params,
            )
        }));

        watch_process_exit(&transport, emitter.clone());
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
            permissions,
            config,
        })
    }

    /// 发送用户消息（发起一轮 `session/prompt`）。
    pub fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), GrokStreamingError> {
        send_prompt_with_wire(self, text.clone(), text, attachments)
    }

    /// 中断当前 Turn：先刷尾帧并置 `user_canceled = true`，再发 `session/cancel` 通知。
    pub fn cancel_turn(&self) -> Result<(), GrokStreamingError> {
        let transport = self.current_transport()?;
        let session_id = self
            .emitter
            .run_and_emit_with(|state| {
                if !state.mapper.is_turn_active() {
                    return (
                        Vec::new(),
                        state.mapper.next_flush_deadline(),
                        Err(GrokStreamingError::Protocol(NO_INTERRUPTIBLE_TURN.into())),
                    );
                }
                let sid = state.session_id.clone();
                let events = state.mapper.on_cancel_at(Instant::now());
                (events, state.mapper.next_flush_deadline(), Ok(sid))
            })
            .ok_or_else(|| GrokStreamingError::Protocol("session lock poisoned".into()))??;
        if let Some(session_id) = session_id {
            transport.notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))?;
        }
        Ok(())
    }

    /// 当前 ACP `sessionId`（握手后即有值；尚未建立时返回 `None`）。
    pub fn session_id(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.session_id.clone())
    }

    /// 关闭会话：先关闭子进程并停止定时刷出残留尾帧，再注销广播游标。
    pub fn shutdown(&self) {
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

    pub(super) fn current_transport(&self) -> Result<GrokStreamingTransport, GrokStreamingError> {
        let transport = self
            .transport
            .lock()
            .map_err(|_| GrokStreamingError::Protocol("transport 锁中毒".into()))?
            .clone()
            .ok_or_else(|| GrokStreamingError::Closed("grok 会话已关闭".into()))?;
        if transport.is_closed() {
            return Err(GrokStreamingError::Closed("grok 会话已关闭".into()));
        }
        Ok(transport)
    }
}

impl AgentSessionHandle for GrokSessionHandle {
    fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        GrokSessionHandle::send_message(self, text, attachments).map_err(AgentSessionError::from)
    }

    fn send_message_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        let wire_text = append_skill_instructions(&text, &context.resolved_skills);
        send_prompt_with_wire(self, text, wire_text, attachments).map_err(AgentSessionError::from)
    }

    fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        steer_active_turn_with_wire(self, text.clone(), text, attachments)
    }

    fn steer_turn_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        let wire_text = append_skill_instructions(&text, &context.resolved_skills);
        steer_active_turn_with_wire(self, text, wire_text, attachments)
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        GrokSessionHandle::cancel_turn(self).map_err(AgentSessionError::from)
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        self.permissions
            .resolve(&self.emitter, request_id, decision)
            .map_err(AgentSessionError::from)
    }

    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        let transport = self.current_transport().map_err(AgentSessionError::from)?;
        let session_id = self.session_id().ok_or_else(|| {
            AgentSessionError::Protocol("Grok session is missing sessionId".into())
        })?;
        send_set_model_request(&transport, &session_id, &model_id)
            .map_err(AgentSessionError::from)?;
        if let Ok(mut state) = self.state.lock() {
            mark_active_model(&mut state.available_models, &model_id);
        }
        emit_model_changed(&self.config, model_id.trim().to_string());
        Ok(())
    }

    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::UnsupportedMode(
            "grok 暂不支持 reasoning effort".into(),
        ))
    }

    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
        Err(AgentSessionError::UnsupportedMode(
            "grok 暂不支持协作模式切换".into(),
        ))
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        let models = self
            .state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("Session lock poisoned".into()))?
            .available_models
            .clone();
        Ok(models)
    }

    fn cached_models(&self) -> Option<Vec<AgentModel>> {
        self.state
            .lock()
            .ok()
            .map(|state| state.available_models.clone())
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn shutdown(&self) {
        GrokSessionHandle::shutdown(self)
    }

    fn thread_id(&self) -> Option<String> {
        GrokSessionHandle::session_id(self)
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
            .is_ok_and(|g| g.as_ref().is_some_and(|t| !t.is_closed()))
    }
    fn has_resident_process(&self) -> bool {
        true
    }

    fn is_idle_for_hibernation(&self) -> bool {
        let turn_active = self
            .state
            .lock()
            .map(|state| state.mapper.is_turn_active())
            .unwrap_or(true);
        !turn_active && self.permissions.is_empty()
    }

    fn hibernation_snapshot(&self) -> crate::agent::session_handle::HibernatedRuntimeSnapshot {
        let model = self
            .state
            .lock()
            .ok()
            .and_then(|state| {
                state
                    .available_models
                    .iter()
                    .find(|model| model.is_default == Some(true))
                    .map(|model| model.model_id.clone())
            })
            .or_else(|| self.config.model.clone());
        crate::agent::session_handle::HibernatedRuntimeSnapshot {
            mode_id: self.config.mode_id.clone(),
            model,
            effort: None,
            last_known_cwd: None,
        }
    }

    fn pending_permission_count(&self) -> usize {
        self.permissions.len()
    }
}

impl From<GrokStreamingError> for AgentSessionError {
    fn from(error: GrokStreamingError) -> Self {
        use GrokStreamingError as E;
        match error {
            E::BinaryNotFound(_) | E::SpawnFailed(_) | E::Closed(_) => {
                AgentSessionError::NotRunning(error.to_string())
            }
            E::Protocol(message) if message == NO_INTERRUPTIBLE_TURN => {
                AgentSessionError::NoInterruptibleTurn
            }
            E::Protocol(_)
            | E::RequestTimeout { .. }
            | E::ServerError { .. }
            | E::Serialize(_)
            | E::Io(_) => AgentSessionError::Protocol(error.to_string()),
        }
    }
}

fn initialize_params() -> Value {
    json!({
        "protocolVersion": 1,
        "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false } },
        "clientInfo": { "name": "redwhisk", "version": env!("CARGO_PKG_VERSION") },
    })
}

pub(super) fn format_unexpected_exit_error(reason: &str, stderr_tail: &str) -> String {
    append_stderr_tail(format!("grok 进程退出：{reason}"), stderr_tail)
}

/// 轮次请求失败时的诊断信息：通道 / 进程异常（`Closed`）附上 stderr 尾巴，
/// 便于区分协议错误与进程崩溃；其余错误保持原样。
pub(super) fn prompt_failure_message(
    error: &GrokStreamingError,
    transport: &GrokStreamingTransport,
) -> String {
    match error {
        GrokStreamingError::Closed(_) => {
            append_stderr_tail(error.to_string(), &transport.stderr_tail())
        }
        _ => error.to_string(),
    }
}

/// 在诊断信息末尾追加 stderr 尾巴（空白则原样返回）。
fn append_stderr_tail(message: String, stderr_tail: &str) -> String {
    let stderr = stderr_tail.trim();
    if stderr.is_empty() {
        message
    } else {
        format!("{message}\nstderr:\n{stderr}")
    }
}

#[cfg(test)]
#[path = "session_test_support.rs"]
pub(crate) mod session_test_support;

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_resume_tests.rs"]
mod resume_tests;

#[cfg(test)]
#[path = "session_failure_tests.rs"]
mod failure_tests;

#[cfg(test)]
#[path = "session_permission_tests.rs"]
mod permission_tests;

#[cfg(test)]
#[path = "session_steer_tests.rs"]
mod steer_tests;

#[cfg(test)]
#[path = "session_steer_attachments_tests.rs"]
mod steer_attachments_tests;

#[cfg(test)]
#[path = "session_steer_cancel_race_tests.rs"]
mod steer_cancel_race_tests;

#[cfg(test)]
#[path = "session_skill_prompt_tests.rs"]
mod skill_prompt_tests;

#[cfg(test)]
#[path = "session_throttle_tests.rs"]
mod throttle_tests;

#[cfg(test)]
#[path = "session_hibernation_tests.rs"]
mod session_hibernation_tests;
