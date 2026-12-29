use std::path::Path;

use crate::agent::descriptor_for;
use crate::agent::provider_descriptor::AgentProviderDescriptor;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::ListAgentModelsResult;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

/// 构造读取 Agent 本机配置目录失败的稳定错误（按 provider 区分 reason 与文案）。
pub(super) fn agent_config_read_error(
    agent_type: &AgentType,
    cause: impl std::fmt::Display,
) -> CommandError {
    let (reason, message) = match agent_type {
        AgentType::Codex => ("codexConfigReadFailed", "Failed to read Codex config."),
        AgentType::Claude => ("claudeConfigReadFailed", "Failed to read Claude config."),
        AgentType::OpenCode => (
            "opencodeConfigReadFailed",
            "Failed to read OpenCode config.",
        ),
        AgentType::Grok => ("grokConfigReadFailed", "Failed to read Grok config."),
        AgentType::DeepSeek => (
            "deepseekConfigReadFailed",
            "Failed to read DeepSeek config.",
        ),
        AgentType::Antigravity => (
            "antigravityConfigReadFailed",
            "Failed to read Antigravity config.",
        ),
    };
    CommandError::new(CommandErrorCode::AgentSessionPersistenceFailed, message)
        .with_reason(reason)
        .with_detail(ErrorDetail::new("Cause").with_value("message", cause.to_string()))
}

/// 组装模型列表结果（候选 + 只读标记 + 能力投影），支持穿透本地目录缓存刷新（AC-13）。
pub(super) fn build_models_result_with_refresh(
    descriptor: &dyn AgentProviderDescriptor,
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
) -> ListAgentModelsResult {
    let fetch = descriptor.list_models_catalog_with_refresh(home_dir, command, force_refresh);
    // 第三方接口（Claude 配置了 base_url / auth_token）不允许切换，前端展示只读标签。
    let is_read_only = descriptor.is_model_list_read_only(home_dir);
    ListAgentModelsResult {
        models: fetch.models,
        is_read_only: Some(is_read_only),
        is_fallback: fetch.is_fallback.then_some(true),
        capabilities: descriptor.ui_capabilities(),
    }
}

/// 组装活跃会话模型列表：Antigravity / Grok / OpenCode 存在活跃结构化句柄且实时模型目录非空时优先返回，
/// 否则回退到 descriptor 的本机配置与内置目录。
pub(super) fn build_session_models_result(
    descriptor: &dyn AgentProviderDescriptor,
    home_dir: &Path,
    command: &str,
    live_handle: Option<&dyn AgentSessionHandle>,
) -> ListAgentModelsResult {
    let live_models = if matches!(
        descriptor.agent_type(),
        AgentType::Antigravity | AgentType::Grok | AgentType::OpenCode
    ) {
        live_handle
            .and_then(|handle| handle.list_models().ok())
            .filter(|models| !models.is_empty())
    } else {
        None
    };
    let (models, is_fallback) = match live_models {
        Some(models) => (models, None),
        None => {
            let fetch = descriptor.list_models_catalog_with_refresh(home_dir, command, false);
            (fetch.models, fetch.is_fallback.then_some(true))
        }
    };
    let is_read_only = descriptor.is_model_list_read_only(home_dir);
    ListAgentModelsResult {
        models,
        is_read_only: Some(is_read_only),
        is_fallback,
        capabilities: descriptor.ui_capabilities(),
    }
}

/// 认定运行参数模型：启动期模型选择 → 该 Agent 启动时刻的当前模型（模型目录默认项）→ 空。
///
/// 存的是发给 LLM 的模型参数：目录条目有 `wire_model` 时用它，否则用模型 id。
pub(super) fn resolve_startup_model_from_catalog(
    models: &[crate::types::agent_session_stream::AgentModel],
    requested_model: Option<&str>,
) -> Option<String> {
    let requested = requested_model
        .map(str::trim)
        .filter(|model| !model.is_empty());
    let selected =
        requested.and_then(|model_id| models.iter().find(|model| model.model_id == model_id));
    let selected = selected.or_else(|| models.iter().find(|model| model.is_default == Some(true)));
    selected
        .map(wire_model_label)
        .or(requested.map(str::to_string))
}

fn wire_model_label(model: &crate::types::agent_session_stream::AgentModel) -> String {
    model
        .wire_model
        .as_deref()
        .map(str::trim)
        .filter(|wire| !wire.is_empty())
        .unwrap_or(model.model_id.as_str())
        .to_string()
}

