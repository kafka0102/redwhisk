//! 单个 Codex agent session 的会话编排。
//!
//! 持有 `CodexAppServerClient`，负责：
//! - 启动 / 续接 thread（initialize 握手 + thread/start 或 thread/resume）
//! - 注册 notification handler，把 `CodexNotification` 归一化为
//!   `AgentStreamEvent` 并经 `AgentEventBroadcaster` 广播
//! - 注册 server→client request handler（commandExecution / fileChange
//!   审批），转成 `PermissionRequested` 事件并挂起，等待前端
//!   `respond_permission` 回调
//! - 累积 agent_message / reasoning 增量，避免每个 delta 都广播一条
//!   timeline 事件（首版采用简单 append）
//!
//! 本模块只做会话级编排，不做持久化（timeline 持久化在任务 3 的
//! service 层处理）。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use super::client::{
    local_image_user_input, text_user_input, CodexAppServerClient, InitializeParams,
    PermissionDecision, SandboxPolicy, TurnInput,
};
use super::command_rpc::{map_codex_steer_error, send_message_with_skills, steer_turn_raw};
use super::notification::{parse_notification, CodexNotification};
use super::subagent_activity::{collab_launch_item, parse_subagent_activity, SubagentActivityKind};
use super::thread_item::{extract_usage, map_thread_item};
use super::transport::{CodexAppServerError, CodexTransport, RequestHandler};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::codex_model_catalog;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle,
};
use crate::agent::session_token_usage::normalize_codex_token_usage;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{
    AgentMode, AgentModel, AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent,
    AgentTimelineItem, AgentUsage, PermissionBehavior, PermissionKind, SubagentRosterStatus,
    ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

const DELTA_FLUSH_INTERVAL: Duration = Duration::from_millis(80);
const NO_INTERRUPTIBLE_TURN: &str = "没有可中断的 Turn";
const NO_STEERABLE_TURN: &str = "没有可插入的 Turn";

pub(super) fn no_steerable_turn_message() -> &'static str {
    NO_STEERABLE_TURN
}

/// codex mode 预设（approvalPolicy + sandbox）。
///
/// codex mode 预设：auto（默认）/ full-access / read-only。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexMode {
    Auto,
    FullAccess,
    ReadOnly,
}

impl CodexMode {
    pub fn id(self) -> &'static str {
        match self {
            CodexMode::Auto => "auto",
            CodexMode::FullAccess => "full-access",
            CodexMode::ReadOnly => "read-only",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "auto" => Some(CodexMode::Auto),
            "full-access" => Some(CodexMode::FullAccess),
            "read-only" => Some(CodexMode::ReadOnly),
            _ => None,
        }
    }

    pub fn approval_policy(self) -> &'static str {
        match self {
            CodexMode::Auto | CodexMode::ReadOnly => "on-request",
            CodexMode::FullAccess => "never",
        }
    }

    pub fn sandbox_policy(self) -> SandboxPolicy {
        match self {
            CodexMode::ReadOnly => SandboxPolicy::ReadOnly,
            CodexMode::Auto => SandboxPolicy::WorkspaceWrite {
                network_access: false,
            },
            CodexMode::FullAccess => SandboxPolicy::DangerFullAccess,
        }
    }

    pub fn available_modes() -> Vec<AgentMode> {
        vec![
            AgentMode {
                mode_id: "auto".into(),
                name: Some("Default Permissions".into()),
            },
            AgentMode {
                mode_id: "full-access".into(),
                name: Some("Full Access".into()),
            },
            AgentMode {
                mode_id: "read-only".into(),
                name: Some("Read Only".into()),
            },
        ]
    }
}

/// session 启动配置。
#[derive(Clone)]
pub struct CodexSessionConfig {
    pub project_id: i64,
    pub session_id: i64,
    /// codex 可执行路径（通常 `codex`）。
    pub binary: String,
    pub cwd: String,
    pub mode: CodexMode,
    pub broadcaster: AgentEventBroadcaster,
    /// 续接已存在的 codex threadId；为 None 时新建 thread。
    pub resume_thread_id: Option<String>,
    /// 初始模型（None 时由 codex 选默认）。
    pub model: Option<String>,
    /// 初始 reasoning effort，由模型能力声明。
    pub effort: Option<String>,
    /// Codex 配置根目录（`CODEX_HOME`），用于 set_model/set_effort 写盘；
    /// None 时回退 `$HOME/.codex`。
    pub config_home: Option<std::path::PathBuf>,
    pub spawn_overrides: ProviderSpawnOverrides,
}

/// 会话级共享状态（Arc + Mutex，供 notification handler 线程访问）。
pub(super) struct SessionState {
    pub(super) thread_id: Option<String>,
    pub(super) current_turn_id: Option<String>,
    pub(super) current_mode: CodexMode,
    pub(super) model: Option<String>,
    pub(super) effort: Option<String>,
    /// 增量累积的 assistant 文本。键按主智能体 / 子智能体分开，避免同名 item 拼到一起。
    agent_message_buffer: HashMap<DeltaBufferKey, String>,
    /// assistant 文本上次广播时间。
    agent_message_last_flush_at: HashMap<DeltaBufferKey, Instant>,
    /// assistant 文本上次广播字节长度。
    agent_message_flushed_len: HashMap<DeltaBufferKey, usize>,
    /// 增量累积的 reasoning 文本。键按主智能体 / 子智能体分开。
    reasoning_buffer: HashMap<DeltaBufferKey, String>,
    /// reasoning 文本上次广播时间。
    reasoning_last_flush_at: HashMap<DeltaBufferKey, Instant>,
    /// reasoning 文本上次广播字节长度。
    reasoning_flushed_len: HashMap<DeltaBufferKey, usize>,
    /// 挂起的权限请求：request_id → 决策 oneshot sender。
    pub(super) pending_permissions: HashMap<String, PendingPermission>,
    /// 最新一次 token 用量，供前端 context meter 复用。
    latest_usage: Option<AgentUsage>,
    /// 最近已知 cwd：来自 codex `commandExecution` thread item 的 `cwd` 字段，
    /// best-effort。供完成流程解析 session 实际执行路径（识别运行中 worktree 漂移）。
    /// 纯文件编辑轮次不下发 cwd，此时保持 `None`，回退到启动快照。
    pub(super) last_known_cwd: Option<String>,
    /// 仍在跑的子 thread：thread id → 该子 thread 当前 turn id。父 Turn 结束后仍留着，
    /// 停止时用来中断这些子线程。
    pub(super) active_child_turns: HashMap<String, String>,
    /// `SubAgentActivity` started 的 call id。completed 用同一个 id 更新拉起卡片。
    subagent_launch_call_ids: HashMap<String, String>,
}

pub(super) struct PendingPermission {
    /// 通过此 sender 把用户决策送回 server→client request handler。
    pub(super) sender: std::sync::mpsc::Sender<PermissionDecision>,
}

fn resolve_config_home(config_home: Option<&std::path::Path>) -> Option<std::path::PathBuf> {
    config_home.map(|path| path.to_path_buf()).or_else(|| {
        std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".codex"))
    })
}

/// Codex session 句柄。
///
/// 持有 client 与共享状态。`shutdown` 关闭底层传输。
pub struct CodexSessionHandle {
    pub(super) client: CodexAppServerClient,
    pub(super) state: Arc<Mutex<SessionState>>,
    pub(super) config: CodexSessionConfig,
    #[cfg(test)]
    pub(super) emitted_events: Arc<Mutex<Vec<AgentStreamEvent>>>,
}

impl CodexSessionHandle {
    /// 启动并初始化 session。
    ///
    /// 流程：spawn codex → initialize 握手 → thread/start 或 thread/resume
    /// → 注册 notification / request handler。返回可操作的句柄。
    pub fn start(config: CodexSessionConfig) -> Result<Self, CodexAppServerError> {
        let transport = CodexTransport::spawn_with_options(
            &config.binary,
            Some(&config.cwd),
            &config.spawn_overrides.extra_args,
            &config.spawn_overrides.extra_env,
        )?;
        let client = CodexAppServerClient::new(transport);

        // 握手
        client.initialize(&InitializeParams::default())?;

        // thread 创建 / 续接
        let thread_id = if let Some(existing) = &config.resume_thread_id {
            // 已存在的 thread：先确认是否在 codex 已加载列表，否则 resume。
            let loaded = client.thread_loaded_list().unwrap_or_default();
            if !loaded.iter().any(|id| id == existing) {
                client.thread_resume(existing)?;
            }
            existing.clone()
        } else {
            let preset_mode = config.mode;
            client.thread_start(
                config.model.as_deref(),
                Some(&config.cwd),
                preset_mode.approval_policy(),
                preset_mode.sandbox_policy_label(),
            )?
        };

        let state = Arc::new(Mutex::new(SessionState {
            thread_id: Some(thread_id.clone()),
            current_turn_id: None,
            current_mode: config.mode,
            model: config.model.clone(),
            effort: config.effort.clone(),
            agent_message_buffer: HashMap::new(),
            agent_message_last_flush_at: HashMap::new(),
            agent_message_flushed_len: HashMap::new(),
            reasoning_buffer: HashMap::new(),
            reasoning_last_flush_at: HashMap::new(),
            reasoning_flushed_len: HashMap::new(),
            pending_permissions: HashMap::new(),
            latest_usage: None,
            last_known_cwd: None,
            active_child_turns: HashMap::new(),
            subagent_launch_call_ids: HashMap::new(),
        }));

        // 注册 notification handler
        let notification_state = Arc::clone(&state);
        let notification_config = config.clone();
        client
            .transport()
            .set_notification_handler(Arc::new(move |method, params| {
                handle_notification(&notification_state, &notification_config, method, params);
            }));

        // 注册审批 request handler
        register_approval_handlers(&client, Arc::clone(&state), config.clone());

        // 广播 thread_started
        config.broadcaster.emit_stream_event(
            config.project_id,
            config.session_id,
            AgentStreamEvent::ThreadStarted { thread_id },
        );
        if let Some(model_id) = config.model.clone() {
            config.broadcaster.emit_stream_event(
                config.project_id,
                config.session_id,
                AgentStreamEvent::ModelChanged { model_id },
            );
        }
        if config.effort.is_some() {
            config.broadcaster.emit_stream_event(
                config.project_id,
                config.session_id,
                AgentStreamEvent::EffortChanged {
                    effort: config.effort.clone(),
                },
            );
        }

        Ok(Self {
            client,
            state,
            config,
            #[cfg(test)]
            emitted_events: Arc::new(Mutex::new(Vec::new())),
        })
    }

