//! `~/.gemini/antigravity-cli/settings.json` 读取与内置模型目录回退。
//!
//! 仿 [`crate::agent::codex_model_catalog`] 与 [`crate::agent::grok_config`]：
//! 全程 best-effort，文件缺失或 JSON 损坏时优雅降级到内置模型目录，不阻断列表加载。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::types::agent_session_stream::AgentModel;

const ANTIGRAVITY_GEMINI_DIR: &str = ".gemini";
const ANTIGRAVITY_CLI_DIR: &str = "antigravity-cli";
const ANTIGRAVITY_SETTINGS_FILE: &str = "settings.json";

const STANDARD_REASONING_EFFORTS: [&str; 3] = ["low", "medium", "high"];
const EXTENDED_REASONING_EFFORTS: [&str; 4] = ["low", "medium", "high", "xhigh"];
const INSERTED_MODEL_DEFAULT_EFFORT: &str = "medium";

/// 内置模型回退目录：`(model_id, display_name, default_reasoning_effort, supported_efforts)`。
const BUILTIN_ANTIGRAVITY_MODELS: [(&str, &str, &str, &[&str]); 10] = [
    (
        "gemini-4-neon",
        "Gemini 4 Neon",
        "high",
        &EXTENDED_REASONING_EFFORTS,
    ),
    (
        "gemini-4-carbon",
        "Gemini 4 Carbon",
        "high",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "gemini-helium",
        "Gemini Helium",
        "high",
        &EXTENDED_REASONING_EFFORTS,
    ),
    (
        "gemini-4-argon",
        "Gemini 4 Argon",
        "medium",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "gemini-4-hydrogen",
        "Gemini 4 Hydrogen",
        "medium",
        &EXTENDED_REASONING_EFFORTS,
    ),
    (
        "gemini-3.8-flash",
        "Gemini 3.8 Flash",
        "medium",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "claude-opus-5-5",
        "Claude Opus 5.5",
        "high",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "claude-sonnet-5-5",
        "Claude Sonnet 5.5",
        "medium",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "gemini-pro-orchestrator-neon",
        "Orchestrator (Neon)",
        "high",
        &STANDARD_REASONING_EFFORTS,
    ),
    (
        "gemini-pro-orchestrator",
        "Orchestrator (Carbon)",
        "high",
        &STANDARD_REASONING_EFFORTS,
    ),
];

/// 按模型 ID 反查 Antigravity 内置显示名（忽略大小写）。
pub fn display_name_for_model_id(model_id: &str) -> Option<&'static str> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    BUILTIN_ANTIGRAVITY_MODELS
        .iter()
        .find(|(id, _, _, _)| id.eq_ignore_ascii_case(trimmed))
        .map(|(_, label, _, _)| *label)
}

