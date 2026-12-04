//! Grok provider 描述符（从 `provider_descriptor` 拆出，控制单文件行数）。

use std::path::Path;

use crate::agent::grok_model_catalog;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentUiCapabilities;
use crate::types::agent_session_stream::AgentModel;

use super::command::{
    append_missing_args, build_grok_structured_command_snapshot, build_grok_tui_command_snapshot,
    build_grok_tui_resume_command, GROK_ALWAYS_APPROVE_ARG, GROK_FALLBACK_BINARY,
};
use super::{AgentProviderDescriptor, RuntimeConfig, TuiInitialPromptDelivery};

/// Grok provider 描述符。
///
/// json / tui 双格式：`tui` 经交互式 PTY 启动（ADR-0022），`json` 走
/// `grok agent stdio`（ACP，ADR-0047）。模型候选读 `~/.grok/config.toml`：
/// 存在 `[model.<别名>]` 表时逐表枚举（`[models].default` 对应项标默认），否则回退
/// 单条默认模型；列表不再整体只读，会话内支持模型切换（`supports_model_switching=true`）。
#[derive(Debug, Clone, Copy)]
pub struct GrokDescriptor;

impl AgentProviderDescriptor for GrokDescriptor {
    fn agent_type(&self) -> AgentType {
        AgentType::Grok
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
        // dangerous 预览 / bypass 路径：与 TUI 启动一致地补 --always-approve（见 ADR-0020 #6）。
        append_missing_args(raw_command.trim(), &[GROK_ALWAYS_APPROVE_ARG])
    }

    fn build_launch_command_snapshot(&self, raw_command: &str) -> String {
        // json 启动路径：注入 `agent stdio` 子命令（结构化参数由 adapter 重建）。
        build_grok_structured_command_snapshot(raw_command)
    }

    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String {
        build_grok_tui_command_snapshot(raw_command, mode, dangerous)
    }

    fn tui_model_flag(&self) -> &str {
        "-m"
    }

    fn build_tui_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
    ) -> String {
        build_grok_tui_resume_command(command_snapshot, provider_session_id)
    }

    fn supports_original_session_fallback_cwd(&self) -> bool {
        false
    }

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::TrailingArgument
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        GROK_FALLBACK_BINARY.to_string()
    }

    fn list_models(&self, home_dir: &Path, command: &str) -> Vec<AgentModel> {
        grok_model_catalog::list_grok_models(home_dir, command, false)
    }

    fn list_models_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        force_refresh: bool,
    ) -> Vec<AgentModel> {
        grok_model_catalog::list_grok_models(home_dir, command, force_refresh)
    }

    fn is_model_list_read_only(&self, _home_dir: &Path) -> bool {
        false
    }

    fn ui_capabilities(&self) -> AgentUiCapabilities {
        AgentUiCapabilities {
            model_type_label: "Grok".to_string(),
            can_show_model: true,
            supports_model_switching: true,
            supports_reasoning_effort: false,
            supports_modes: false,
            supports_tui_resume: true,
        }
    }
}