    pub fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), CodexAppServerError> {
        send_message_with_skills(self, text, attachments, &[])
    }

    pub fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), CodexAppServerError> {
        steer_turn_raw(self, text, attachments, &[])
    }

    /// 中断当前用户 Turn。父 Turn 已经结束、但子线程还在跑时，改中断这些子线程。
    ///
    /// 通过 codex `turn/interrupt` 请求实现；codex 随后会广播
    /// `turn/completed`（status 通常为 `canceled`）。
    /// 父 Turn 和子线程都没有可中断 id 时收口本地运行态并返回错误，避免 `Ok(())` 空成功。
    pub fn cancel_turn(&self) -> Result<(), CodexAppServerError> {
        let (thread_id, turn_id, children) = {
            let state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            (
                state.thread_id.clone(),
                state.current_turn_id.clone(),
                state.active_child_turns.clone(),
            )
        };
        let stopped_children = self.interrupt_children(&children);
        if !stopped_children.is_empty() {
            if let Ok(mut state) = self.state.lock() {
                for child_id in &stopped_children {
                    state.active_child_turns.remove(child_id);
                }
            }
            for child_id in &stopped_children {
                self.emit_stream_event(subagent_roster_event(
                    child_id.clone(),
                    SubagentRosterStatus::Ended,
                ));
            }
        }
        match resolve_turn_interrupt(thread_id.as_deref(), turn_id.as_deref()) {
            Ok((thread_id, turn_id)) => self.client.turn_interrupt(&thread_id, &turn_id),
            Err(error) => {
                if matches!(
                    error,
                    CodexAppServerError::Protocol(ref message) if message == NO_INTERRUPTIBLE_TURN
                ) {
                    if !stopped_children.is_empty() {
                        self.emit_stream_event(AgentStreamEvent::TurnCanceled {
                            turn_id: None,
                            reason: "canceled".into(),
                        });
                        return Ok(());
                    }
                    self.emit_stream_event(AgentStreamEvent::TurnCanceled {
                        turn_id: None,
                        reason: "no_interruptible_turn".into(),
                    });
                }
                Err(error)
            }
        }
    }

    fn emit_stream_event(&self, event: AgentStreamEvent) {
        self.config.broadcaster.emit_stream_event(
            self.config.project_id,
            self.config.session_id,
            event,
        );
    }

    /// 中断仍在跑的子线程。返回实际发出 interrupt 的 thread id。
    fn interrupt_children(&self, children: &HashMap<String, String>) -> Vec<String> {
        let mut stopped = Vec::new();
        for (thread_id, turn_id) in children {
            if self.client.turn_interrupt(thread_id, turn_id).is_ok() {
                stopped.push(thread_id.clone());
            }
        }
        stopped
    }

    /// 回复一个挂起的权限请求。
    pub fn respond_permission(
        &self,
        request_id: &str,
        decision: PermissionDecision,
    ) -> Result<(), CodexAppServerError> {
        let pending = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.pending_permissions.remove(request_id)
        };
        let pending = pending.ok_or_else(|| {
            CodexAppServerError::Protocol(format!("未找到挂起的权限请求: {request_id}"))
        })?;
        pending
            .sender
            .send(decision)
            .map_err(|_| CodexAppServerError::Protocol("权限决策通道已关闭".into()))?;

        // 广播 permission_resolved
        self.config.broadcaster.emit_stream_event(
            self.config.project_id,
            self.config.session_id,
            AgentStreamEvent::PermissionResolved {
                request_id: request_id.to_string(),
                resolution: decision.as_str().to_string(),
            },
        );
        Ok(())
    }

    /// 切换模型。下一次 turn/start 会带上新 model；并持久化到 codex 配置。
    pub fn set_model(&self, model_id: String) -> Result<(), CodexAppServerError> {
        if let Some(home) = resolve_config_home(self.config.config_home.as_deref()) {
            crate::agent::codex_config::write_model_to_codex_home(&home, &model_id)
                .map_err(CodexAppServerError::Io)?;
        }
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.model = Some(model_id.clone());
        }
        self.config.broadcaster.emit_stream_event(
            self.config.project_id,
            self.config.session_id,
            AgentStreamEvent::ModelChanged { model_id },
        );
        Ok(())
    }

    /// 切换 reasoning effort（Think 模式）；Some 时持久化到 codex 配置。
    pub fn set_effort(&self, effort: Option<String>) -> Result<(), CodexAppServerError> {
        if let Some(effort_value) = effort.as_deref() {
            if let Some(home) = resolve_config_home(self.config.config_home.as_deref()) {
                crate::agent::codex_config::write_reasoning_effort_to_codex_home(
                    &home,
                    effort_value,
                )
                .map_err(CodexAppServerError::Io)?;
            }
        }
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.effort = effort.clone();
        }
        self.config.broadcaster.emit_stream_event(
            self.config.project_id,
            self.config.session_id,
            AgentStreamEvent::EffortChanged { effort },
        );
        Ok(())
    }

    /// 切换协作模式。
    pub fn set_mode(&self, mode: CodexMode) -> Result<(), CodexAppServerError> {
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.current_mode = mode;
        }
        self.config.broadcaster.emit_stream_event(
            self.config.project_id,
            self.config.session_id,
            AgentStreamEvent::ModeChanged {
                current_mode_id: mode.id().to_string(),
                available_modes: CodexMode::available_modes(),
            },
        );
        Ok(())
    }

    /// 列出可用模型：候选取自本 session `CODEX_HOME` 的三级本机来源（见 `codex_model_catalog`）。
    ///
    /// 会话内已切换过模型时以 `config.model` 为当前模型，否则由该模块回退读 `config.toml`。
    pub fn list_models(&self) -> Result<Vec<AgentModel>, CodexAppServerError> {
        let config_home = resolve_config_home(self.config.config_home.as_deref());
        Ok(codex_model_catalog::resolve_models(
            config_home.as_deref(),
            self.config.model.as_deref(),
        ))
    }

    /// 列出可用模式。
    pub fn list_modes(&self) -> Vec<AgentMode> {
        CodexMode::available_modes()
    }

    /// 读取 thread 历史并映射为 timeline items。
    ///
    /// 供前端首次进入 session 时回放历史。返回的 timeline 顺序与 codex
    /// thread 一致；user_message 默认包含。
    pub fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, CodexAppServerError> {
        let thread_id = {
            let state = self
                .state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.thread_id.clone()
        };
        let thread_id = thread_id
            .ok_or_else(|| CodexAppServerError::Protocol("session 尚未拿到 threadId".into()))?;

        let response = self.client.thread_read(&thread_id)?;
        let mut timeline = Vec::new();
        if let Some(turns) = response
            .raw
            .get("thread")
            .and_then(|thread| thread.get("turns"))
            .and_then(Value::as_array)
        {
            for turn in turns {
                if let Some(items) = turn.get("items").and_then(Value::as_array) {
                    for item in items {
                        // 回放时同样捕获 cwd，使重启后 last_known_cwd 可恢复。
                        update_last_known_cwd(&self.state, item);
                        if let Some(timeline_item) = map_thread_item(item, true) {
                            timeline.push(timeline_item);
                        }
                    }
                }
            }
        }
        Ok(timeline)
    }

    /// 关闭 session：关闭传输、注销游标。
    pub fn shutdown(&self) {
        self.client.transport().shutdown();
        self.config
            .broadcaster
            .unregister_session(self.config.session_id);
    }

    pub fn thread_id(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.thread_id.clone())
    }

    /// 最近已知 cwd（来自 codex `commandExecution` 的 `cwd`，best-effort）。
    ///
    /// 完成流程据此解析 session 实际执行路径，识别运行中漂移到新 worktree 的情况。
    /// 未经任何 shell 命令轮次时返回 `None`，调用方应回退到启动快照 `workspace_path`。
    pub fn last_known_cwd(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.last_known_cwd.clone())
    }
}

pub fn list_models_with_command(
    binary: &str,
    cwd: Option<&str>,
) -> Result<Vec<AgentModel>, CodexAppServerError> {
    let transport = CodexTransport::spawn(binary, cwd)?;
    let client = CodexAppServerClient::new(transport.clone());
    let result = (|| {
        client.initialize(&InitializeParams::default())?;
        Ok(map_model_entries(client.model_list()?))
    })();
    transport.shutdown();
    result
}

fn map_model_entries(entries: Vec<super::client::CodexModelEntry>) -> Vec<AgentModel> {
    entries
        .into_iter()
        .map(|entry| AgentModel {
            model_id: entry.id,
            wire_model: None,
            display_name: entry.display_name,
            is_default: entry.is_default,
            default_reasoning_effort: entry.default_reasoning_effort,
            supported_reasoning_efforts: entry.supported_reasoning_efforts,
            supports_reasoning_effort: None,
            cost_tier: None,
        })
        .collect()
}

