//! 结构化 Agent Session 构造侧 seam。
//!
//! 消费侧已有 `AgentSessionHandle`；本模块补齐构造：协议中立启动请求经
//! `AgentSessionProviderFactory` 产出 `StartedSession`（handle + thread_id
//! 回填声明）。生产用 `DefaultAgentSessionProviderFactory`；单测注入 fake，
//! 不启真实 codex/claude 进程。
//!
//! 见 ADR-0011。

use std::path::PathBuf;
use std::sync::Arc;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::antigravity_streaming::session::resume_session_id_from as antigravity_resume_session_id_from;
use crate::agent::antigravity_streaming::{AntigravitySessionConfig, AntigravitySessionHandle};
use crate::agent::claude_streaming::{ClaudeSessionConfig, ClaudeSessionHandle};
use crate::agent::codex_app_server::session::CodexMode;
use crate::agent::codex_app_server::{CodexSessionConfig, CodexSessionHandle};
use crate::agent::deepseek_streaming::session::resume_session_id_from;
use crate::agent::deepseek_streaming::{DeepSeekSessionConfig, DeepSeekSessionHandle};
use crate::agent::grok_streaming::{GrokSessionConfig, GrokSessionHandle};
use crate::agent::opencode_streaming::{OpenCodeSessionConfig, OpenCodeSessionHandle};
use crate::agent::provider_spawn::{ensure_managed_session_env, ProviderSpawnOverrides};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_profile::AgentType;

/// 启动后如何把 provider thread/session id 写回 DB。
///
/// service 只按本声明写库，不再按 `agent_type` 硬分支 thread_id 规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadIdBackfill {
    /// 启动结果必须立刻带回 thread_id，service 同步写库；缺失视为启动失败。
    Required,
    /// 有 thread_id 时写库；没有则跳过（例如 Claude 新建会话待流事件回填）。
    WhenPresent,
    /// 不从启动结果写库（完全 defer 到 stream 事件）。
    DeferToStream,
}

/// 协议中立的结构化会话启动请求。
///
/// 调用方（service）只填中立字段；不得 import 具体 Config/Mode/Handle。
#[derive(Clone)]
pub struct AgentSessionStartRequest {
    pub agent_type: AgentType,
    pub project_id: i64,
    pub session_id: i64,
    /// provider 可执行路径（可带已拼装参数的命令行前缀）。
    pub binary: String,
    pub cwd: String,
    /// 协作模式 id 字符串（如 `auto` / `full-access` / profile 别名）；Claude 忽略。
    pub mode_id: Option<String>,
    /// profile.dangerous：mode_id 无法识别时是否回退 FullAccess（仅 Codex）。
    pub dangerous: bool,
    pub model: Option<String>,
    /// reasoning effort；Claude 忽略。
    pub effort: Option<String>,
    /// 续接已有 provider thread/session id；None 表示新建。
    pub resume_thread_id: Option<String>,
    pub broadcaster: AgentEventBroadcaster,
    /// RedWhisk home / config 根路径，供后续 adapter 配置持久化（票 04）。
    pub config_home: Option<PathBuf>,
    pub spawn_overrides: ProviderSpawnOverrides,
}

/// factory 启动成功后的产物。
pub struct StartedSession {
    pub handle: Arc<dyn AgentSessionHandle>,
    pub thread_id: Option<String>,
    pub backfill: ThreadIdBackfill,
}

/// 可注入的 provider 构造 seam。
pub trait AgentSessionProviderFactory: Send + Sync {
    fn start(&self, request: AgentSessionStartRequest)
        -> Result<StartedSession, AgentSessionError>;
}

pub fn prepare_managed_start_request(
    mut request: AgentSessionStartRequest,
) -> AgentSessionStartRequest {
    ensure_managed_session_env(&mut request.spawn_overrides);
    request
}

/// 生产默认 factory：内部分发 Codex / Claude，解析 mode_id 等私有细节。
#[derive(Debug, Default, Clone, Copy)]
pub struct DefaultAgentSessionProviderFactory;

impl AgentSessionProviderFactory for DefaultAgentSessionProviderFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        let request = prepare_managed_start_request(request);
        let plan = plan_provider_start(&request)?;
        match plan {
            ProviderStartPlan::Codex { mode, backfill } => {
                start_codex_session(request, mode, backfill)
            }
            ProviderStartPlan::Claude { backfill } => start_claude_session(request, backfill),
            ProviderStartPlan::OpenCode { backfill } => start_opencode_session(request, backfill),
            ProviderStartPlan::Grok { backfill } => start_grok_session(request, backfill),
            ProviderStartPlan::DeepSeek { backfill } => start_deepseek_session(request, backfill),
            ProviderStartPlan::Antigravity { backfill } => {
                start_antigravity_session(request, backfill)
            }
        }
    }
}

