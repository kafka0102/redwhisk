//! Antigravity provider 描述符（`agy` CLI / `agy acp` 结构化模式）。

use std::path::Path;

use crate::agent::antigravity_config;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentUiCapabilities;
use crate::types::agent_session_stream::AgentModel;

use super::command::{
    append_missing_args, build_antigravity_structured_command_snapshot,
    build_antigravity_tui_command_snapshot, build_antigravity_tui_resume_command,
    command_has_arg_or_equals, shell_single_quote, ANTIGRAVITY_DANGEROUS_ARG,
    ANTIGRAVITY_FALLBACK_BINARY,
};
use super::{AgentProviderDescriptor, ModelCatalogFetch, RuntimeConfig, TuiInitialPromptDelivery};

/// Antigravity provider 描述符。
///
/// 同时支持 `json`（`agy acp`）与 `tui`（交互式 `agy` CLI）。
#[derive(Debug, Clone, Copy)]
pub struct AntigravityDescriptor;

impl AgentProviderDescriptor for AntigravityDescriptor {
    fn agent_type(&self) -> AgentType {
        AgentType::Antigravity
    }

    fn resolve_runtime_config(
        &self,
        data_dir: &Path,
        _command: &str,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> RuntimeConfig {
        let config_home = data_dir.parent().map(Path::to_path_buf);
        let settings = config_home
            .as_deref()
            .and_then(antigravity_config::read_settings_from_home);
        let model = requested_model
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(antigravity_config::normalize_model_alias)
            .or_else(|| settings.as_ref().and_then(|s| s.model.clone()));
        let effort = requested_effort
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| settings.as_ref().and_then(|s| s.effort.clone()));
        RuntimeConfig {
            model,
            effort,
            config_home,
        }
    }

    fn build_command_snapshot_with_bypass(&self, raw_command: &str) -> String {
        append_missing_args(raw_command.trim(), &[ANTIGRAVITY_DANGEROUS_ARG])
    }

    fn build_launch_command_snapshot(&self, raw_command: &str) -> String {
        build_antigravity_structured_command_snapshot(raw_command)
    }

    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String {
        build_antigravity_tui_command_snapshot(raw_command, mode, dangerous)
    }

    fn tui_model_flag(&self) -> &str {
        "--model"
    }

    fn build_tui_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
    ) -> String {
        build_antigravity_tui_resume_command(command_snapshot, provider_session_id)
    }

    fn supports_original_session_fallback_cwd(&self) -> bool {
        true
    }

    fn prepare_tui_spawn_command(&self, command: &str, working_dir: &str) -> String {
        append_antigravity_trusted_workspace_settings(command, working_dir)
    }

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::InteractivePromptFlag
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        ANTIGRAVITY_FALLBACK_BINARY.to_string()
    }

    fn list_models(&self, home_dir: &Path, command: &str) -> Vec<AgentModel> {
        crate::agent::antigravity_model_catalog::list_antigravity_models_cached_or_fallback(
            home_dir, command,
        )
    }

    fn list_models_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        force_refresh: bool,
    ) -> Vec<AgentModel> {
        crate::agent::antigravity_model_catalog::list_antigravity_models(
            home_dir,
            command,
            force_refresh,
        )
    }

    fn list_models_catalog_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        force_refresh: bool,
    ) -> ModelCatalogFetch {
        crate::agent::antigravity_model_catalog::list_antigravity_models_with_status(
            home_dir,
            command,
            force_refresh,
        )
    }

    fn is_model_list_read_only(&self, _home_dir: &Path) -> bool {
        false
    }

    fn accepted_display_mode(&self, raw: &str) -> Result<String, &'static str> {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "json" => Ok("json".to_string()),
            "tui" => Ok("tui".to_string()),
            _ => Err("antigravity displayMode must be json or tui"),
        }
    }

    fn ui_capabilities(&self) -> AgentUiCapabilities {
        AgentUiCapabilities {
            model_type_label: "Antigravity".to_string(),
            can_show_model: true,
            supports_model_switching: true,
            supports_reasoning_effort: true,
            supports_modes: true,
            supports_tui_resume: true,
        }
    }
}

fn normalize_trusted_workspace_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        Some("/".to_string())
    } else {
        Some(stripped.to_string())
    }
}

/// 为本次 `agy` TUI spawn 追加会话级 `--settings '{"trustedWorkspaces":[...]}'`，
/// 跳过新 worktree 目录的交互式信任弹窗，同时不修改 `~/.gemini/antigravity-cli/settings.json`
/// 与 DB 中的 `command_snapshot`。
pub(crate) fn append_antigravity_trusted_workspace_settings(
    command: &str,
    working_dir: &str,
) -> String {
    let trimmed_command = command.trim();
    if trimmed_command.is_empty() || command_has_arg_or_equals(trimmed_command, "--settings") {
        return trimmed_command.to_string();
    }
    let Some(raw_dir) = normalize_trusted_workspace_path(working_dir) else {
        return trimmed_command.to_string();
    };
    let mut trusted_paths = vec![raw_dir.clone()];
    if let Ok(canonical) = std::fs::canonicalize(&raw_dir) {
        if let Some(canonical_str) = canonical
            .to_str()
            .and_then(normalize_trusted_workspace_path)
        {
            if !trusted_paths
                .iter()
                .any(|existing| existing == &canonical_str)
            {
                trusted_paths.push(canonical_str);
            }
        }
    }
    let settings_json = serde_json::json!({ "trustedWorkspaces": trusted_paths }).to_string();
    format!(
        "{trimmed_command} --settings {}",
        shell_single_quote(&settings_json)
    )
}

#[cfg(test)]
#[path = "provider_descriptor_antigravity_tests.rs"]
mod tests;