/// 将协议无关的 `AgentPermissionDecision` 转为 codex 内部的 `PermissionDecision`。
fn to_codex_decision(decision: AgentPermissionDecision) -> PermissionDecision {
    match decision {
        AgentPermissionDecision::Accept => PermissionDecision::Accept,
        AgentPermissionDecision::Decline => PermissionDecision::Decline,
        AgentPermissionDecision::Cancel => PermissionDecision::Cancel,
    }
}

/// 把用户文本与附件编码为 `turn/start` 的 `input`。
///
/// - 附件为空：`TurnInput::Text(text)`，保持向后兼容。
/// - 附件非空：`TurnInput::Blocks`，首个块为用户文本；图片附件编码为
///   `localImage`（模型可直接视觉理解），非图片附件仍用文本路径引用。
pub(super) fn build_turn_input(text: String, attachments: &[AgentMessageAttachment]) -> TurnInput {
    if attachments.is_empty() {
        return TurnInput::Text(text);
    }
    use crate::types::agent_session::AgentAttachmentKind;
    let mut blocks = Vec::new();
    if !text.trim().is_empty() {
        blocks.push(text_user_input(&text));
    }
    for attachment in attachments {
        match attachment.kind {
            AgentAttachmentKind::Image if !attachment.path.trim().is_empty() => {
                blocks.push(local_image_user_input(attachment.path.trim()));
            }
            _ => {
                blocks.push(text_user_input(&format!(
                    "{}{}: {}",
                    super::user_message_item::ATTACHMENT_TEXT_PREFIX,
                    attachment.display_name,
                    attachment.path
                )));
            }
        }
    }
    TurnInput::Blocks(blocks)
}

impl AgentSessionHandle for CodexSessionHandle {
    fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        CodexSessionHandle::send_message(self, text, attachments).map_err(AgentSessionError::from)
    }

    fn send_message_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        send_message_with_skills(self, text, attachments, &context.resolved_skills)
            .map_err(AgentSessionError::from)
    }

    fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        CodexSessionHandle::steer_turn(self, text, attachments).map_err(map_codex_steer_error)
    }

    fn steer_turn_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        steer_turn_raw(self, text, attachments, &context.resolved_skills)
            .map_err(map_codex_steer_error)
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        CodexSessionHandle::cancel_turn(self).map_err(|error| match error {
            CodexAppServerError::Protocol(message) if message == NO_INTERRUPTIBLE_TURN => {
                AgentSessionError::NoInterruptibleTurn
            }
            other => AgentSessionError::from(other),
        })
    }

    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        CodexSessionHandle::respond_permission(self, request_id, to_codex_decision(decision))
            .map_err(AgentSessionError::from)
    }

    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        CodexSessionHandle::set_model(self, model_id).map_err(AgentSessionError::from)
    }

    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError> {
        CodexSessionHandle::set_effort(self, effort).map_err(AgentSessionError::from)
    }

    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        let mode = CodexMode::from_id(mode_id)
            .ok_or_else(|| AgentSessionError::UnsupportedMode(mode_id.to_string()))?;
        CodexSessionHandle::set_mode(self, mode).map_err(AgentSessionError::from)
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        CodexSessionHandle::list_models(self).map_err(AgentSessionError::from)
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        CodexSessionHandle::list_modes(self)
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        CodexSessionHandle::read_timeline(self).map_err(AgentSessionError::from)
    }

    fn shutdown(&self) {
        CodexSessionHandle::shutdown(self)
    }

    fn thread_id(&self) -> Option<String> {
        CodexSessionHandle::thread_id(self)
    }
    fn last_known_cwd(&self) -> Option<String> {
        CodexSessionHandle::last_known_cwd(self)
    }
    fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        crate::agent::slash_commands::codex_static_commands(true)
    }
    fn is_alive(&self) -> bool {
        !self.client.transport().is_closed()
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        super::session_hibernation::is_idle_for_hibernation(&self.state)
    }
    fn hibernation_snapshot(&self) -> crate::agent::session_handle::HibernatedRuntimeSnapshot {
        super::session_hibernation::hibernation_snapshot(&self.state)
    }
    fn pending_permission_count(&self) -> usize {
        super::session_hibernation::pending_permission_count(&self.state)
    }
}

impl CodexMode {
    fn sandbox_policy_label(self) -> &'static str {
        match self {
            CodexMode::ReadOnly => "read-only",
            CodexMode::Auto => "workspace-write",
            CodexMode::FullAccess => "danger-full-access",
        }
    }
}

/// Codex 明确说当前没有可插入的 Turn。方法不存在等其它拒绝不在此列。
pub(super) fn steer_rejection_is_missing_turn(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("no active turn")
        || lower.contains("turn not found")
        || message.contains("没有可插入的 Turn")
    {
        return true;
    }
    // 「no turn/steer」里的 no turn 是方法名，不是没有 Turn。
    if lower.contains("turn/steer") || lower.contains("turn.steer") {
        return false;
    }
    if lower.contains("method") && lower.contains("not found") {
        return false;
    }
    lower.contains("no turn")
}

fn resolve_turn_interrupt(
    thread_id: Option<&str>,
    current_turn_id: Option<&str>,
) -> Result<(String, String), CodexAppServerError> {
    let turn_id = current_turn_id
        .filter(|value| !value.is_empty())
        .ok_or_else(|| CodexAppServerError::Protocol(NO_INTERRUPTIBLE_TURN.into()))?;
    let thread_id = thread_id
        .filter(|value| !value.is_empty())
        .ok_or_else(|| CodexAppServerError::Protocol("session 尚未拿到 threadId".into()))?;
    Ok((thread_id.to_string(), turn_id.to_string()))
}

pub(super) fn is_session_user_thread(
    session_thread_id: Option<&str>,
    notification_thread_id: Option<&str>,
) -> bool {
    match (session_thread_id, notification_thread_id) {
        (_, None) => true,
        (None, _) => true,
        (Some(session_thread_id), Some(notification_thread_id)) => {
            session_thread_id == notification_thread_id
        }
    }
}

/// 增量缓冲键。子智能体与主智能体即使 item id 相同也不共用缓冲。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DeltaBufferKey {
    subagent_id: Option<String>,
    item_id: String,
}

fn subagent_id_from_state(
    state: &Arc<Mutex<SessionState>>,
    notification_thread_id: Option<&str>,
) -> Option<String> {
    state.lock().ok().and_then(|session| {
        subagent_id_for_thread(session.thread_id.as_deref(), notification_thread_id)
    })
}

fn subagent_roster_event(subagent_id: String, status: SubagentRosterStatus) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::SubagentRoster {
            subagent_id,
            status,
        },
        turn_id: None,
        seq: next_seq(),
        timestamp: now_ms(),
    }
}

fn subagent_id_for_thread(
    session_thread_id: Option<&str>,
    notification_thread_id: Option<&str>,
) -> Option<String> {
    let notification_thread_id = notification_thread_id.filter(|value| !value.is_empty())?;
    if is_session_user_thread(session_thread_id, Some(notification_thread_id)) {
        None
    } else {
        Some(notification_thread_id.to_string())
    }
}

fn delta_buffer_key(
    session_thread_id: Option<&str>,
    notification_thread_id: Option<&str>,
    item_id: &str,
) -> DeltaBufferKey {
    DeltaBufferKey {
        subagent_id: subagent_id_for_thread(session_thread_id, notification_thread_id),
        item_id: item_id.to_string(),
    }
}

fn stamp_output_source(item: AgentTimelineItem, subagent_id: Option<String>) -> AgentTimelineItem {
    let Some(subagent_id) = subagent_id else {
        return item;
    };
    match item {
        AgentTimelineItem::AssistantMessage {
            text, message_id, ..
        } => AgentTimelineItem::AssistantMessage {
            text,
            message_id,
            subagent_id: Some(subagent_id),
        },
        AgentTimelineItem::Reasoning {
            text, duration_ms, ..
        } => AgentTimelineItem::Reasoning {
            text,
            duration_ms,
            subagent_id: Some(subagent_id),
        },
        // 拉起记录本身属于主智能体，即使这条通知来自子 thread。
        AgentTimelineItem::ToolCall {
            detail: crate::types::agent_session_stream::ToolCallDetail::CollabAgent { .. },
            ..
        } => item,
        AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            status,
            error,
            ..
        } => AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            status,
            error,
            subagent_id: Some(subagent_id),
        },
        AgentTimelineItem::Compaction { status, .. } => AgentTimelineItem::Compaction {
            status,
            subagent_id: Some(subagent_id),
        },
        other => other,
    }
}

fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &CodexSessionConfig,
    method: &str,
    params: &Value,
) {
    let notification = parse_notification(method, params);
    let events = build_events(state, notification);
    for event in events {
        config
            .broadcaster
            .emit_stream_event(config.project_id, config.session_id, event);
    }
}