/// 规范化后的 provider 启动计划（纯函数，可单测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderStartPlan {
    Codex {
        mode: PlannedCodexMode,
        backfill: ThreadIdBackfill,
    },
    Claude {
        backfill: ThreadIdBackfill,
    },
    OpenCode {
        backfill: ThreadIdBackfill,
    },
    Grok {
        backfill: ThreadIdBackfill,
    },
    DeepSeek {
        backfill: ThreadIdBackfill,
    },
    Antigravity {
        backfill: ThreadIdBackfill,
    },
}

/// 协议中立的 Codex mode 标识（测试不依赖 adapter 类型也可断言）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlannedCodexMode {
    Auto,
    FullAccess,
    ReadOnly,
}

impl PlannedCodexMode {
    fn to_codex_mode(self) -> CodexMode {
        match self {
            PlannedCodexMode::Auto => CodexMode::Auto,
            PlannedCodexMode::FullAccess => CodexMode::FullAccess,
            PlannedCodexMode::ReadOnly => CodexMode::ReadOnly,
        }
    }
}

const CODEX_DEFAULT_MODE_ID: &str = "full-access";

/// 解析请求并产出路由 / mode / 回填声明；非法 mode 在此失败。
pub fn plan_provider_start(
    request: &AgentSessionStartRequest,
) -> Result<ProviderStartPlan, AgentSessionError> {
    match request.agent_type {
        AgentType::Codex => {
            let mode = resolve_codex_mode(request.mode_id.as_deref(), request.dangerous)?;
            // Codex 新建与 resume 均在 start 后同步拿到 thread_id。
            Ok(ProviderStartPlan::Codex {
                mode,
                backfill: ThreadIdBackfill::Required,
            })
        }
        AgentType::Claude => {
            // 新建：session_id 由首轮流事件异步产生 → DeferToStream；
            // resume：请求已带 thread_id，handle 会持有它 → WhenPresent。
            let backfill = if request.resume_thread_id.is_some() {
                ThreadIdBackfill::WhenPresent
            } else {
                ThreadIdBackfill::DeferToStream
            };
            Ok(ProviderStartPlan::Claude { backfill })
        }
        AgentType::OpenCode => {
            // 与 Claude 同构：新建 defer 到首事件；resume 时 WhenPresent。
            let backfill = if request.resume_thread_id.is_some() {
                ThreadIdBackfill::WhenPresent
            } else {
                ThreadIdBackfill::DeferToStream
            };
            Ok(ProviderStartPlan::OpenCode { backfill })
        }
        AgentType::Grok => {
            // 与 Claude / OpenCode 同构：新建 defer 到 ThreadStarted 事件；
            // resume 时 handle 已持有 sessionId → WhenPresent。
            let backfill = if request.resume_thread_id.is_some() {
                ThreadIdBackfill::WhenPresent
            } else {
                ThreadIdBackfill::DeferToStream
            };
            Ok(ProviderStartPlan::Grok { backfill })
        }
        AgentType::DeepSeek => Ok(ProviderStartPlan::DeepSeek {
            // 新建仍等 ThreadStarted 回流 provider_session_id。
            // 续接时 handle 已持有原标识，启动结果可直接回填。
            backfill: if resume_session_id_from(request.resume_thread_id.as_deref()).is_some() {
                ThreadIdBackfill::WhenPresent
            } else {
                ThreadIdBackfill::DeferToStream
            },
        }),
        AgentType::Antigravity => Ok(ProviderStartPlan::Antigravity {
            // 新建由 ThreadStarted 回流 provider_session_id；
            // 续接时 handle 已持有原 sessionId，启动结果可直接回填。
            backfill: if antigravity_resume_session_id_from(request.resume_thread_id.as_deref())
                .is_some()
            {
                ThreadIdBackfill::WhenPresent
            } else {
                ThreadIdBackfill::DeferToStream
            },
        }),
    }
}

/// 解析 Codex mode 字符串（含 profile 别名）；调用方无需 import `CodexMode`。
pub fn resolve_codex_mode(
    mode_id: Option<&str>,
    dangerous: bool,
) -> Result<PlannedCodexMode, AgentSessionError> {
    let raw = mode_id.unwrap_or(CODEX_DEFAULT_MODE_ID);
    let normalized = raw.trim();

    if let Some(mode) = planned_codex_mode_from_id(normalized) {
        return Ok(mode);
    }

    match normalized {
        "" | "default" => Ok(PlannedCodexMode::FullAccess),
        "auto" => Ok(PlannedCodexMode::Auto),
        "full-auto" | "danger-full-access" | "dangerous" => Ok(PlannedCodexMode::FullAccess),
        "read_only" => Ok(PlannedCodexMode::ReadOnly),
        _ if dangerous => Ok(PlannedCodexMode::FullAccess),
        _ => Err(AgentSessionError::UnsupportedMode(normalized.to_string())),
    }
}

