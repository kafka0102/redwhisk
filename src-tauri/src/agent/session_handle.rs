//! Agent session 句柄的统一 trait 契约。
//!
//! 当前仅 Codex 有实现（`CodexSessionHandle`），但本 trait 为后续接入
//! Claude / 其他 agent 预留接缝：所有结构化会话命令通过 `Arc<dyn
//! AgentSessionHandle>` 调用，不直接依赖具体实现类型。
//!
//! 设计原则：
//! - trait 方法只用协议无关类型（`AgentModel` / `AgentMode` /
//!   `AgentTimelineItem` / `AgentPermissionDecision`），不泄露 codex
//!   app-server 的内部类型（如 `CodexMode` / `CodexAppServerError`）。
//! - `set_mode` 接收字符串 mode_id，由实现内部解析为各自的 mode 预设，
//!   避免命令层耦合具体 agent 的 mode 枚举。

pub use crate::agent::session_hibernation::HibernatedRuntimeSnapshot;
pub use crate::agent::skill_prompt::ResolvedSkillMention;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_slash_command::AgentSlashCommand;

/// Extra dispatch context resolved at send/steer time (explicit `$skill` mentions, etc.).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentMessageDispatchContext {
    pub resolved_skills: Vec<ResolvedSkillMention>,
}

/// 结构化 agent session 调用过程中的归一化错误。
///
/// 各实现（codex / 未来 claude 等）的内部错误类型通过 `From` 转入本枚举，
/// 命令层统一用 `agent_session_error_to_command_error` 映射到 `CommandError`。
#[derive(Debug, thiserror::Error)]
pub enum AgentSessionError {
    /// agent 进程未运行 / 通道已关闭。
    #[error("agent 会话未运行：{0}")]
    NotRunning(String),
    /// agent 协议层错误（超时、序列化、非法响应等）。
    #[error("agent 会话协议错误：{0}")]
    Protocol(String),
    /// 不支持的协作模式 id（实现无法解析）。
    #[error("不支持的协作模式：{0}")]
    UnsupportedMode(String),
    /// 其他 agent 实现特定的错误。
    #[error("agent 会话调用失败：{0}")]
    Other(String),
    /// 当前没有可中断的用户 Turn。
    #[error("没有可中断的 Turn")]
    NoInterruptibleTurn,
    /// 当前没有可插入的用户 Turn。调用方应改为新开一轮。
    #[error("没有可插入的 Turn")]
    NoSteerableTurn,
    /// 插入被协议拒绝。调用方应退回排队追问。
    #[error("Turn 插入失败：{0}")]
    SteerRejected(String),
}

impl From<crate::agent::codex_app_server::transport::CodexAppServerError> for AgentSessionError {
    fn from(error: crate::agent::codex_app_server::transport::CodexAppServerError) -> Self {
        use crate::agent::codex_app_server::transport::CodexAppServerError;
        match error {
            CodexAppServerError::BinaryNotFound(_)
            | CodexAppServerError::SpawnFailed(_)
            | CodexAppServerError::Closed(_) => AgentSessionError::NotRunning(error.to_string()),
            CodexAppServerError::RequestTimeout { .. }
            | CodexAppServerError::ServerError { .. }
            | CodexAppServerError::Protocol(_)
            | CodexAppServerError::Serialize(_)
            | CodexAppServerError::Io(_) => AgentSessionError::Protocol(error.to_string()),
        }
    }
}

/// 结构化 agent session 句柄的统一接口。
///
/// 实现者持有与 agent 进程的连接，负责消息收发、权限审批、模式切换、
/// 模型与用量查询、历史回放。所有方法对已关闭的会话应返回
/// `AgentSessionError::NotRunning`。
pub trait AgentSessionHandle: Send + Sync {
    /// 发送用户消息，发起新一轮 turn。
    ///
    /// `attachments` 为协议中立的附件列表（落盘路径 + 展示名 + 种类）；
    /// 空切片表示纯文本消息。具体 agent 实现负责把附件编码进各自协议
    /// 的输入块（Codex → `localImage`/文本路径；Claude → base64 image 块）。
    fn send_message(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError>;

    /// 发送用户消息并携带解析后的 `$skill` 上下文。默认委托 `send_message`。
    fn send_message_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        let _ = context;
        self.send_message(text, attachments)
    }