/// 把一条 `CodexNotification` 转成 0..N 条 `AgentStreamEvent`。
fn build_events(
    state: &Arc<Mutex<SessionState>>,
    notification: CodexNotification,
) -> Vec<AgentStreamEvent> {
    match notification {
        CodexNotification::ThreadStarted { thread_id } => {
            let applied = if let Ok(mut session) = state.lock() {
                match session.thread_id.as_deref() {
                    Some(existing) if !existing.is_empty() && existing != thread_id => false,
                    _ => {
                        session.thread_id = Some(thread_id.clone());
                        true
                    }
                }
            } else {
                false
            };
            if applied {
                vec![AgentStreamEvent::ThreadStarted { thread_id }]
            } else {
                Vec::new()
            }
        }
        CodexNotification::TurnStarted { turn_id, thread_id } => {
            if let Some(subagent_id) = subagent_id_from_state(state, thread_id.as_deref()) {
                if let Ok(mut session) = state.lock() {
                    session
                        .active_child_turns
                        .insert(subagent_id.clone(), turn_id);
                }
                return vec![subagent_roster_event(
                    subagent_id,
                    SubagentRosterStatus::Running,
                )];
            }
            let applied = if let Ok(mut session) = state.lock() {
                if is_session_user_thread(session.thread_id.as_deref(), thread_id.as_deref()) {
                    session.current_turn_id = Some(turn_id.clone());
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if applied {
                vec![AgentStreamEvent::TurnStarted {
                    turn_id: Some(turn_id),
                }]
            } else {
                Vec::new()
            }
        }
        CodexNotification::TurnCompleted {
            turn_id,
            thread_id,
            status,
            error_message,
        } => {
            let is_user_turn = state
                .lock()
                .ok()
                .map(|session| {
                    is_session_user_thread(session.thread_id.as_deref(), thread_id.as_deref())
                })
                .unwrap_or(true);
            if !is_user_turn {
                let subagent_id = subagent_id_from_state(state, thread_id.as_deref());
                if let Some(subagent_id) = subagent_id.as_ref() {
                    if let Ok(mut session) = state.lock() {
                        session.active_child_turns.remove(subagent_id);
                    }
                }
                return subagent_id
                    .map(|subagent_id| {
                        vec![subagent_roster_event(
                            subagent_id,
                            SubagentRosterStatus::Ended,
                        )]
                    })
                    .unwrap_or_default();
            }
            let mut events = flush_all_pending_deltas(state);
            let usage = state.lock().ok().and_then(|mut state| {
                state.current_turn_id = None;
                state.latest_usage.clone()
            });
            if status == "failed" || status == "aborted" {
                events.push(AgentStreamEvent::TurnFailed {
                    turn_id,
                    error: error_message.unwrap_or_else(|| status.clone()),
                    code: Some(status),
                });
            } else {
                events.push(AgentStreamEvent::TurnCompleted {
                    turn_id,
                    usage,
                    stop_reason: None,
                    subtype: None,
                });
            }
            events
        }
        CodexNotification::TokenUsageUpdated {
            token_usage,
            thread_id,
        } => {
            let is_user_thread = state
                .lock()
                .ok()
                .map(|session| {
                    is_session_user_thread(session.thread_id.as_deref(), thread_id.as_deref())
                })
                .unwrap_or(true);
            if !is_user_thread {
                return Vec::new();
            }
            let snapshot = normalize_codex_token_usage(&token_usage);
            let composer = extract_usage(&token_usage);
            let usage = match (composer, snapshot) {
                (None, None) => None,
                (Some(mut usage), snapshot) => {
                    if let Some(snapshot) = snapshot {
                        usage.session_token_input = Some(snapshot.input);
                        usage.session_token_output = Some(snapshot.output);
                        usage.session_token_cache = Some(snapshot.cache);
                    }
                    Some(usage)
                }
                (None, Some(snapshot)) => Some(AgentUsage {
                    input_tokens: None,
                    output_tokens: None,
                    context_window_max_tokens: None,
                    context_window_used_tokens: None,
                    session_token_input: Some(snapshot.input),
                    session_token_output: Some(snapshot.output),
                    session_token_cache: Some(snapshot.cache),
                    session_token_merge:
                        crate::types::agent_session_stream::SessionTokenMerge::Overwrite,
                }),
            };
            if let Some(usage) = usage.clone() {
                if usage.context_window_max_tokens.is_some()
                    || usage.context_window_used_tokens.is_some()
                    || usage.input_tokens.is_some()
                    || usage.output_tokens.is_some()
                {
                    if let Ok(mut state) = state.lock() {
                        state.latest_usage = Some(usage.clone());
                    }
                }
                vec![AgentStreamEvent::UsageUpdated { usage }]
            } else {
                Vec::new()
            }
        }
        CodexNotification::ContextCompacted {
            thread_id,
            turn_id: _,
        } => {
            let subagent_id = state.lock().ok().and_then(|session| {
                subagent_id_for_thread(session.thread_id.as_deref(), Some(thread_id.as_str()))
            });
            vec![AgentStreamEvent::Timeline {
                item: stamp_output_source(
                    AgentTimelineItem::Compaction {
                        status: crate::types::agent_session_stream::CompactionStatus::Completed,
                        subagent_id: None,
                    },
                    subagent_id,
                ),
                turn_id: None,
                seq: next_seq(),
                timestamp: now_ms(),
            }]
        }
        CodexNotification::AgentMessageDelta {
            item_id,
            delta,
            thread_id,
        } => {
            let key = {
                let mut state = match state.lock() {
                    Ok(state) => state,
                    Err(_) => return Vec::new(),
                };
                let key =
                    delta_buffer_key(state.thread_id.as_deref(), thread_id.as_deref(), &item_id);
                state
                    .agent_message_buffer
                    .entry(key.clone())
                    .or_default()
                    .push_str(&delta);
                key
            };
            // 先冲出其他 item 的节流尾巴，避免拖到 turn_completed 出现在最终揭露后。
            let mut events = flush_pending_deltas_except(state, Some(&key));
            events.extend(flush_agent_message_delta(state, &key, false));
            events
        }
        CodexNotification::ReasoningDelta {
            item_id,
            delta,
            thread_id,
        } => {
            let key = {
                let mut state = match state.lock() {
                    Ok(state) => state,
                    Err(_) => return Vec::new(),
                };
                let key =
                    delta_buffer_key(state.thread_id.as_deref(), thread_id.as_deref(), &item_id);
                state
                    .reasoning_buffer
                    .entry(key.clone())
                    .or_default()
                    .push_str(&delta);
                key
            };
            let mut events = flush_pending_deltas_except(state, Some(&key));
            events.extend(flush_reasoning_delta(state, &key, false));
            events
        }
        CodexNotification::ItemStarted { item, thread_id } => {
            build_item_event(state, &item, thread_id.as_deref(), true)
        }
        CodexNotification::ItemCompleted { item, thread_id } => {
            build_item_event(state, &item, thread_id.as_deref(), false)
        }
        CodexNotification::TerminalInteraction {
            item_id: _,
            process_id: _,
            stdin: _,
        } => {
            // 首版不单独广播 terminal interaction；commandExecution 已覆盖。
            Vec::new()
        }
        CodexNotification::FileChangeOutputDelta {
            item_id: _,
            delta: _,
        } => Vec::new(),
        CodexNotification::ThreadNameUpdated {
            thread_id,
            thread_name,
        } => super::title_event::build_thread_name_updated_events(state, thread_id, thread_name),
        CodexNotification::PlanUpdated { .. }
        | CodexNotification::DiffUpdated { .. }
        | CodexNotification::Unknown { .. } => Vec::new(),
    }
}

/// 从 thread item 的 `cwd` 字段更新「最近已知 cwd」。
///
/// 仅 `commandExecution` item 会下发 `cwd`（参见 `thread_item.rs`）。拿到非空
/// cwd 即覆盖 state（最后一条命令所在目录最贴近 session 当前真实位置）；无 cwd
/// 字段或加锁失败时静默跳过。
fn update_last_known_cwd(state: &Arc<Mutex<SessionState>>, item: &Value) {
    if let Some(cwd) = item.get("cwd").and_then(Value::as_str) {
        if !cwd.is_empty() {
            if let Ok(mut state) = state.lock() {
                state.last_known_cwd = Some(cwd.to_string());
            }
        }
    }
}

fn events_for_subagent_activity(
    state: &Arc<Mutex<SessionState>>,
    activity: super::subagent_activity::SubagentActivity,
) -> Vec<AgentStreamEvent> {
    let thread_id = activity.agent_thread_id;
    // 子线程向父线程汇报时，SubAgentActivity.interacted 的 agent_thread_id 是父 thread。
    // 那不是新的子智能体；记成 running 后没有 ended，提交按钮会一直停在运行中。
    let targets_session_thread = state
        .lock()
        .ok()
        .is_some_and(|session| session.thread_id.as_deref() == Some(thread_id.as_str()));
    if targets_session_thread {
        return Vec::new();
    }
    let (call_id, prompt, status, roster) = {
        let Ok(mut session) = state.lock() else {
            return Vec::new();
        };
        let prompt = activity.agent_path.clone();
        match activity.kind {
            SubagentActivityKind::Started => {
                session
                    .subagent_launch_call_ids
                    .insert(thread_id.clone(), activity.call_id.clone());
                (
                    activity.call_id,
                    prompt,
                    ToolCallStatus::Running,
                    Some(SubagentRosterStatus::Running),
                )
            }
            SubagentActivityKind::Completed => {
                let call_id = session
                    .subagent_launch_call_ids
                    .get(&thread_id)
                    .cloned()
                    .unwrap_or(activity.call_id);
                session.active_child_turns.remove(&thread_id);
                (
                    call_id,
                    prompt,
                    ToolCallStatus::Completed,
                    Some(SubagentRosterStatus::Ended),
                )
            }
            SubagentActivityKind::Interrupted => {
                let call_id = session
                    .subagent_launch_call_ids
                    .get(&thread_id)
                    .cloned()
                    .unwrap_or(activity.call_id);
                session.active_child_turns.remove(&thread_id);
                (
                    call_id,
                    prompt,
                    ToolCallStatus::Canceled,
                    Some(SubagentRosterStatus::Ended),
                )
            }
            SubagentActivityKind::Interacted => (
                String::new(),
                None,
                ToolCallStatus::Completed,
                Some(SubagentRosterStatus::Running),
            ),
        }
    };
    let turn_id = state
        .lock()
        .ok()
        .and_then(|session| session.current_turn_id.clone());
    let mut events = Vec::new();
    if !call_id.is_empty() {
        events.push(AgentStreamEvent::Timeline {
            item: collab_launch_item(call_id, prompt, thread_id.clone(), status),
            turn_id,
            seq: next_seq(),
            timestamp: now_ms(),
        });
    }
    if let Some(roster_status) = roster {
        events.push(subagent_roster_event(thread_id, roster_status));
    }
    events
}

fn build_item_event(
    state: &Arc<Mutex<SessionState>>,
    item: &Value,
    thread_id: Option<&str>,
    is_started: bool,
) -> Vec<AgentStreamEvent> {
    // commandExecution item 下发 cwd：捕获为「最近已知 cwd」，供完成流程解析
    // session 实际执行路径。best-effort，纯文件编辑轮次无 cwd 则不改写。
    update_last_known_cwd(state, item);
    let item_id = item.get("id").and_then(Value::as_str);
    let buffer_key = item_id.map(|item_id| {
        let session_thread_id = state
            .lock()
            .ok()
            .and_then(|session| session.thread_id.clone());
        delta_buffer_key(session_thread_id.as_deref(), thread_id, item_id)
    });
    // 新 item 开始或完成时，先冲出其他 item 未刷完的节流尾巴。
    let mut events = flush_pending_deltas_except(state, buffer_key.as_ref());
    if let Some(activity) = parse_subagent_activity(item) {
        events.extend(events_for_subagent_activity(state, activity));
        return events;
    }

    if !is_started {
        // item/completed 后清掉对应增量缓冲；映射失败也要清，避免残留拖到 turn 结束。
        if let Some(key) = buffer_key.as_ref() {
            events.extend(flush_agent_message_delta(state, key, true));
            events.extend(flush_reasoning_delta(state, key, true));
            if let Ok(mut session) = state.lock() {
                session.agent_message_buffer.remove(key);
                session.agent_message_last_flush_at.remove(key);
                session.agent_message_flushed_len.remove(key);
                session.reasoning_buffer.remove(key);
                session.reasoning_last_flush_at.remove(key);
                session.reasoning_flushed_len.remove(key);
            }
        }
    }

    // item/started 与 item/completed 都映射为同一条 timeline 项；status 由
    // map_thread_item 根据 item 自身字段决定。对于 started 且无 status 的
    // commandExecution，强制标记 running。
    let mut timeline_item = match map_thread_item(item, true) {
        Some(item) => item,
        None => return events,
    };

    if is_started {
        if let AgentTimelineItem::ToolCall { status, .. } = &mut timeline_item {
            // started 事件若无显式 status，标记 running。
            if *status == ToolCallStatus::Completed {
                *status = ToolCallStatus::Running;
            }
        }
    }

    let (turn_id, subagent_id) = state.lock().ok().map_or((None, None), |session| {
        (
            session.current_turn_id.clone(),
            subagent_id_for_thread(session.thread_id.as_deref(), thread_id),
        )
    });
    events.push(AgentStreamEvent::Timeline {
        item: stamp_output_source(timeline_item, subagent_id),
        turn_id,
        seq: next_seq(),
        timestamp: now_ms(),
    });
    events
}

fn flush_agent_message_delta(
    state: &Arc<Mutex<SessionState>>,
    key: &DeltaBufferKey,
    force: bool,
) -> Vec<AgentStreamEvent> {
    let now = Instant::now();
    let (text, turn_id, subagent_id) = {
        let mut state = match state.lock() {
            Ok(state) => state,
            Err(_) => return Vec::new(),
        };
        let Some(text) = state.agent_message_buffer.get(key).cloned() else {
            return Vec::new();
        };
        if text.is_empty() {
            return Vec::new();
        }
        let flushed_len = state
            .agent_message_flushed_len
            .get(key)
            .copied()
            .unwrap_or(0);
        if text.len() == flushed_len {
            return Vec::new();
        }
        let should_flush = force
            || match state.agent_message_last_flush_at.get(key) {
                Some(last_flush) => now.duration_since(*last_flush) >= DELTA_FLUSH_INTERVAL,
                None => true,
            };
        if !should_flush {
            return Vec::new();
        }
        state.agent_message_last_flush_at.insert(key.clone(), now);
        state
            .agent_message_flushed_len
            .insert(key.clone(), text.len());
        (text, state.current_turn_id.clone(), key.subagent_id.clone())
    };
    vec![AgentStreamEvent::Timeline {
        item: stamp_output_source(
            AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some(key.item_id.clone()),
                subagent_id: None,
            },
            subagent_id,
        ),
        turn_id,
        seq: next_seq(),
        timestamp: now_ms(),
    }]
}

fn flush_reasoning_delta(
    state: &Arc<Mutex<SessionState>>,
    key: &DeltaBufferKey,
    force: bool,
) -> Vec<AgentStreamEvent> {
    let now = Instant::now();
    let (text, turn_id, subagent_id) = {
        let mut state = match state.lock() {
            Ok(state) => state,
            Err(_) => return Vec::new(),
        };
        let Some(text) = state.reasoning_buffer.get(key).cloned() else {
            return Vec::new();
        };
        if text.is_empty() {
            return Vec::new();
        }
        let flushed_len = state.reasoning_flushed_len.get(key).copied().unwrap_or(0);
        if text.len() == flushed_len {
            return Vec::new();
        }
        let should_flush = force
            || match state.reasoning_last_flush_at.get(key) {
                Some(last_flush) => now.duration_since(*last_flush) >= DELTA_FLUSH_INTERVAL,
                None => true,
            };
        if !should_flush {
            return Vec::new();
        }
        state.reasoning_last_flush_at.insert(key.clone(), now);
        state.reasoning_flushed_len.insert(key.clone(), text.len());
        (text, state.current_turn_id.clone(), key.subagent_id.clone())
    };
    vec![AgentStreamEvent::Timeline {
        // Codex 的 reasoning 不携带 per-block 计时（仅 Claude 支持），duration_ms 留 None。
        item: stamp_output_source(
            AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms: None,
                subagent_id: None,
            },
            subagent_id,
        ),
        turn_id,
        seq: next_seq(),
        timestamp: now_ms(),
    }]
}