/// 不在内置目录中的显示名 → 模型 ID（agy 实时目录中的别名与 Orchestrator 系列）。
const EXTRA_DISPLAY_ALIASES: [(&str, &str); 6] = [
    ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
    ("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
    ("gemini-4-neon", "Gemini Neon"),
    ("gemini-4-carbon", "Gemini Carbon"),
    ("gemini-helium", "Gemini 4 Helium"),
    ("gemini-4-hydrogen", "Gemini Hydrogen"),
];

/// `~/.gemini/antigravity-cli/settings.json` 解析结果（仅 RedWhisk 关心的字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AntigravitySettingsSnapshot {
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// 从用户 home 读取 `~/.gemini/antigravity-cli/settings.json`。
///
/// 文件不存在、不可读或 JSON 损坏时返回 `None`（best-effort）。
pub fn read_settings_from_home(home_dir: &Path) -> Option<AntigravitySettingsSnapshot> {
    let content = fs::read_to_string(antigravity_settings_path(home_dir)).ok()?;
    parse_settings(&content)
}

/// 解析 settings.json 文本中的 `model` 与 `effort`（纯函数，便于单测）。
pub fn parse_settings(content: &str) -> Option<AntigravitySettingsSnapshot> {
    let value: Value = serde_json::from_str(content).ok()?;
    let object = value.as_object()?;
    let model = non_empty_string(object.get("model")).map(|raw| normalize_model_alias(&raw));
    let effort = non_empty_string(object.get("effort"))
        .or_else(|| non_empty_string(object.get("thought_level")))
        .or_else(|| non_empty_string(object.get("thoughtLevel")));
    Some(AntigravitySettingsSnapshot { model, effort })
}

/// 解析 Antigravity 模型候选并按配置/选中模型标注 `is_default`。
///
/// - `selected_model_id` 为空时从 `home_dir` 下的 `settings.json` 读取默认 `model`；
/// - 文件缺失或损坏时回退内置模型目录，默认项落到首条（`gemini-4-neon`）；
/// - 配置了不在内置目录里的模型时插入首位并标注默认，避免自定义模型被吞掉。
pub fn resolve_models(home_dir: Option<&Path>, selected_model_id: Option<&str>) -> Vec<AgentModel> {
    let settings = home_dir.and_then(read_settings_from_home);
    let selected = selected_model_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(normalize_model_alias)
        .or_else(|| {
            settings
                .as_ref()
                .and_then(|snapshot| snapshot.model.clone())
        });
    let mut models = builtin_models();
    mark_selected(&mut models, selected.as_deref());
    apply_configured_default_effort(
        &mut models,
        settings
            .as_ref()
            .and_then(|snapshot| snapshot.effort.as_deref()),
    );
    models
}

pub(crate) fn apply_configured_default_effort(
    models: &mut [AgentModel],
    configured_effort: Option<&str>,
) {
    let Some(configured) = configured_effort
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return;
    };
    for model in models {
        if model.supported_reasoning_efforts.is_empty() {
            model.default_reasoning_effort = Some(configured.to_string());
        } else if let Some(matched) = model
            .supported_reasoning_efforts
            .iter()
            .find(|effort| effort.eq_ignore_ascii_case(configured))
            .cloned()
        {
            model.default_reasoning_effort = Some(matched);
        }
    }
}

/// 剥离末尾 `(None|Low|Medium|High|XHigh|Extra|Max)` 推理强度后缀（忽略大小写）。
pub(crate) fn strip_trailing_effort_suffix(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(open) = trimmed.rfind('(') {
        let suffix = trimmed[open..]
            .trim_matches(|c| c == '(' || c == ')')
            .to_ascii_lowercase();
        if trimmed.ends_with(')')
            && ["none", "low", "medium", "high", "xhigh", "extra", "max"].contains(&suffix.as_str())
        {
            let prefix = trimmed.get(..open).unwrap_or(trimmed).trim_end();
            if !prefix.is_empty() {
                return prefix;
            }
        }
    }
    trimmed
}

/// agy 的 `settings.json` 可能写入显示名（如 `Orchestrator (Neon)`），而 ACP 只接受模型 ID。
///
/// 已知显示名（内置目录 + Orchestrator）映射为 ID，忽略大小写与末尾推理强度后缀；
/// 未识别的值原样返回（可能已是 ID 或自定义模型）。
pub(crate) fn normalize_model_alias(raw: &str) -> String {
    let trimmed = raw.trim();
    let base = strip_trailing_effort_suffix(trimmed);
    let lowered = base.to_ascii_lowercase();
    for (id, label) in EXTRA_DISPLAY_ALIASES {
        if label.eq_ignore_ascii_case(&lowered) {
            return (*id).to_string();
        }
    }
    for (id, label, _, _) in BUILTIN_ANTIGRAVITY_MODELS.iter() {
        if label.eq_ignore_ascii_case(&lowered) {
            return (*id).to_string();
        }
    }
    trimmed.to_string()
}

fn antigravity_settings_path(home_dir: &Path) -> PathBuf {
    home_dir
        .join(ANTIGRAVITY_GEMINI_DIR)
        .join(ANTIGRAVITY_CLI_DIR)
        .join(ANTIGRAVITY_SETTINGS_FILE)
}

