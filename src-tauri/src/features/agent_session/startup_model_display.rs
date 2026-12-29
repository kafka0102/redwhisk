use std::path::Path;

use crate::agent::descriptor_for;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentModel;

use super::startup_model::resolve_startup_model_from_catalog;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct StartupModelSnapshot {
    pub model: Option<String>,
    pub display_name: Option<String>,
}

fn normalize_non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|trimmed| !trimmed.is_empty())
        .map(str::to_string)
}

/// 启动期解析运行参数模型与展示名快照；`model` 完全复用既有目录解析语义。
pub(super) fn resolve_startup_model_snapshot(
    agent_type: &AgentType,
    home_dir: &Path,
    command: &str,
    requested_model: Option<&str>,
) -> StartupModelSnapshot {
    let models = descriptor_for(agent_type).list_models(home_dir, command);
    resolve_startup_model_snapshot_from_catalog(agent_type, &models, requested_model)
}

pub(super) fn resolve_startup_model_snapshot_from_catalog(
    agent_type: &AgentType,
    models: &[AgentModel],
    requested_model: Option<&str>,
) -> StartupModelSnapshot {
    let model = resolve_startup_model_from_catalog(models, requested_model);
    let requested = requested_model
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let selected = requested
        .and_then(|model_id| models.iter().find(|entry| entry.model_id == model_id))
        .or_else(|| models.iter().find(|entry| entry.is_default == Some(true)));
    let display_name = selected
        .and_then(|entry| normalize_non_empty(entry.display_name.as_deref()))
        .or_else(|| {
            model
                .as_deref()
                .and_then(|id| resolve_static_model_display_name(agent_type, id))
                .map(str::to_string)
        });
    StartupModelSnapshot {
        model,
        display_name,
    }
}

/// 纯内存静态表反查展示名（零子进程）；OpenCode / Grok / DeepSeek 返回 `None`。
pub(super) fn resolve_static_model_display_name(
    agent_type: &AgentType,
    model_id: &str,
) -> Option<&'static str> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    match agent_type {
        AgentType::Antigravity => {
            crate::agent::antigravity_config::display_name_for_model_id(trimmed)
        }
        AgentType::Codex => crate::agent::codex_model_catalog::display_name_for_model_id(trimmed),
        AgentType::Claude => crate::agent::claude_config::OFFICIAL_CLAUDE_MODELS
            .iter()
            .find(|(id, _)| id.eq_ignore_ascii_case(trimmed))
            .map(|(_, label)| *label),
        AgentType::OpenCode | AgentType::Grok | AgentType::DeepSeek => None,
    }
}

/// 纯内存读取活跃结构化句柄已缓存的模型目录，按 `model_id` 或 `wire_model` 匹配展示名。
pub(super) fn resolve_live_model_display_name(
    handle: &dyn AgentSessionHandle,
    model_id: &str,
) -> Option<String> {
    let target = model_id.trim();
    if target.is_empty() {
        return None;
    }
    let models = handle.cached_models()?;
    models
        .into_iter()
        .find(|entry| {
            entry.model_id.trim() == target
                || entry.wire_model.as_deref().map(str::trim) == Some(target)
        })
        .and_then(|entry| normalize_non_empty(entry.display_name.as_deref()))
}