fn flush_all_pending_deltas(state: &Arc<Mutex<SessionState>>) -> Vec<AgentStreamEvent> {
    flush_pending_deltas_except(state, None)
}

fn flush_pending_deltas_except(
    state: &Arc<Mutex<SessionState>>,
    except: Option<&DeltaBufferKey>,
) -> Vec<AgentStreamEvent> {
    let (agent_message_keys, reasoning_keys) = match state.lock() {
        Ok(state) => (
            state
                .agent_message_buffer
                .keys()
                .cloned()
                .collect::<Vec<_>>(),
            state.reasoning_buffer.keys().cloned().collect::<Vec<_>>(),
        ),
        Err(_) => return Vec::new(),
    };
    let mut events = Vec::new();
    for key in agent_message_keys {
        if except == Some(&key) {
            continue;
        }
        events.extend(flush_agent_message_delta(state, &key, true));
    }
    for key in reasoning_keys {
        if except == Some(&key) {
            continue;
        }
        events.extend(flush_reasoning_delta(state, &key, true));
    }
    events
}

/// 注册 codex server→client 审批 request handler。
///
/// codex 通过 `item/commandExecution/requestApproval` /
/// `item/fileChange/requestApproval` / `item/tool/requestUserInput` 请求
/// 用户审批。handler 把请求转成 `PermissionRequested` 事件广播，并挂起
/// 等待前端 `respond_permission` 回调。
fn register_approval_handlers(
    client: &CodexAppServerClient,
    state: Arc<Mutex<SessionState>>,
    config: CodexSessionConfig,
) {
    register_one_approval_handler(
        client,
        "item/commandExecution/requestApproval",
        PermissionKind::Tool,
        state.clone(),
        config.clone(),
        extract_command_approval,
    );
    register_one_approval_handler(
        client,
        "item/fileChange/requestApproval",
        PermissionKind::Tool,
        state.clone(),
        config.clone(),
        extract_file_change_approval,
    );
    register_one_approval_handler(
        client,
        "item/tool/requestUserInput",
        PermissionKind::Question,
        state.clone(),
        config.clone(),
        extract_question_approval,
    );
    // 兼容旧版 codex 方法名。
    register_one_approval_handler(
        client,
        "tool/requestUserInput",
        PermissionKind::Question,
        state,
        config,
        extract_question_approval,
    );
}

fn register_one_approval_handler<F>(
    client: &CodexAppServerClient,
    method: &'static str,
    kind: PermissionKind,
    state: Arc<Mutex<SessionState>>,
    config: CodexSessionConfig,
    extractor: F,
) where
    F: Fn(&Value, PermissionKind) -> Option<(AgentPermissionRequest, ApprovalResponseSink)>
        + Send
        + Sync
        + 'static,
{
    let handler: RequestHandler = Arc::new(move |params| {
        let Some((request, response_sink)) = extractor(&params, kind) else {
            return Ok(Value::Null);
        };

        // 注册 pending permission
        {
            let mut state = state
                .lock()
                .map_err(|_| CodexAppServerError::Protocol("session 锁中毒".into()))?;
            state.pending_permissions.insert(
                request.id.clone(),
                PendingPermission {
                    sender: response_sink.sender.clone(),
                },
            );
        }

        // 广播 PermissionRequested
        config.broadcaster.emit_stream_event(
            config.project_id,
            config.session_id,
            AgentStreamEvent::PermissionRequested {
                request: request.clone(),
            },
        );

        // 阻塞等待用户决策
        let decision = response_sink
            .receiver
            .recv()
            .map_err(|_| CodexAppServerError::Closed("权限决策通道关闭".into()))?;

        // 构造 codex 期望的 response payload
        Ok(permission_response_payload(decision))
    });
    client.transport().set_request_handler(method, handler);
}