fn non_empty_string(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn builtin_models() -> Vec<AgentModel> {
    BUILTIN_ANTIGRAVITY_MODELS
        .iter()
        .map(
            |(model_id, display_name, default_effort, supported_efforts)| AgentModel {
                model_id: (*model_id).into(),
                wire_model: None,
                display_name: Some((*display_name).into()),
                is_default: None,
                default_reasoning_effort: Some((*default_effort).into()),
                supported_reasoning_efforts: supported_efforts
                    .iter()
                    .map(|effort| (*effort).to_string())
                    .collect(),
                cost_tier: None,
            },
        )
        .collect()
}

pub(crate) fn mark_selected(models: &mut Vec<AgentModel>, selected_model_id: Option<&str>) {
    let selected_model_id = selected_model_id
        .map(str::trim)
        .filter(|model_id| !model_id.is_empty());

    let Some(selected_model_id) = selected_model_id else {
        for (index, model) in models.iter_mut().enumerate() {
            model.is_default = Some(index == 0);
        }
        return;
    };

    let mut did_match = false;
    for model in models.iter_mut() {
        let is_selected = model.model_id == selected_model_id;
        model.is_default = Some(is_selected);
        did_match |= is_selected;
    }
    if !did_match {
        models.insert(
            0,
            AgentModel {
                model_id: selected_model_id.to_string(),
                wire_model: None,
                display_name: display_name_for_model_id(selected_model_id)
                    .map(str::to_string)
                    .or_else(|| Some(selected_model_id.to_string())),
                is_default: Some(true),
                default_reasoning_effort: Some(INSERTED_MODEL_DEFAULT_EFFORT.into()),
                supported_reasoning_efforts: STANDARD_REASONING_EFFORTS
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
                cost_tier: None,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_settings_reads_model_and_effort() {
        let parsed = parse_settings(r#"{"model": "claude-sonnet-5-5", "effort": "high"}"#)
            .expect("valid settings");
        assert_eq!(parsed.model.as_deref(), Some("claude-sonnet-5-5"));
        assert_eq!(parsed.effort.as_deref(), Some("high"));
    }

    #[test]
    fn parse_settings_maps_display_names_to_model_ids() {
        let model = |raw: &str| {
            parse_settings(&format!(r#"{{"model": "{raw}"}}"#))
                .expect("valid")
                .model
                .expect("model")
        };
        assert_eq!(model("Orchestrator (Neon)"), "gemini-pro-orchestrator-neon");
        assert_eq!(model("Orchestrator (Carbon)"), "gemini-pro-orchestrator");
        assert_eq!(model("Claude Sonnet 5.5 (Medium)"), "claude-sonnet-5-5");
        assert_eq!(model("Gemini 4 Neon"), "gemini-4-neon");
        assert_eq!(model("claude-sonnet-5-5"), "claude-sonnet-5-5");
        assert_eq!(model("my-custom-model"), "my-custom-model");
        // 后缀不是强度词、或括号未闭合时不得剥离。
        assert_eq!(model("Gemini 4 Neon (Beta)"), "Gemini 4 Neon (Beta)");
        assert_eq!(model("Gemini 4 Neon (high"), "Gemini 4 Neon (high");
    }

    #[test]
    fn parse_settings_trims_and_ignores_blank_values() {
        let parsed =
            parse_settings(r#"{"model": "  gemini-4-argon  ", "effort": "   "}"#).expect("valid");
        assert_eq!(parsed.model.as_deref(), Some("gemini-4-argon"));
        assert!(parsed.effort.is_none());
    }

    #[test]
    fn parse_settings_returns_none_on_malformed_json_or_non_object() {
        assert!(parse_settings("{broken json").is_none());
        assert!(parse_settings("[]").is_none());
    }

    #[test]
    fn read_settings_from_home_returns_none_when_missing_or_corrupt() {
        let temp = tempfile::tempdir().expect("temp");
        assert!(read_settings_from_home(temp.path()).is_none());

        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("settings.json"), "{not-valid-json").expect("write");
        assert!(read_settings_from_home(temp.path()).is_none());
    }

    #[test]
    fn resolve_models_falls_back_to_builtin_catalog_when_settings_missing_or_corrupt() {
        let temp = tempfile::tempdir().expect("temp");
        let models = resolve_models(Some(temp.path()), None);
        let ids: Vec<&str> = models.iter().map(|m| m.model_id.as_str()).collect();
        assert!(ids.contains(&"gemini-4-neon"));
        assert!(ids.contains(&"gemini-4-carbon"));
        assert!(ids.contains(&"gemini-4-argon"));
        assert!(ids.contains(&"gemini-4-hydrogen"));
        assert!(ids.contains(&"gemini-3.8-flash"));
        assert!(ids.contains(&"claude-opus-5-5"));
        assert!(ids.contains(&"claude-sonnet-5-5"));
        assert!(models
            .iter()
            .all(|m| !m.supported_reasoning_efforts.is_empty()));
        assert_eq!(models[0].model_id, "gemini-4-neon");
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(
            models.iter().filter(|m| m.is_default == Some(true)).count(),
            1
        );

        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(dir.join("settings.json"), "{corrupt").expect("write");
        let after_corrupt = resolve_models(Some(temp.path()), None);
        assert_eq!(after_corrupt, models);
    }

    #[test]
    fn resolve_models_marks_configured_default_and_preserves_custom_model() {
        let temp = tempfile::tempdir().expect("temp");
        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("settings.json"),
            r#"{"model": "claude-opus-5-5", "effort": "medium"}"#,
        )
        .expect("write");

        let models = resolve_models(Some(temp.path()), None);
        let default_model = models
            .iter()
            .find(|m| m.is_default == Some(true))
            .expect("default");
        assert_eq!(default_model.model_id, "claude-opus-5-5");
        assert_eq!(
            models.iter().filter(|m| m.is_default == Some(true)).count(),
            1
        );

        let custom = resolve_models(Some(temp.path()), Some("custom-antigravity-preview"));
        assert_eq!(custom[0].model_id, "custom-antigravity-preview");
        assert_eq!(custom[0].is_default, Some(true));
        assert_eq!(
            custom.iter().filter(|m| m.is_default == Some(true)).count(),
            1
        );
    }

    #[test]
    fn resolve_models_includes_orchestrator_display_names_at_tail_keeping_neon_first() {
        let models = resolve_models(None, None);
        assert_eq!(models[0].model_id, "gemini-4-neon");
        let neon = models
            .iter()
            .find(|m| m.model_id == "gemini-pro-orchestrator-neon")
            .expect("must include gemini-pro-orchestrator-neon");
        assert_eq!(neon.display_name.as_deref(), Some("Orchestrator (Neon)"));
        let carbon = models
            .iter()
            .find(|m| m.model_id == "gemini-pro-orchestrator")
            .expect("must include gemini-pro-orchestrator");
        assert_eq!(
            carbon.display_name.as_deref(),
            Some("Orchestrator (Carbon)")
        );
    }

    #[test]
    fn resolve_models_maps_orchestrator_settings_display_name_to_builtin_entry() {
        let temp = tempfile::tempdir().expect("temp");
        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("settings.json"),
            r#"{"model": "Orchestrator (Neon)"}"#,
        )
        .expect("write");

        let models = resolve_models(Some(temp.path()), None);
        let default_model = models
            .iter()
            .find(|m| m.is_default == Some(true))
            .expect("default");
        assert_eq!(default_model.model_id, "gemini-pro-orchestrator-neon");
        assert_eq!(
            default_model.display_name.as_deref(),
            Some("Orchestrator (Neon)")
        );
        assert_eq!(
            models
                .iter()
                .filter(|m| m.model_id == "gemini-pro-orchestrator-neon")
                .count(),
            1
        );
    }

    #[test]
    fn resolve_models_inserts_custom_model_first_with_id_as_display_name() {
        let custom = resolve_models(None, Some("custom-model-xyz"));
        assert_eq!(custom[0].model_id, "custom-model-xyz");
        assert_eq!(custom[0].display_name.as_deref(), Some("custom-model-xyz"));
        assert_eq!(custom[0].is_default, Some(true));
    }

    #[test]
    fn resolve_models_uses_display_name_for_case_mismatched_builtin_id() {
        let models = resolve_models(None, Some("GEMINI-PRO-ORCHESTRATOR-NEON"));
        assert_eq!(models[0].model_id, "GEMINI-PRO-ORCHESTRATOR-NEON");
        assert_eq!(
            models[0].display_name.as_deref(),
            Some("Orchestrator (Neon)")
        );
        assert_eq!(models[0].is_default, Some(true));
    }
}

#[cfg(test)]
#[path = "antigravity_config_effort_tests.rs"]
mod effort_tests;