    /// 把用户消息插入正在运行的 Turn。
    ///
    /// 默认不支持：返回 `NoSteerableTurn`，调用方改为新开一轮。
    /// Codex、Antigravity 与 Grok 在有活跃用户 Turn 时真正插入；没有可插入的 Turn
    /// 时同样返回 `NoSteerableTurn`。方法不存在或其它协议错误返回 `SteerRejected`。
    fn steer_turn(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        let _ = (text, attachments);
        Err(AgentSessionError::NoSteerableTurn)
    }

    /// 插入运行中 Turn 并携带解析后的 `$skill` 上下文。默认委托 `steer_turn`。
    fn steer_turn_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        context: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        let _ = context;
        self.steer_turn(text, attachments)
    }

    /// 中断当前用户 Turn。
    ///
    /// 没有可中断的 Turn 时不得 `Ok(())` 空成功并让 UI 继续思考。
    fn cancel_turn(&self) -> Result<(), AgentSessionError>;

    /// 回复一个挂起的权限请求。
    fn respond_permission(
        &self,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError>;

    /// 切换模型。
    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError>;

    /// 切换 reasoning effort（Think 模式）；`None` 表示未指定。
    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError>;

    /// 切换协作模式。`mode_id` 为字符串（如 `auto` / `full-access` /
    /// `read-only`），由实现内部解析为各自预设；无法解析时返回
    /// `AgentSessionError::UnsupportedMode`。
    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError>;

    /// 列出可用模型（可能执行磁盘读取或派生子进程；热路径列表投影禁止调用，须改用 `cached_models()`）。
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError>;

    /// 仅返回句柄已缓存在内存中的模型目录，严禁磁盘读取或派生子进程；未实现内存缓存的句柄返回 `None`。
    fn cached_models(&self) -> Option<Vec<AgentModel>> {
        None
    }

    /// 列出可用协作模式。无错误路径（实现保证返回至少默认模式）。
    fn list_modes(&self) -> Vec<AgentMode>;

    /// 读取 thread 历史，映射为 timeline items，供前端首次进入回放。
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError>;

    /// 关闭会话：断开传输、注销广播游标。调用后句柄不再可用。
    fn shutdown(&self);

    /// 当前 thread 标识（codex threadId 等）；尚未建立时返回 `None`。
    fn thread_id(&self) -> Option<String>;

    /// 最近已知 cwd（结构化 session 来自最近 shell 命令所在目录，best-effort）。
    ///
    /// PTY session 无法上报 cwd，默认返回 `None`，调用方回退到启动快照。
    /// 完成流程据此识别运行中漂移到新 worktree 的情况。
    fn last_known_cwd(&self) -> Option<String> {
        None
    }

    /// 当前会话最新可用斜杠命令（ACP `available_commands_update` / Claude `system/init` / Codex 静态）。
    fn available_slash_commands(&self) -> Vec<AgentSlashCommand> {
        Vec::new()
    }

    /// 句柄底层进程/传输通道是否仍存活（常驻型 Provider 覆写检查传输态）。
    fn is_alive(&self) -> bool {
        true
    }

    /// 句柄是否持有长驻子进程（仅常驻型 Provider 覆写为 `true`）。
    fn has_resident_process(&self) -> bool {
        false
    }

    /// 句柄当前是否满足纯内存透明休眠的空闲判定（默认不休眠）。
    fn is_idle_for_hibernation(&self) -> bool {
        false
    }

    /// 采集休眠前需要保留的运行时覆盖态快照。
    fn hibernation_snapshot(&self) -> HibernatedRuntimeSnapshot {
        HibernatedRuntimeSnapshot::default()
    }

    /// Current number of pending permission requests held by this session handle.
    fn pending_permission_count(&self) -> usize {
        0
    }
}