/// 审批请求的响应通道。
struct ApprovalResponseSink {
    sender: std::sync::mpsc::Sender<PermissionDecision>,
    receiver: std::sync::mpsc::Receiver<PermissionDecision>,
}

impl ApprovalResponseSink {
    fn new() -> Self {
        let (sender, receiver) = std::sync::mpsc::channel();
        Self { sender, receiver }
    }
}

fn extract_command_approval(
    params: &Value,
    kind: PermissionKind,
) -> Option<(AgentPermissionRequest, ApprovalResponseSink)> {
    let item_id = str_field(params, "itemId")?;
    let request_id = format!("permission-{item_id}");
    let command = str_field(params, "command");
    let title = command
        .as_deref()
        .map(|command| format!("Run command: {command}"))
        .unwrap_or_else(|| "Run command".to_string());
    let description = str_field(params, "reason");
    let sink = ApprovalResponseSink::new();
    let request = AgentPermissionRequest {
        id: request_id,
        turn_id: str_field(params, "turnId"),
        kind,
        title: Some(title),
        description,
        actions: default_permission_actions(),
    };
    Some((request, sink))
}

fn extract_file_change_approval(
    params: &Value,
    kind: PermissionKind,
) -> Option<(AgentPermissionRequest, ApprovalResponseSink)> {
    let item_id = str_field(params, "itemId")?;
    let request_id = format!("permission-{item_id}");
    let description = str_field(params, "reason");
    let sink = ApprovalResponseSink::new();
    let request = AgentPermissionRequest {
        id: request_id,
        turn_id: str_field(params, "turnId"),
        kind,
        title: Some("Apply file changes".into()),
        description,
        actions: default_permission_actions(),
    };
    Some((request, sink))
}

fn extract_question_approval(
    params: &Value,
    kind: PermissionKind,
) -> Option<(AgentPermissionRequest, ApprovalResponseSink)> {
    let item_id = str_field(params, "itemId")
        .or_else(|| str_field(params, "callId"))
        .unwrap_or_else(|| "question".to_string());
    let request_id = format!("permission-{item_id}");
    let header = str_field(params, "header").unwrap_or_else(|| "Question".to_string());
    let question = str_field(params, "question").unwrap_or_default();
    let sink = ApprovalResponseSink::new();
    let request = AgentPermissionRequest {
        id: request_id,
        turn_id: str_field(params, "turnId"),
        kind,
        title: Some(header),
        description: Some(question),
        actions: default_permission_actions(),
    };
    Some((request, sink))
}

fn default_permission_actions() -> Vec<AgentPermissionAction> {
    vec![
        AgentPermissionAction {
            id: "accept".into(),
            label: "Allow".into(),
            behavior: PermissionBehavior::Allow,
        },
        AgentPermissionAction {
            id: "decline".into(),
            label: "Deny".into(),
            behavior: PermissionBehavior::Deny,
        },
    ]
}

fn permission_response_payload(decision: PermissionDecision) -> Value {
    match decision {
        PermissionDecision::Accept => json!({ "decision": "accept" }),
        PermissionDecision::Decline => json!({ "decision": "decline" }),
        PermissionDecision::Cancel => json!({ "decision": "cancel" }),
    }
}