/// 把落库的 `startup_model` 还原成重建 provider 进程时要传的模型入参。
///
/// `startup_model` 存的是**发给 LLM 的参数**（Grok 有 `[model.<别名>]` 时是 wire 名），
/// 而启动时传给 provider 的是用户在模型目录里选中的**模型 id / 别名**——Grok 别名自带
/// base_url / api_key，直接拿 wire 名去 `-m` 会换掉路由与凭据。因此按目录反查：
/// wire 标签命中的条目取它的模型 id；无命中（目录已变或非别名 provider）按原值直传。
///
/// 返回 `None` 表示该 Session 没有可恢复的启动模型，调用方保持既有默认行为。
pub(super) fn resume_model_arg(
    agent_type: &AgentType,
    data_dir: &Path,
    command: &str,
    startup_model: Option<&str>,
) -> Option<String> {
    let startup_model = startup_model
        .map(str::trim)
        .filter(|model| !model.is_empty())?;
    let models =
        descriptor_for(agent_type).list_models(user_home_for_startup_model(data_dir), command);
    Some(
        models
            .iter()
            .find(|model| wire_model_label(model) == startup_model)
            .map(|model| model.model_id.clone())
            .unwrap_or_else(|| startup_model.to_string()),
    )
}

/// 从 RedWhisk data_dir 解析模型目录所用的用户 home。
///
/// 与现有启动期 runtime 配置一致：测试把 `.codex` / `.claude` 放在 `data_dir` 的父目录。
pub(super) fn user_home_for_startup_model(data_dir: &Path) -> &Path {
    data_dir.parent().unwrap_or(data_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// Grok 别名：落库的是 wire 名，续接要还原回别名（别名带 base_url / api_key）。
    #[test]
    fn resume_model_arg_maps_grok_wire_model_back_to_alias() {
        let temp = tempfile::tempdir().expect("temp dir");
        let grok_dir = temp.path().join(".grok");
        fs::create_dir_all(&grok_dir).expect("grok dir");
        fs::write(
            grok_dir.join("config.toml"),
            "[model.my-model]\nmodel = \"grok-4.7\"\n\n[models]\ndefault = \"my-model\"\n",
        )
        .expect("write grok config");
        let data_dir = temp.path().join("redwhisk-data");

        assert_eq!(
            resume_model_arg(&AgentType::Grok, &data_dir, "grok", Some("grok-4.7")).as_deref(),
            Some("my-model")
        );
    }

    /// 目录里没有独立 wire 条目（wire == id）时保持原值，codex / claude 走这条。
    #[test]
    fn resume_model_arg_keeps_plain_model_id() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");

        assert_eq!(
            resume_model_arg(&AgentType::Claude, &data_dir, "claude", Some("sonnet")).as_deref(),
            Some("sonnet")
        );
    }

    #[test]
    fn resume_model_arg_is_none_without_startup_model() {
        let temp = tempfile::tempdir().expect("temp dir");
        let data_dir = temp.path().join("redwhisk-data");

        assert_eq!(
            resume_model_arg(&AgentType::Grok, &data_dir, "grok", None),
            None
        );
        assert_eq!(
            resume_model_arg(&AgentType::Grok, &data_dir, "grok", Some("  ")),
            None
        );
    }

    #[test]
    fn agent_config_read_error_maps_antigravity_reason_and_message() {
        let error = agent_config_read_error(&AgentType::Antigravity, "home dir unavailable");

        assert_eq!(error.code, CommandErrorCode::AgentSessionPersistenceFailed);
        assert_eq!(error.reason.as_deref(), Some("antigravityConfigReadFailed"));
        assert_eq!(error.message, "Failed to read Antigravity config.");
    }

    struct StubModelsHandle {
        models: Result<Vec<crate::types::agent_session_stream::AgentModel>, String>,
    }

    impl crate::agent::session_handle::AgentSessionHandle for StubModelsHandle {
        fn send_message(
            &self,
            _: String,
            _: Vec<crate::types::agent_session::AgentMessageAttachment>,
        ) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn cancel_turn(&self) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn respond_permission(
            &self,
            _: &str,
            _: crate::types::agent_session::AgentPermissionDecision,
        ) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn set_model(
            &self,
            _: String,
        ) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn set_effort(
            &self,
            _: Option<String>,
        ) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn set_mode(&self, _: &str) -> Result<(), crate::agent::session_handle::AgentSessionError> {
            Ok(())
        }
        fn list_models(
            &self,
        ) -> Result<
            Vec<crate::types::agent_session_stream::AgentModel>,
            crate::agent::session_handle::AgentSessionError,
        > {
            self.models
                .clone()
                .map_err(crate::agent::session_handle::AgentSessionError::NotRunning)
        }
        fn list_modes(&self) -> Vec<crate::types::agent_session_stream::AgentMode> {
            Vec::new()
        }
        fn read_timeline(
            &self,
        ) -> Result<
            Vec<crate::types::agent_session_stream::AgentTimelineItem>,
            crate::agent::session_handle::AgentSessionError,
        > {
            Ok(Vec::new())
        }
        fn shutdown(&self) {}
        fn thread_id(&self) -> Option<String> {
            None
        }
    }

    #[test]
    fn build_session_models_result_prefers_live_antigravity_handle_when_non_empty() {
        let temp = tempfile::tempdir().expect("temp dir");
        let live_model = crate::types::agent_session_stream::AgentModel {
            model_id: "live-acp-model".to_string(),
            wire_model: None,
            display_name: Some("Live ACP Model".to_string()),
            is_default: Some(true),
            default_reasoning_effort: Some("high".to_string()),
            supported_reasoning_efforts: vec!["low".to_string(), "high".to_string()],
            supports_reasoning_effort: None,
            cost_tier: None,
        };
        let handle = StubModelsHandle {
            models: Ok(vec![live_model.clone()]),
        };

        let result = build_session_models_result(
            descriptor_for(&AgentType::Antigravity),
            temp.path(),
            "agy",
            Some(&handle),
        );

        assert_eq!(result.models, vec![live_model]);
        assert_eq!(result.is_read_only, Some(false));
        assert_eq!(result.is_fallback, None);
        assert!(serde_json::to_value(&result)
            .unwrap()
            .get("isFallback")
            .is_none());
        assert_eq!(result.capabilities.model_type_label, "Antigravity");
    }

    #[test]
    fn build_session_models_result_falls_back_to_descriptor_when_handle_missing_empty_or_err() {
        let temp = tempfile::tempdir().expect("temp dir");
        let descriptor = descriptor_for(&AgentType::Antigravity);
        let expected = descriptor.list_models(temp.path(), "agy");
        assert!(!expected.is_empty());

        let without_handle = build_session_models_result(descriptor, temp.path(), "agy", None);
        assert_eq!(without_handle.models, expected);

        let empty_handle = StubModelsHandle { models: Ok(vec![]) };
        let with_empty =
            build_session_models_result(descriptor, temp.path(), "agy", Some(&empty_handle));
        assert_eq!(with_empty.models, expected);

        let err_handle = StubModelsHandle {
            models: Err("session closed".to_string()),
        };
        let with_err =
            build_session_models_result(descriptor, temp.path(), "agy", Some(&err_handle));
        assert_eq!(with_err.models, expected);
    }

    #[test]
    fn build_session_models_result_ignores_live_handle_for_non_antigravity_agent() {
        let temp = tempfile::tempdir().expect("temp dir");
        let descriptor = descriptor_for(&AgentType::Claude);
        let expected = descriptor.list_models(temp.path(), "claude");
        let handle = StubModelsHandle {
            models: Ok(vec![crate::types::agent_session_stream::AgentModel {
                model_id: "should-not-be-used".to_string(),
                wire_model: None,
                display_name: None,
                is_default: Some(true),
                default_reasoning_effort: None,
                supported_reasoning_efforts: vec![],
                supports_reasoning_effort: None,
                cost_tier: None,
            }]),
        };

        let result = build_session_models_result(descriptor, temp.path(), "claude", Some(&handle));
        assert_eq!(result.models, expected);
    }

    #[test]
    fn build_session_models_result_prefers_live_handle_for_grok_and_opencode() {
        let temp = tempfile::tempdir().expect("temp dir");
        let live_model = crate::types::agent_session_stream::AgentModel {
            model_id: "live-model".to_string(),
            wire_model: None,
            display_name: None,
            is_default: Some(true),
            default_reasoning_effort: None,
            supported_reasoning_efforts: vec![],
            supports_reasoning_effort: None,
            cost_tier: None,
        };
        let handle = StubModelsHandle {
            models: Ok(vec![live_model.clone()]),
        };

        let grok_res = build_session_models_result(
            descriptor_for(&AgentType::Grok),
            temp.path(),
            "grok",
            Some(&handle),
        );
        assert_eq!(grok_res.models, vec![live_model.clone()]);

        let opencode_res = build_session_models_result(
            descriptor_for(&AgentType::OpenCode),
            temp.path(),
            "opencode",
            Some(&handle),
        );
        assert_eq!(opencode_res.models, vec![live_model]);
    }

    #[test]
    fn build_models_result_with_refresh_bypasses_opencode_cache() {
        let temp = tempfile::tempdir().expect("temp dir");
        let script = temp.path().join("fake-opencode.sh");
        fs::write(&script, "#!/usr/bin/env bash\necho 'provider/model-v1'\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&script).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&script, perms).unwrap();
        }
        let descriptor = descriptor_for(&AgentType::OpenCode);
        let cmd = script.to_string_lossy().into_owned();

        let first = build_models_result_with_refresh(descriptor, temp.path(), &cmd, false);
        assert_eq!(first.models.len(), 1);
        assert_eq!(first.models[0].model_id, "provider/model-v1");

        fs::write(&script, "#!/usr/bin/env bash\necho 'provider/model-v2'\n").unwrap();
        let cached = build_models_result_with_refresh(descriptor, temp.path(), &cmd, false);
        assert_eq!(cached.models[0].model_id, "provider/model-v1");

        let refreshed = build_models_result_with_refresh(descriptor, temp.path(), &cmd, true);
        assert_eq!(refreshed.models[0].model_id, "provider/model-v2");
    }

    #[cfg(unix)]
    #[test]
    fn build_models_result_with_refresh_and_session_fallback_probe_antigravity_cli() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().expect("temp dir");
        let agy_dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&agy_dir).unwrap();
        fs::write(
            agy_dir.join("settings.json"),
            r#"{"model": "Orchestrator (Neon)"}"#,
        )
        .unwrap();

        let script = temp.path().join("fake-agy.sh");
        let write_cli = |body: &str| {
            fs::write(&script, body).unwrap();
            let mut perms = fs::metadata(&script).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&script, perms).unwrap();
        };
        write_cli(
            "#!/usr/bin/env bash\n[ \"$1\" = \"models\" ] || exit 2\nprintf 'gemini-4-neon-high\\tGemini Neon (High)\\ngemini-helium-high\\tGemini Helium (High)\\ngemini-pro-orchestrator-neon\\tOrchestrator (Neon)\\n'\n",
        );

        let descriptor = descriptor_for(&AgentType::Antigravity);
        let cold_fail = build_models_result_with_refresh(descriptor, temp.path(), "agy", false);
        assert_eq!(cold_fail.is_fallback, Some(true));
        assert_eq!(
            serde_json::to_value(&cold_fail).unwrap()["isFallback"],
            serde_json::json!(true)
        );
        let cold_session = build_session_models_result(descriptor, temp.path(), "agy", None);
        assert_eq!(cold_session.is_fallback, Some(true));
        assert_eq!(
            serde_json::to_value(&cold_session).unwrap()["isFallback"],
            serde_json::json!(true)
        );

        let cmd = script.to_string_lossy().into_owned();

        let first = build_models_result_with_refresh(descriptor, temp.path(), &cmd, false);
        assert_eq!(first.is_fallback, None);
        assert!(serde_json::to_value(&first)
            .unwrap()
            .get("isFallback")
            .is_none());
        assert!(first.models.iter().any(|m| m.model_id == "gemini-helium"));
        let default = first
            .models
            .iter()
            .find(|m| m.is_default == Some(true))
            .expect("default model");
        assert_eq!(default.model_id, "gemini-pro-orchestrator-neon");

        let fallback = build_session_models_result(descriptor, temp.path(), &cmd, None);
        assert_eq!(fallback.is_fallback, None);
        assert!(serde_json::to_value(&fallback)
            .unwrap()
            .get("isFallback")
            .is_none());
        assert!(fallback
            .models
            .iter()
            .any(|m| m.model_id == "gemini-helium"));

        write_cli(
            "#!/usr/bin/env bash\n[ \"$1\" = \"models\" ] || exit 2\nprintf 'gemini-krypton-high\\tGemini Krypton (High)\\ngemini-pro-orchestrator-neon\\tOrchestrator (Neon)\\n'\n",
        );
        let cached = build_models_result_with_refresh(descriptor, temp.path(), &cmd, false);
        assert!(cached.models.iter().any(|m| m.model_id == "gemini-helium"));
        assert!(!cached.models.iter().any(|m| m.model_id == "gemini-krypton"));

        let refreshed = build_models_result_with_refresh(descriptor, temp.path(), &cmd, true);
        assert!(refreshed
            .models
            .iter()
            .any(|m| m.model_id == "gemini-krypton"));
    }
}