/// 列表投影回退链：1. DB 非空快照 → 2. 运行中活跃句柄的内存缓存目录（`cached_models()`，未实现返回 `None`） → 3. 纯内存静态表 → 4. `None`。
pub(super) fn resolve_projected_startup_model_display_name(
    db_display_name: Option<&str>,
    startup_model: Option<&str>,
    agent_type: &AgentType,
    is_session_running: bool,
    session_id: i64,
    agent_registry: Option<&AgentSessionRegistry>,
) -> Option<String> {
    if let Some(snapshot) = normalize_non_empty(db_display_name) {
        return Some(snapshot);
    }
    let model_id = normalize_non_empty(startup_model)?;
    if is_session_running {
        if let Some(handle) = agent_registry.and_then(|registry| registry.get(session_id)) {
            if let Some(live) = resolve_live_model_display_name(handle.as_ref(), &model_id) {
                return Some(live);
            }
        }
    }
    resolve_static_model_display_name(agent_type, &model_id).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::agent::session_handle::AgentSessionError;
    use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
    use crate::types::agent_session_stream::{AgentMode, AgentTimelineItem};

    struct StubHandle(Vec<AgentModel>);

    impl AgentSessionHandle for StubHandle {
        fn send_message(
            &self,
            _: String,
            _: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn respond_permission(
            &self,
            _: &str,
            _: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            Ok(self.0.clone())
        }
        fn cached_models(&self) -> Option<Vec<AgentModel>> {
            Some(self.0.clone())
        }
        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }
        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn shutdown(&self) {}
        fn thread_id(&self) -> Option<String> {
            None
        }
    }

    fn model(
        model_id: &str,
        wire_model: Option<&str>,
        display_name: Option<&str>,
        is_default: bool,
    ) -> AgentModel {
        AgentModel {
            model_id: model_id.to_string(),
            wire_model: wire_model.map(str::to_string),
            display_name: display_name.map(str::to_string),
            is_default: Some(is_default),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        }
    }

    #[test]
    fn resolve_startup_model_snapshot_from_catalog_keeps_wire_model_and_trims_display_name() {
        let catalog = vec![
            model("my-alias", Some("grok-4.7"), Some("  Grok Alias  "), true),
            model("gemini-pro-orchestrator-neon", None, Some("   "), false),
        ];

        let grok = resolve_startup_model_snapshot_from_catalog(&AgentType::Grok, &catalog, None);
        assert_eq!(grok.model.as_deref(), Some("grok-4.7"));
        assert_eq!(grok.display_name.as_deref(), Some("Grok Alias"));

        let fallback_static = resolve_startup_model_snapshot_from_catalog(
            &AgentType::Antigravity,
            &catalog,
            Some("gemini-pro-orchestrator-neon"),
        );
        assert_eq!(
            fallback_static.model.as_deref(),
            Some("gemini-pro-orchestrator-neon")
        );
        assert_eq!(
            fallback_static.display_name.as_deref(),
            Some("Orchestrator (Neon)")
        );

        let unknown_opencode = resolve_startup_model_snapshot_from_catalog(
            &AgentType::OpenCode,
            &[],
            Some("provider/custom"),
        );
        assert_eq!(unknown_opencode.model.as_deref(), Some("provider/custom"));
        assert_eq!(unknown_opencode.display_name, None);
    }

    #[test]
    fn resolve_static_model_display_name_covers_antigravity_claude_codex_only() {
        assert_eq!(
            resolve_static_model_display_name(
                &AgentType::Antigravity,
                "gemini-pro-orchestrator-neon"
            ),
            Some("Orchestrator (Neon)")
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::Antigravity, "GEMINI-PRO-ORCHESTRATOR"),
            Some("Orchestrator (Carbon)")
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::Claude, "sonnet"),
            Some("Sonnet")
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::Codex, "gpt-5.5"),
            Some("GPT-5.5")
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::OpenCode, "gpt-5.5"),
            None
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::Grok, "grok-4"),
            None
        );
        assert_eq!(
            resolve_static_model_display_name(&AgentType::DeepSeek, "deepseek-chat"),
            None
        );
    }

    #[test]
    fn resolve_live_model_display_name_matches_model_id_or_wire_model_and_skips_blank() {
        let handle = StubHandle(vec![
            model("live-id", Some("wire-id"), Some("  Live Label  "), true),
            model("blank-id", None, Some("   "), false),
        ]);
        assert_eq!(
            resolve_live_model_display_name(&handle, "live-id").as_deref(),
            Some("Live Label")
        );
        assert_eq!(
            resolve_live_model_display_name(&handle, "wire-id").as_deref(),
            Some("Live Label")
        );
        assert_eq!(resolve_live_model_display_name(&handle, "blank-id"), None);
        assert_eq!(resolve_live_model_display_name(&handle, "missing"), None);
    }

    #[test]
    fn resolve_projected_startup_model_display_name_follows_priority_chain() {
        let registry = AgentSessionRegistry::new();
        registry.register(
            1,
            7,
            Arc::new(StubHandle(vec![model(
                "gpt-5.5",
                None,
                Some("  Live GPT  "),
                true,
            )])) as Arc<dyn AgentSessionHandle>,
        );

        assert_eq!(
            resolve_projected_startup_model_display_name(
                Some("  Snapshot  "),
                Some("gpt-5.5"),
                &AgentType::Codex,
                true,
                7,
                Some(&registry),
            )
            .as_deref(),
            Some("Snapshot")
        );
        assert_eq!(
            resolve_projected_startup_model_display_name(
                Some("   "),
                Some("gpt-5.5"),
                &AgentType::Codex,
                true,
                7,
                Some(&registry),
            )
            .as_deref(),
            Some("Live GPT")
        );
        assert_eq!(
            resolve_projected_startup_model_display_name(
                None,
                Some("gpt-5.5"),
                &AgentType::Codex,
                false,
                7,
                Some(&registry),
            )
            .as_deref(),
            Some("GPT-5.5")
        );
        assert_eq!(
            resolve_projected_startup_model_display_name(
                None,
                Some("provider/custom"),
                &AgentType::OpenCode,
                false,
                7,
                Some(&registry),
            ),
            None
        );
    }

    struct NoCachePanicListHandle;

    impl AgentSessionHandle for NoCachePanicListHandle {
        fn send_message(
            &self,
            _: String,
            _: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn respond_permission(
            &self,
            _: &str,
            _: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            panic!("list_models must not be called on hot path");
        }
        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }
        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn shutdown(&self) {}
        fn thread_id(&self) -> Option<String> {
            None
        }
    }

    #[test]
    fn resolve_display_name_uses_cached_models_and_never_calls_list_models() {
        let handle = NoCachePanicListHandle;
        assert_eq!(resolve_live_model_display_name(&handle, "gpt-5.5"), None);

        let registry = AgentSessionRegistry::new();
        registry.register(1, 9, Arc::new(handle) as Arc<dyn AgentSessionHandle>);

        assert_eq!(
            resolve_projected_startup_model_display_name(
                None,
                Some("gpt-5.5"),
                &AgentType::Codex,
                true,
                9,
                Some(&registry),
            )
            .as_deref(),
            Some("GPT-5.5")
        );
        assert_eq!(
            resolve_projected_startup_model_display_name(
                None,
                Some("provider/custom"),
                &AgentType::OpenCode,
                true,
                9,
                Some(&registry),
            ),
            None
        );
    }
}