fn next_seq() -> u64 {
    // seq 由 broadcaster 在 emit 时统一分配并写入 envelope；此处 timeline 项
    // 内嵌的 seq 仅作占位（前端以 envelope.seq 为准）。保留 0 表示未指定。
    0
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn str_field(value: &Value, field: &str) -> Option<String> {
    value
        .get(field)
        .and_then(Value::as_str)
        .map(|s| s.to_string())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use serde_json::json;
    use tempfile::tempdir;

    #[test]
    fn codex_mode_round_trips_id() {
        assert_eq!(CodexMode::from_id("auto"), Some(CodexMode::Auto));
        assert_eq!(
            CodexMode::from_id("full-access"),
            Some(CodexMode::FullAccess)
        );
        assert_eq!(CodexMode::from_id("read-only"), Some(CodexMode::ReadOnly));
        assert_eq!(CodexMode::from_id("unknown"), None);
    }

    #[test]
    fn codex_mode_sandbox_policy_label() {
        assert_eq!(CodexMode::Auto.sandbox_policy_label(), "workspace-write");
        assert_eq!(
            CodexMode::FullAccess.sandbox_policy_label(),
            "danger-full-access"
        );
        assert_eq!(CodexMode::ReadOnly.sandbox_policy_label(), "read-only");
    }

    #[test]
    fn permission_response_payload_matches_codex_contract() {
        assert_eq!(
            permission_response_payload(PermissionDecision::Accept),
            json!({ "decision": "accept" })
        );
        assert_eq!(
            permission_response_payload(PermissionDecision::Decline),
            json!({ "decision": "decline" })
        );
        assert_eq!(
            permission_response_payload(PermissionDecision::Cancel),
            json!({ "decision": "cancel" })
        );
    }

    #[test]
    fn extract_command_approval_builds_request() {
        let (request, _sink) = extract_command_approval(
            &json!({
                "itemId": "i1",
                "threadId": "thr_1",
                "turnId": "t1",
                "command": "ls",
                "reason": "list files",
            }),
            PermissionKind::Tool,
        )
        .expect("应解析出审批请求");
        assert_eq!(request.id, "permission-i1");
        assert_eq!(request.title.as_deref(), Some("Run command: ls"));
        assert_eq!(request.description.as_deref(), Some("list files"));
        assert_eq!(request.kind, PermissionKind::Tool);
        assert_eq!(request.actions.len(), 2);
    }

    #[test]
    fn build_events_thread_started_updates_state() {
        let state = Arc::new(Mutex::new(empty_state()));
        let events = build_events(
            &state,
            CodexNotification::ThreadStarted {
                thread_id: "thr_1".into(),
            },
        );
        assert_eq!(events.len(), 1);
        assert_eq!(state.lock().unwrap().thread_id.as_deref(), Some("thr_1"));
    }

    #[test]
    fn build_events_token_usage_updates_latest() {
        let state = Arc::new(Mutex::new(empty_state()));
        let events = build_events(
            &state,
            CodexNotification::TokenUsageUpdated {
                token_usage: json!({
                    "model_context_window": 200_000,
                    "last": { "total_tokens": 500, "inputTokens": 400, "outputTokens": 100 },
                }),
                thread_id: None,
            },
        );
        assert_eq!(events.len(), 1);
        let usage = state.lock().unwrap().latest_usage.clone().unwrap();
        assert_eq!(usage.context_window_max_tokens, Some(200_000));
        assert_eq!(usage.context_window_used_tokens, Some(500));
    }

    #[test]
    fn build_events_ignores_subagent_token_usage() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().unwrap().thread_id = Some("thr_parent".into());

        let parent_events = build_events(
            &state,
            CodexNotification::TokenUsageUpdated {
                token_usage: json!({
                    "model_context_window": 996_147,
                    "last": {
                        "input_tokens": 220_515,
                        "cached_input_tokens": 212_992,
                        "output_tokens": 11,
                        "total_tokens": 220_526,
                    },
                    "total": {
                        "input_tokens": 54_021_094,
                        "cached_input_tokens": 50_056_576,
                        "output_tokens": 54_341,
                    },
                }),
                thread_id: Some("thr_parent".into()),
            },
        );
        assert_eq!(parent_events.len(), 1);
        match &parent_events[0] {
            AgentStreamEvent::UsageUpdated { usage } => {
                assert_eq!(usage.session_token_input, Some(3_964_518));
                assert_eq!(usage.session_token_output, Some(54_341));
                assert_eq!(usage.session_token_cache, Some(50_056_576));
                assert_eq!(usage.context_window_used_tokens, Some(220_526));
            }
            other => panic!("期望 UsageUpdated，实际 {other:?}"),
        }

        let child_events = build_events(
            &state,
            CodexNotification::TokenUsageUpdated {
                token_usage: json!({
                    "model_context_window": 996_147,
                    "last": {
                        "input_tokens": 279_749,
                        "cached_input_tokens": 270_336,
                        "output_tokens": 121,
                        "total_tokens": 279_870,
                    },
                    "total": {
                        "input_tokens": 14_621_316,
                        "cached_input_tokens": 13_646_592,
                        "output_tokens": 69_794,
                    },
                }),
                thread_id: Some("thr_child".into()),
            },
        );
        assert!(
            child_events.is_empty(),
            "子代理 thread/tokenUsage/updated 不得覆盖父 Session Token 消耗"
        );
        let usage = state.lock().unwrap().latest_usage.clone().unwrap();
        assert_eq!(usage.session_token_input, Some(3_964_518));
        assert_eq!(usage.session_token_output, Some(54_341));
        assert_eq!(usage.session_token_cache, Some(50_056_576));
        assert_eq!(usage.context_window_used_tokens, Some(220_526));
    }

    #[test]
    fn build_events_ignores_thread_started_from_other_thread() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().unwrap().thread_id = Some("thr_parent".into());

        let events = build_events(
            &state,
            CodexNotification::ThreadStarted {
                thread_id: "thr_child".into(),
            },
        );

        assert!(events.is_empty());
        assert_eq!(
            state.lock().unwrap().thread_id.as_deref(),
            Some("thr_parent")
        );
    }

    #[test]
    fn build_events_subagent_item_still_writes_timeline() {
        let state = Arc::new(Mutex::new(empty_state()));
        {
            let mut guard = state.lock().unwrap();
            guard.thread_id = Some("thr_parent".into());
            guard.current_turn_id = Some("turn_parent".into());
        }

        let events = build_events(
            &state,
            CodexNotification::ItemStarted {
                item: json!({
                    "id": "c1",
                    "type": "commandExecution",
                    "command": "ls",
                }),
                thread_id: Some("thr_child".into()),
            },
        );

        assert!(matches!(
            events.as_slice(),
            [AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall { .. },
                ..
            }]
        ));
        assert_eq!(
            state.lock().unwrap().current_turn_id.as_deref(),
            Some("turn_parent")
        );
    }

    #[test]
    fn build_events_subagent_message_carries_output_source_and_parent_does_not() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().unwrap().thread_id = Some("thr_parent".into());

        let child = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "m1".into(),
                delta: "子线程正文".into(),
                thread_id: Some("thr_child".into()),
            },
        );
        let child_json = serde_json::to_value(&child[0]).expect("子 thread 事件可序列化");
        assert_eq!(
            child_json["item"]["type"], "assistant_message",
            "子 thread 正文仍是助手消息"
        );
        assert_eq!(
            child_json["item"]["text"], "子线程正文",
            "子 thread 正文按原样进入消息流"
        );
        assert_eq!(
            child_json["item"]["subagentId"], "thr_child",
            "子 thread 正文的输出来源必须写在 timeline 项上"
        );

        let parent = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "m1".into(),
                delta: "主线程正文".into(),
                thread_id: Some("thr_parent".into()),
            },
        );
        let parent_json = serde_json::to_value(&parent[0]).expect("主 thread 事件可序列化");
        assert_eq!(parent_json["item"]["text"], "主线程正文");
        assert!(
            parent_json["item"].get("subagentId").is_none(),
            "主 thread 的项没有输出来源 id"
        );
    }

    #[test]
    fn build_events_subagent_reasoning_and_tool_carry_output_source() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().unwrap().thread_id = Some("thr_parent".into());

        let reasoning = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "子线程在想".into(),
                thread_id: Some("thr_child".into()),
            },
        );
        let reasoning_json = serde_json::to_value(&reasoning[0]).expect("reasoning");
        assert_eq!(reasoning_json["item"]["type"], "reasoning");
        assert_eq!(reasoning_json["item"]["text"], "子线程在想");
        assert_eq!(reasoning_json["item"]["subagentId"], "thr_child");

        let parent_reasoning = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "主线程在想".into(),
                thread_id: Some("thr_parent".into()),
            },
        );
        let parent_reasoning_json =
            serde_json::to_value(&parent_reasoning[0]).expect("parent reasoning");
        assert_eq!(parent_reasoning_json["item"]["text"], "主线程在想");
        assert!(parent_reasoning_json["item"].get("subagentId").is_none());

        let tool = build_events(
            &state,
            CodexNotification::ItemStarted {
                item: json!({
                    "id": "c1",
                    "type": "commandExecution",
                    "command": "ls",
                }),
                thread_id: Some("thr_child".into()),
            },
        );
        let tool_json = serde_json::to_value(&tool[0]).expect("tool");
        assert_eq!(tool_json["item"]["type"], "tool_call");
        assert_eq!(tool_json["item"]["subagentId"], "thr_child");

        let parent_tool = build_events(
            &state,
            CodexNotification::ItemStarted {
                item: json!({
                    "id": "c1",
                    "type": "commandExecution",
                    "command": "pwd",
                }),
                thread_id: Some("thr_parent".into()),
            },
        );
        let parent_tool_json = serde_json::to_value(&parent_tool[0]).expect("parent tool");
        assert_eq!(parent_tool_json["item"]["detail"]["command"], "pwd");
        assert!(parent_tool_json["item"].get("subagentId").is_none());
    }

    #[test]
    fn build_events_subagent_turn_started_does_not_replace_parent_turn() {
        let state = Arc::new(Mutex::new(empty_state()));
        {
            let mut guard = state.lock().unwrap();
            guard.thread_id = Some("thr_parent".into());
            guard.current_turn_id = Some("turn_parent".into());
        }

        let events = build_events(
            &state,
            CodexNotification::TurnStarted {
                turn_id: "turn_child".into(),
                thread_id: Some("thr_child".into()),
            },
        );

        assert!(
            events
                .iter()
                .all(|event| !matches!(event, AgentStreamEvent::TurnStarted { .. })),
            "子代理 turn/started 不得让前端以为新开用户 Turn"
        );
        assert_eq!(
            state.lock().unwrap().current_turn_id.as_deref(),
            Some("turn_parent")
        );
    }

    #[test]
    fn build_events_subagent_turn_completed_does_not_end_parent_turn() {
        let state = Arc::new(Mutex::new(empty_state()));
        {
            let mut guard = state.lock().unwrap();
            guard.thread_id = Some("thr_parent".into());
            guard.current_turn_id = Some("turn_parent".into());
        }

        let events = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("turn_child".into()),
                thread_id: Some("thr_child".into()),
                status: "completed".into(),
                error_message: None,
            },
        );

        assert!(
            events
                .iter()
                .all(|event| !matches!(event, AgentStreamEvent::TurnCompleted { .. })),
            "子代理 turn/completed 不得把父 Turn 置结束"
        );
        assert_eq!(
            state.lock().unwrap().current_turn_id.as_deref(),
            Some("turn_parent")
        );
    }

    #[test]
    fn resolve_turn_interrupt_uses_parent_thread_and_turn() {
        let target = resolve_turn_interrupt(Some("thr_parent"), Some("turn_parent"))
            .expect("应解析出可中断的父 Turn");
        assert_eq!(target, ("thr_parent".into(), "turn_parent".into()));
    }

    #[test]
    fn resolve_turn_interrupt_without_turn_id_is_not_silent_success() {
        let error = resolve_turn_interrupt(Some("thr_parent"), None)
            .expect_err("没有父 Turn id 时不得空成功");
        assert!(
            matches!(error, CodexAppServerError::Protocol(message) if message == NO_INTERRUPTIBLE_TURN)
        );
    }

    #[test]
    fn build_events_turn_completed_clears_current_turn_id() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().unwrap().current_turn_id = Some("t1".into());

        let events = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("t1".into()),
                thread_id: Some("thr_1".into()),
                status: "completed".into(),
                error_message: None,
            },
        );

        assert_eq!(events.len(), 1);
        assert_eq!(state.lock().unwrap().current_turn_id, None);
    }

    #[test]
    fn build_events_agent_message_delta_throttles_and_flushes_final_text() {
        let state = Arc::new(Mutex::new(empty_state()));
        let events1 = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "i1".into(),
                delta: "hel".into(),
                thread_id: None,
            },
        );
        let events2 = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "i1".into(),
                delta: "lo".into(),
                thread_id: None,
            },
        );
        assert_eq!(events1.len(), 1);
        assert_eq!(events2.len(), 0);

        let events3 = flush_agent_message_delta(
            &state,
            &DeltaBufferKey {
                subagent_id: None,
                item_id: "i1".into(),
            },
            true,
        );
        assert_eq!(events3.len(), 1);
        match &events3[0] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => {
                assert_eq!(text, "hello");
            }
            other => panic!("期望 AssistantMessage timeline，实际 {other:?}"),
        }
    }

    #[test]
    fn build_events_turn_completed_flushes_pending_reasoning_before_completion() {
        let state = Arc::new(Mutex::new(empty_state()));
        let events1 = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "先分析".into(),
                thread_id: None,
            },
        );
        let events2 = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "再总结".into(),
                thread_id: None,
            },
        );
        assert_eq!(events1.len(), 1);
        assert_eq!(events2.len(), 0);

        let events3 = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("t1".into()),
                thread_id: Some("thr_1".into()),
                status: "completed".into(),
                error_message: None,
            },
        );

        assert_eq!(events3.len(), 2);
        match &events3[0] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { text, .. },
                ..
            } => {
                assert_eq!(text, "先分析再总结");
            }
            other => panic!("期望 Reasoning timeline，实际 {other:?}"),
        }
        assert!(matches!(
            events3[1],
            AgentStreamEvent::TurnCompleted {
                turn_id: Some(_),
                ..
            }
        ));
    }

    #[test]
    fn build_events_new_agent_message_flushes_stale_reasoning_before_turn_completed() {
        let state = Arc::new(Mutex::new(empty_state()));
        let first = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "Let me look at more files".into(),
                thread_id: None,
            },
        );
        let throttled = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: ": poetry ranking".into(),
                thread_id: None,
            },
        );
        assert_eq!(first.len(), 1);
        assert_eq!(throttled.len(), 0);

        let switched = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "m-final".into(),
                delta: "全部 3 张票已 green".into(),
                thread_id: None,
            },
        );
        assert_eq!(switched.len(), 2);
        match &switched[0] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { text, .. },
                ..
            } => {
                assert_eq!(text, "Let me look at more files: poetry ranking");
            }
            other => panic!("期望先冲出旧 reasoning，实际 {other:?}"),
        }
        match &switched[1] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => {
                assert_eq!(text, "全部 3 张票已 green");
            }
            other => panic!("期望随后输出新 assistant_message，实际 {other:?}"),
        }

        let completed = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("t1".into()),
                thread_id: Some("thr_1".into()),
                status: "completed".into(),
                error_message: None,
            },
        );
        assert_eq!(completed.len(), 1);
        assert!(matches!(
            completed[0],
            AgentStreamEvent::TurnCompleted { .. }
        ));
    }

    #[test]
    fn build_events_item_started_flushes_pending_agent_message() {
        let state = Arc::new(Mutex::new(empty_state()));
        let first = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "m1".into(),
                delta: "接下来".into(),
                thread_id: None,
            },
        );
        let throttled = build_events(
            &state,
            CodexNotification::AgentMessageDelta {
                item_id: "m1".into(),
                delta: "读算法、ADR 和现有排行计算器实现。".into(),
                thread_id: None,
            },
        );
        assert_eq!(first.len(), 1);
        assert_eq!(throttled.len(), 0);

        let started = build_events(
            &state,
            CodexNotification::ItemStarted {
                item: json!({
                    "id": "c1",
                    "type": "commandExecution",
                    "command": "ls",
                }),
                thread_id: None,
            },
        );
        assert_eq!(started.len(), 2);
        match &started[0] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => {
                assert_eq!(text, "接下来读算法、ADR 和现有排行计算器实现。");
            }
            other => panic!("期望 tool 开始前冲出 assistant 尾巴，实际 {other:?}"),
        }
        assert!(matches!(
            started[1],
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall { .. },
                ..
            }
        ));

        let completed = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("t1".into()),
                thread_id: Some("thr_1".into()),
                status: "completed".into(),
                error_message: None,
            },
        );
        assert_eq!(completed.len(), 1);
        assert!(matches!(
            completed[0],
            AgentStreamEvent::TurnCompleted { .. }
        ));
    }

    #[test]
    fn build_events_unmapped_item_completed_clears_reasoning_buffer() {
        let state = Arc::new(Mutex::new(empty_state()));
        let first = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "先分析".into(),
                thread_id: None,
            },
        );
        let throttled = build_events(
            &state,
            CodexNotification::ReasoningDelta {
                item_id: "r1".into(),
                delta: "再总结".into(),
                thread_id: None,
            },
        );
        assert_eq!(first.len(), 1);
        assert_eq!(throttled.len(), 0);

        let completed_item = build_events(
            &state,
            CodexNotification::ItemCompleted {
                item: json!({
                    "id": "r1",
                    "type": "notAMappedItem",
                }),
                thread_id: None,
            },
        );
        assert_eq!(completed_item.len(), 1);
        match &completed_item[0] {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { text, .. },
                ..
            } => {
                assert_eq!(text, "先分析再总结");
            }
            other => panic!("期望映射失败时仍冲出 reasoning，实际 {other:?}"),
        }

        let completed = build_events(
            &state,
            CodexNotification::TurnCompleted {
                turn_id: Some("t1".into()),
                thread_id: Some("thr_1".into()),
                status: "completed".into(),
                error_message: None,
            },
        );
        assert_eq!(completed.len(), 1);
        assert!(matches!(
            completed[0],
            AgentStreamEvent::TurnCompleted { .. }
        ));
    }

    pub(in crate::agent::codex_app_server) fn empty_state() -> SessionState {
        SessionState {
            thread_id: None,
            current_turn_id: None,
            current_mode: CodexMode::Auto,
            model: None,
            effort: None,
            agent_message_buffer: HashMap::new(),
            agent_message_last_flush_at: HashMap::new(),
            agent_message_flushed_len: HashMap::new(),
            reasoning_buffer: HashMap::new(),
            reasoning_last_flush_at: HashMap::new(),
            reasoning_flushed_len: HashMap::new(),
            pending_permissions: HashMap::new(),
            latest_usage: None,
            last_known_cwd: None,
            active_child_turns: HashMap::new(),
            subagent_launch_call_ids: HashMap::new(),
        }
    }

    #[test]
    fn build_turn_input_text_when_no_attachments() {
        let input = build_turn_input("hello".into(), &[]);
        match &input {
            TurnInput::Text(text) => assert_eq!(text, "hello"),
            other => panic!("期望 TurnInput::Text，实际 {other:?}"),
        }
        assert_eq!(
            input.to_json(),
            json!([{ "type": "text", "text": "hello", "text_elements": [] }])
        );
    }

    #[test]
    fn build_turn_input_blocks_with_attachment_paths() {
        use crate::types::agent_session::AgentAttachmentKind;
        let attachments = vec![
            AgentMessageAttachment {
                path: "/data/a.png".into(),
                display_name: "a.png".into(),
                kind: AgentAttachmentKind::Image,
            },
            AgentMessageAttachment {
                path: "/data/b.pdf".into(),
                display_name: "b.pdf".into(),
                kind: AgentAttachmentKind::Pdf,
            },
        ];
        let input = build_turn_input("请看附件".into(), &attachments);
        let blocks = match &input {
            TurnInput::Blocks(blocks) => blocks,
            other => panic!("期望 TurnInput::Blocks，实际 {other:?}"),
        };
        assert_eq!(blocks.len(), 3);
        assert_eq!(
            blocks[0],
            json!({ "type": "text", "text": "请看附件", "text_elements": [] })
        );
        assert_eq!(
            blocks[1],
            json!({ "type": "localImage", "path": "/data/a.png", "detail": "high" })
        );
        assert_eq!(
            blocks[2],
            json!({ "type": "text", "text": "[附件] b.pdf: /data/b.pdf", "text_elements": [] })
        );
        assert_eq!(input.to_json(), Value::Array(blocks.to_vec()));
    }

    #[test]
    fn steer_rejection_missing_turn_is_distinct_from_unknown_method() {
        assert!(steer_rejection_is_missing_turn("no active turn"));
        assert!(steer_rejection_is_missing_turn("Turn not found"));
        assert!(!steer_rejection_is_missing_turn(
            "method turn/steer not found"
        ));
        assert!(!steer_rejection_is_missing_turn("no turn/steer method"));
        assert_eq!(NO_STEERABLE_TURN, "没有可插入的 Turn");
    }

    #[test]
    fn list_models_with_command_reads_models_without_session_handle() {
        let temp_dir = tempdir().expect("temp dir");
        let script_path = temp_dir.path().join("mock-codex.sh");
        fs::write(
            &script_path,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"serverInfo":{"name":"mock"}}}\n' "$id"
      ;;
    *'"method":"initialized"'*)
      ;;
    *'"method":"model/list"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"data":[{"id":"gpt-5","displayName":"GPT-5","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"},{"reasoningEffort":"high"},{"reasoningEffort":"xhigh"}]}]}}\n' "$id"
      ;;
  esac
