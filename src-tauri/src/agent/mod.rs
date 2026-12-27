pub mod acp_commands;
pub(crate) mod acp_permission;
pub(crate) mod acp_session_flush;
pub mod acp_text_accumulator;
pub mod agent_event_broadcaster;
pub mod antigravity_config;
pub mod antigravity_model_catalog;
pub mod antigravity_streaming;
pub mod archive_log_read;
pub mod broadcaster_control_events;
pub mod broadcaster_lifecycle;
pub(crate) mod broadcaster_persistence;
pub(crate) mod broadcaster_text_delta;
pub(crate) mod broadcaster_throttle_timer;
pub(crate) mod broadcaster_turn_grace;
pub(crate) mod child_process_reaper;
pub mod claude_config;
pub mod claude_streaming;
pub mod codex_app_server;
pub mod codex_config;
pub mod codex_model_catalog;
pub mod command_detector;
pub(crate) mod command_lookup_process;
pub mod command_verifier;
pub mod deepseek_streaming;
pub mod grok_config;
pub mod grok_model_catalog;
pub mod grok_streaming;
pub mod latest_output_writer;
pub mod opencode_config;
pub mod opencode_streaming;
pub mod provider_descriptor;
pub mod provider_factory;
pub(crate) mod provider_spawn;
pub(crate) mod pty_cwd;
pub(crate) mod pty_exit_diagnostic;
pub(crate) mod pty_keepalive;
pub mod pty_osc_color_reply;
pub(crate) mod pty_restore_buffer;
pub mod pty_session_manager;
pub mod pty_title_writer;
pub(crate) mod reasoning_duration;
pub mod session_handle;
pub mod session_hibernation;
pub(crate) mod session_log_coalesce;
pub(crate) mod session_log_handle;
pub(crate) mod session_log_trim;
pub mod session_registry;
pub mod session_title;
pub(crate) mod session_title_persist;
pub(crate) mod session_token_usage;
pub mod skill_prompt;
pub mod slash_commands;
pub(crate) mod stream_delta_throttle;
pub(crate) mod stream_flush_scheduler;
pub mod terminal_log_tail;
#[cfg(test)]
pub(crate) mod test_support;

pub use provider_descriptor::{
    descriptor_for, plan_tui_initial_prompt, AgentProviderDescriptor, ClaudeDescriptor,
    CodexDescriptor, OpenCodeDescriptor, RuntimeConfig, TuiInitialPromptDelivery,
    TuiInitialPromptPlan,
};
pub use provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, DefaultAgentSessionProviderFactory,
    StartedSession, ThreadIdBackfill,
};
pub use provider_spawn::{ProviderSpawnOverrides, StdioMcpServerSpec};
pub use session_handle::{AgentSessionError, AgentSessionHandle};
pub use session_registry::AgentSessionRegistry;
