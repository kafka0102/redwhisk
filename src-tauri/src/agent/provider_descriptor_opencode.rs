//! OpenCode provider 描述符（从 `provider_descriptor` 拆出，控制单文件行数）。

use std::path::Path;

use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentModel;

use super::command::{
    append_missing_args, build_opencode_structured_command_snapshot,
    build_opencode_tui_command_snapshot, build_opencode_tui_launch_overrides,
    build_opencode_tui_resume_command, OPENCODE_AUTO_ARG, OPENCODE_FALLBACK_BINARY,
};
use super::{AgentProviderDescriptor, RuntimeConfig, TuiInitialPromptDelivery, TuiLaunchOverrides};

/// OpenCode provider 描述符。
///
/// TUI 走进程级 PTY（ADR-0022）；structured/json 走 `run --format json` 会话。
#[derive(Debug, Clone, Copy)]
pub struct OpenCodeDescriptor;

impl AgentProviderDescriptor for OpenCodeDescriptor {
    fn agent_type(&self) -> AgentType {
        AgentType::OpenCode
    }

    fn resolve_runtime_config(
        &self,
        data_dir: &Path,
        _command: &str,
        requested_model: Option<&str>,
        _requested_effort: Option<&str>,
    ) -> RuntimeConfig {
        RuntimeConfig {
            model: requested_model.map(str::to_string),
            effort: None,
            config_home: data_dir.parent().map(Path::to_path_buf),
        }
    }

    fn build_command_snapshot_with_bypass(&self, raw_command: &str) -> String {
        append_missing_args(raw_command.trim(), &[OPENCODE_AUTO_ARG])
    }

    fn build_launch_command_snapshot(&self, raw_command: &str) -> String {
        build_opencode_structured_command_snapshot(raw_command)
    }

    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String {
        build_opencode_tui_command_snapshot(raw_command, mode, dangerous)
    }

    fn tui_model_flag(&self) -> &str {
        "-m"
    }

    fn build_tui_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
    ) -> String {
        build_opencode_tui_resume_command(command_snapshot, provider_session_id)
    }

    fn supports_original_session_fallback_cwd(&self) -> bool {
        false
    }

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::PromptFlag
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        OPENCODE_FALLBACK_BINARY.to_string()
    }

    fn list_models(&self, home_dir: &Path, command: &str) -> Vec<AgentModel> {
        crate::agent::opencode_config::list_opencode_models(home_dir, command, false)
    }

    fn list_models_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        force_refresh: bool,
    ) -> Vec<AgentModel> {
        crate::agent::opencode_config::list_opencode_models(home_dir, command, force_refresh)
    }

    fn tui_launch_overrides(&self, command: &str, model: Option<&str>) -> TuiLaunchOverrides {
        build_opencode_tui_launch_overrides(command, model)
    }

    fn is_model_list_read_only(&self, _home_dir: &Path) -> bool {
        false
    }

    fn ui_capabilities(&self) -> crate::types::agent_session::AgentUiCapabilities {
        crate::types::agent_session::AgentUiCapabilities {
            model_type_label: "OpenCode".to_string(),
            can_show_model: true,
            supports_model_switching: true,
            supports_reasoning_effort: false,
            supports_modes: false,
            supports_tui_resume: true,
        }
    }
}