done
"#,
        )
        .expect("write mock script");
        let mut permissions = fs::metadata(&script_path).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("chmod");

        let models =
            list_models_with_command(script_path.to_str().expect("utf-8"), None).expect("models");

        assert_eq!(
            models,
            vec![AgentModel {
                model_id: "gpt-5".into(),
                wire_model: None,
                display_name: Some("GPT-5".into()),
                is_default: Some(true),
                default_reasoning_effort: None,
                supported_reasoning_efforts: vec![
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                    "xhigh".into(),
                ],
                supports_reasoning_effort: None,
                cost_tier: None,
            }]
        );
    }

    fn mock_codex_binary(temp_dir: &tempfile::TempDir) -> String {
        let script_path = temp_dir.path().join("mock-codex.sh");
        fs::write(
            &script_path,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"serverInfo":{"name":"mock"}}}\n' "$id"
      ;;
    *'"method":"initialized"'*)
      ;;
    *'"method":"thread/start"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"thread":{"id":"thr-test"}}}\n' "$id"
      ;;
  esac
done
"#,
        )
        .expect("write mock script");
        let mut permissions = fs::metadata(&script_path).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("chmod");
        script_path
            .to_str()
            .expect("script path should be valid utf-8")
            .to_string()
    }

    fn test_handle_with_config_home(
        binary: &str,
        config_home: std::path::PathBuf,
    ) -> CodexSessionHandle {
        CodexSessionHandle::start(CodexSessionConfig {
            project_id: 1,
            session_id: 1,
            binary: binary.into(),
            cwd: "/tmp".into(),
            mode: CodexMode::FullAccess,
            broadcaster: AgentEventBroadcaster::new(),
            resume_thread_id: None,
            model: None,
            effort: None,
            config_home: Some(config_home),
            spawn_overrides: ProviderSpawnOverrides::default(),
        })
        .expect("start mock codex handle")
    }

    #[test]
    fn set_model_persists_to_config_home() {
        let temp_dir = tempdir().expect("temp dir");
        let home = tempdir().expect("config home");
        let binary = mock_codex_binary(&temp_dir);
        let handle = test_handle_with_config_home(&binary, home.path().to_path_buf());
        CodexSessionHandle::set_model(&handle, "gpt-5.5".into()).expect("set model");
        assert_eq!(
            crate::agent::codex_config::read_model_from_codex_home(home.path()).as_deref(),
            Some("gpt-5.5")
        );
        handle.shutdown();
    }

    #[test]
    fn set_effort_persists_to_config_home() {
        let temp_dir = tempdir().expect("temp dir");
        let home = tempdir().expect("config home");
        let binary = mock_codex_binary(&temp_dir);
        let handle = test_handle_with_config_home(&binary, home.path().to_path_buf());
        CodexSessionHandle::set_effort(&handle, Some("high".into())).expect("set effort");
        assert_eq!(
            crate::agent::codex_config::read_reasoning_effort_from_codex_home(home.path())
                .as_deref(),
            Some("high")
        );
        handle.shutdown();
    }
}

#[cfg(test)]
#[path = "session_subagent_roster_tests.rs"]
mod session_subagent_roster_tests;