fn planned_codex_mode_from_id(id: &str) -> Option<PlannedCodexMode> {
    match id {
        "auto" => Some(PlannedCodexMode::Auto),
        "full-access" => Some(PlannedCodexMode::FullAccess),
        "read-only" => Some(PlannedCodexMode::ReadOnly),
        _ => None,
    }
}

fn start_codex_session(
    request: AgentSessionStartRequest,
    mode: PlannedCodexMode,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let config = CodexSessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        mode: mode.to_codex_mode(),
        broadcaster: request.broadcaster,
        resume_thread_id: request.resume_thread_id,
        model: request.model,
        effort: request.effort,
        config_home: request.config_home,
        spawn_overrides: request.spawn_overrides,
    };

    let handle = CodexSessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

fn start_claude_session(
    request: AgentSessionStartRequest,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let config = ClaudeSessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        model: request.model,
        broadcaster: request.broadcaster,
        resume_session_id: request.resume_thread_id,
        config_home: request.config_home,
        spawn_overrides: request.spawn_overrides,
    };
    let _ = request.effort;
    let _ = request.mode_id;
    let _ = request.dangerous;

    let handle = ClaudeSessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

fn start_opencode_session(
    request: AgentSessionStartRequest,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let config = OpenCodeSessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        model: request.model,
        dangerous: request.dangerous,
        mode_id: request.mode_id,
        broadcaster: request.broadcaster,
        resume_session_id: request.resume_thread_id,
        spawn_overrides: request.spawn_overrides,
    };
    let _ = request.effort;
    let _ = request.config_home;

    let handle = OpenCodeSessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

fn start_grok_session(
    request: AgentSessionStartRequest,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let config = GrokSessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        model: request.model,
        dangerous: request.dangerous,
        mode_id: request.mode_id,
        broadcaster: request.broadcaster,
        #[cfg(test)]
        event_log: std::sync::Arc::new(std::sync::Mutex::new(Vec::new())),
        resume_session_id: request.resume_thread_id,
        spawn_overrides: request.spawn_overrides,
    };
    let _ = request.effort;
    let _ = request.config_home;

    let handle = GrokSessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

fn start_deepseek_session(
    request: AgentSessionStartRequest,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let _ = request.model;
    let _ = request.effort;
    let _ = request.config_home;
    let config = DeepSeekSessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        dangerous: request.dangerous,
        mode_id: request.mode_id,
        resume_session_id: request.resume_thread_id,
        broadcaster: request.broadcaster,
        spawn_overrides: request.spawn_overrides,
        #[cfg(test)]
        event_log: std::sync::Arc::new(std::sync::Mutex::new(Vec::new())),
    };
    let handle = DeepSeekSessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

fn start_antigravity_session(
    request: AgentSessionStartRequest,
    backfill: ThreadIdBackfill,
) -> Result<StartedSession, AgentSessionError> {
    let config = AntigravitySessionConfig {
        project_id: request.project_id,
        session_id: request.session_id,
        binary: request.binary,
        cwd: request.cwd,
        dangerous: request.dangerous,
        mode_id: request.mode_id,
        model: request.model,
        effort: request.effort,
        resume_session_id: request.resume_thread_id,
        config_home: request.config_home,
        broadcaster: request.broadcaster,
        spawn_overrides: request.spawn_overrides,
        #[cfg(test)]
        event_log: std::sync::Arc::new(std::sync::Mutex::new(Vec::new())),
        #[cfg(test)]
        subagent_poll_interval_ms: None,
        #[cfg(test)]
        transient_retry_delays_ms: None,
        #[cfg(test)]
        detached_quiet_window_ms: None,
        #[cfg(test)]
        stalled_bg_idle_quiet_window_ms: None,
        #[cfg(test)]
        startup_model_respawn_delays_ms: None,
        #[cfg(test)]
        startup_model_fallback_delays_ms: None,
    };
    let handle = AntigravitySessionHandle::start(config).map_err(AgentSessionError::from)?;
    let thread_id = handle.thread_id();
    Ok(StartedSession {
        handle: Arc::new(handle),
        thread_id,
        backfill,
    })
}

#[cfg(test)]
#[path = "provider_factory_tests.rs"]
mod tests;
