//! Antigravity ACP 结构化协议层（`agy acp`，JSON-RPC 2.0 over stdio）。
//!
//! 分层职责：
//! - `argv`：启动参数（`acp` + 可选 `--dangerously-skip-permissions`）与命令快照
//! - `transport`：长驻子进程生命周期、JSON-RPC 请求/通知/反向请求写回与异常退出唤醒
//! - `prompt`：`initialize` 图片能力判定与多模态 `session/prompt` 内容块构造
//! - `usage`：本轮 Token 三分量与 `usage_update` 上下文窗口占用归一
//! - `catalog`：`configOptions` / `models` / `modes` 解析与增量更新
//! - `tool_detail`：`tool_call` / `tool_call_update` 输入输出合并与工具详情映射
//! - `event_mapper`：`session/update` 通知流与 `session/prompt` 结果归一
//! - `pending_question`：主会话 `ask_question` 待答跟踪；带图片发送前先撤销该问题
//! - `transient_retry`：主会话瞬时错误识别、可中断退避协调与单轮内自动续跑
//! - `detached_continuation`：无在途 RPC 续跑与退避自恢复交接的状态跟踪与整树收口
//! - `idle_turn_reconcile`：残留后台任务导致根会话空闲滞留时的静默自愈收口
//! - `subagent_discovery`：子智能体发现与名称解析
//! - `summaries_db_cache`：`conversation_summaries.db` 只读连接复用与文件签名缓存
//! - `transcript_tail`：`transcript.jsonl` 有界倒序扩块尾读共享 helper
//! - `session_permission`：ACP 权限请求挂起与决策写回
//! - `session_startup`：启动握手、空目录 `Unknown model ID` 重启自愈与兜底退避
//! - `session`：长驻 `agy acp` 会话句柄与 `AgentSessionHandle` 实现

pub mod argv;
pub mod catalog;
mod detached_continuation;
mod effort_guard;
pub mod event_mapper;
mod idle_turn_reconcile;
mod pending_question;
pub mod prompt;
pub mod session;
mod session_control;
mod session_emitter;
mod session_permission;
mod session_runtime;
mod session_startup;
pub mod subagent_discovery;
mod subagent_role_cache;
mod subagent_watcher;
pub(crate) mod summaries_db_cache;
pub mod tool_detail;
pub(crate) mod transcript_tail;
mod transcript_usage;
mod transient_retry;
pub mod transport;
pub mod usage;

pub use argv::{
    build_antigravity_acp_args, build_antigravity_structured_command_snapshot,
    ANTIGRAVITY_ACP_SUBCOMMAND, ANTIGRAVITY_DANGEROUS_FLAG, ANTIGRAVITY_FALLBACK_BINARY,
};
pub use catalog::{
    default_antigravity_modes, is_supported_antigravity_mode, parse_models_from_payload,
    parse_modes_from_payload, parse_session_catalog, AntigravityCatalog,
};
pub use event_mapper::{AntigravityStreamMapper, METHOD_SESSION_UPDATE};
pub use prompt::{build_prompt_blocks, declares_image_input};
pub use session::{AntigravitySessionConfig, AntigravitySessionHandle};
pub use tool_detail::{
    location_paths, map_antigravity_tool_detail, map_antigravity_tool_detail_with_name,
    merge_raw_input_and_args, merge_tool_input, merge_tool_output, tool_output_text,
};
pub use transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, ExitHandler, NotificationHandler,
    PendingRpcResponse, ServerRequestHandler, CLIENT_INITIATED_CLOSE_REASON,
    JSONRPC_INTERNAL_ERROR, JSONRPC_METHOD_NOT_FOUND,
};
pub use usage::{
    session_usage_from_value, usage_from_prompt_result, usage_from_tree_snapshot,
    usage_from_window_update, AntigravityUsageTracker,
};

#[cfg(test)]
mod session_test_support;

#[cfg(test)]
mod session_tests;

#[cfg(test)]
mod session_resume_tests;

#[cfg(test)]
mod session_permission_tests;

#[cfg(test)]
mod session_cancel_tests;

#[cfg(test)]
mod session_control_tests;

#[cfg(test)]
mod session_image_tests;

#[cfg(test)]
mod session_question_tests;

#[cfg(test)]
mod session_subagent_test_support;

#[cfg(test)]
mod session_subagent_tests;

#[cfg(test)]
mod session_subagent_lifecycle_tests;

#[cfg(test)]
mod session_steer_tests;

#[cfg(test)]
mod session_steer_attachments_tests;

#[cfg(test)]
mod session_skill_prompt_tests;

#[cfg(test)]
mod session_retry_tests;

#[cfg(test)]
mod session_retry_edge_tests;

#[cfg(test)]
mod session_detached_continuation_tests;

#[cfg(test)]
mod session_detached_tool_wake_tests;

#[cfg(test)]
mod session_detached_retry_tests;

#[cfg(test)]
mod session_throttle_tests;

#[cfg(test)]
mod session_throttle_edge_tests;

#[cfg(test)]
mod session_idle_reconcile_tests;

#[cfg(test)]
mod session_idle_reconcile_guards_tests;

#[cfg(test)]
mod subagent_watcher_backoff_tests;

#[cfg(test)]
mod subagent_role_cache_tests;

#[cfg(test)]
mod transcript_usage_terminal_tests;

#[cfg(test)]
mod session_hibernation_tests;

#[cfg(test)]
mod effort_guard_tests;
