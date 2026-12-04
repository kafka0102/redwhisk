//! Antigravity provider 描述符（`agy` CLI / `agy acp` 结构化模式）。

use std::path::Path;

use crate::agent::antigravity_config;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentUiCapabilities;
use crate::types::agent_session_stream::AgentModel;

use super::command::{
    append_missing_args, build_antigravity_structured_command_snapshot,
    build_antigravity_tui_command_snapshot, build_antigravity_tui_resume_command,
    ANTIGRAVITY_DANGEROUS_ARG, ANTIGRAVITY_FALLBACK_BINARY,
};
use super::{AgentProviderDescriptor, RuntimeConfig, TuiInitialPromptDelivery};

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
            .map(str::to_string)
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

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::InteractivePromptFlag
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        ANTIGRAVITY_FALLBACK_BINARY.to_string()
    }

    fn list_models(&self, home_dir: &Path, _command: &str) -> Vec<AgentModel> {
        antigravity_config::resolve_models(Some(home_dir), None)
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

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::agent::provider_descriptor::descriptor_for;

    #[test]
    fn ui_capabilities_and_display_modes_match_spec() {
        let descriptor = descriptor_for(&AgentType::Antigravity);
        assert_eq!(descriptor.agent_type(), AgentType::Antigravity);

        let caps = descriptor.ui_capabilities();
        assert_eq!(caps.model_type_label, "Antigravity");
        assert!(caps.can_show_model);
        assert!(caps.supports_model_switching);
        assert!(caps.supports_reasoning_effort);
        assert!(caps.supports_modes);
        assert!(caps.supports_tui_resume);

        assert_eq!(
            descriptor.accepted_display_mode("json").as_deref(),
            Ok("json")
        );
        assert_eq!(
            descriptor.accepted_display_mode("tui").as_deref(),
            Ok("tui")
        );
        assert_eq!(
            descriptor.accepted_display_mode(" JSON ").as_deref(),
            Ok("json")
        );
        assert!(descriptor.accepted_display_mode("pty").is_err());
        assert_eq!(descriptor.tui_model_flag(), "--model");
        assert_eq!(descriptor.fallback_command_when_snapshot_empty(), "agy");
    }

    #[test]
    fn tui_command_snapshot_maps_modes_dangerous_and_preserves_existing_flags() {
        let descriptor = descriptor_for(&AgentType::Antigravity);

        assert_eq!(
            descriptor.build_tui_command_snapshot("agy", "full-access", false),
            "agy --dangerously-skip-permissions"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy", "auto", true),
            "agy --dangerously-skip-permissions"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot(
                "agy --dangerously-skip-permissions",
                "full-access",
                true
            ),
            "agy --dangerously-skip-permissions"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy", "plan", false),
            "agy --mode plan"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy", "accept-edits", false),
            "agy --mode accept-edits"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy", "auto", false),
            "agy --mode auto"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("  agy  ", "default", false),
            "agy"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("  agy  ", "", false),
            "agy"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy --mode plan", "auto", false),
            "agy --mode plan"
        );
        assert_eq!(
            descriptor.build_tui_command_snapshot("agy --mode=plan", "auto", true),
            "agy --mode=plan"
        );

        let tui = descriptor.build_tui_command_snapshot("agy", "full-access", true);
        assert!(!tui.split_whitespace().any(|part| part == "acp"));
        assert!(!tui.split_whitespace().any(|part| part == "-p"));
        assert!(!tui.contains("--output-format"));
    }

    #[test]
    fn launch_command_snapshot_is_agy_acp_without_tui_or_duplicate_flags() {
        let descriptor = descriptor_for(&AgentType::Antigravity);

        assert_eq!(descriptor.build_launch_command_snapshot("agy"), "agy acp");
        assert_eq!(
            descriptor.build_launch_command_snapshot("  /opt/bin/agy  "),
            "/opt/bin/agy acp"
        );
        assert_eq!(
            descriptor.build_launch_command_snapshot("agy acp"),
            "agy acp"
        );
        assert_eq!(
            descriptor.build_launch_command_snapshot("agy --mode plan"),
            "agy acp"
        );
        assert_eq!(
            descriptor.build_launch_command_snapshot("agy -p --output-format stream-json"),
            "agy acp"
        );
        assert_eq!(descriptor.build_launch_command_snapshot("   "), "agy acp");
    }

    #[test]
    fn resolve_runtime_config_reads_settings_and_prefers_requested_overrides() {
        let temp = tempfile::tempdir().expect("temp");
        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("settings.json"),
            r#"{"model": "gemini-4-carbon", "effort": "high"}"#,
        )
        .expect("write");
        let data_dir = temp.path().join("data");

        let from_file = AntigravityDescriptor.resolve_runtime_config(&data_dir, "agy", None, None);
        assert_eq!(from_file.model.as_deref(), Some("gemini-4-carbon"));
        assert_eq!(from_file.effort.as_deref(), Some("high"));

        let overridden = AntigravityDescriptor.resolve_runtime_config(
            &data_dir,
            "agy",
            Some("claude-sonnet-5-5"),
            Some("low"),
        );
        assert_eq!(overridden.model.as_deref(), Some("claude-sonnet-5-5"));
        assert_eq!(overridden.effort.as_deref(), Some("low"));
    }

    #[test]
    fn list_models_uses_local_settings_and_falls_back_to_builtin_catalog() {
        let temp = tempfile::tempdir().expect("temp");
        let models = AntigravityDescriptor.list_models(temp.path(), "agy");
        assert!(!models.is_empty());
        assert!(!AntigravityDescriptor.is_model_list_read_only(temp.path()));
        assert_eq!(models[0].model_id, "gemini-4-neon");
        assert_eq!(models[0].is_default, Some(true));

        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("settings.json"),
            r#"{"model": "gemini-3.8-flash"}"#,
        )
        .expect("write");

        let configured = AntigravityDescriptor.list_models(temp.path(), "agy");
        let default = configured
            .iter()
            .find(|m| m.is_default == Some(true))
            .expect("default model");
        assert_eq!(default.model_id, "gemini-3.8-flash");
    }
}
