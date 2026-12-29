//! Antigravity ACP 目录解析：`session/new` / `session/load` / `config_option_update`
//! → `Vec<AgentModel>` 与 `Vec<AgentMode>`。

use std::collections::HashSet;

use serde_json::Value;

use crate::agent::antigravity_config;
use crate::agent::antigravity_streaming::effort_guard::merge_models_preserving_efforts;
use crate::types::agent_session_stream::{AgentMode, AgentModel};

const SUPPORTED_MODES: [&str; 5] = ["default", "accept-edits", "auto", "plan", "full-access"];

struct ParsedSessionCatalog {
    catalog: AntigravityCatalog,
    has_config_options: bool,
    has_thought_level_options: bool,
}

/// 从 ACP 握手或配置更新载荷解析出的模型、推理强度与协作模式快照。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AntigravityCatalog {
    pub models: Vec<AgentModel>,
    pub modes: Vec<AgentMode>,
    pub current_model_id: Option<String>,
    pub current_effort: Option<String>,
    pub supported_efforts: Vec<String>,
    pub(super) thought_level_known: bool,
    pub current_mode_id: Option<String>,
}

impl AntigravityCatalog {
    /// 将 `config_option_update` 或 `current_mode_update` 合并进当前目录快照。
    ///
    /// 有任何字段发生变化时返回 `true`；缺字段或非法类型安全忽略。
    pub fn apply_update(&mut self, update: &Value) -> bool {
        let before = self.clone();
        let parsed = parse_session_catalog_internal(update);

        if let Some(model_id) = parsed.catalog.current_model_id {
            self.current_model_id = Some(model_id);
        }
        if parsed.has_config_options {
            self.thought_level_known = true;
            if !parsed.catalog.supported_efforts.is_empty() {
                self.supported_efforts = parsed.catalog.supported_efforts;
                self.current_effort = parsed.catalog.current_effort;
            } else if !parsed.has_thought_level_options && parsed.catalog.current_effort.is_some() {
                self.current_effort = parsed.catalog.current_effort;
            } else {
                self.supported_efforts.clear();
                self.current_effort = None;
            }
        }
        if let Some(mode_id) = parsed.catalog.current_mode_id {
            self.current_mode_id = Some(mode_id);
        }
        if !parsed.catalog.models.is_empty() {
            self.models = merge_models_preserving_efforts(&self.models, parsed.catalog.models);
        }
        if !parsed.catalog.modes.is_empty() {
            self.modes = parsed.catalog.modes;
        }
        if let Some(mode_id) = non_empty_str(update.get("currentModeId")) {
            self.current_mode_id = Some(mode_id);
        }

        self.sync_model_metadata();
        *self != before
    }

    /// 显式更新当前选中模型并同步模型列表默认标记。
    pub fn set_current_model(&mut self, model_id: String) {
        self.current_model_id = Some(model_id);
        self.sync_model_metadata();
    }

    /// 显式更新当前推理强度并同步模型默认推理强度。
    pub fn set_current_effort(&mut self, effort: Option<String>) {
        self.current_effort = effort;
        self.sync_model_metadata();
    }

    /// 显式更新当前协作模式标识。
    pub fn set_current_mode(&mut self, mode_id: String) {
        self.current_mode_id = Some(mode_id);
    }

    /// 返回前端可选的完整协作模式列表（空目录回退默认 5 项，非空目录补齐 `full-access`）。
    pub fn effective_modes(&self) -> Vec<AgentMode> {
        if self.modes.is_empty() {
            return default_antigravity_modes();
        }
        let mut modes = self.modes.clone();
        if !modes.iter().any(|mode| mode.mode_id == "full-access") {
            modes.push(AgentMode {
                mode_id: "full-access".to_string(),
                name: Some("Full Access".to_string()),
            });
        }
        modes
    }

    fn sync_model_metadata(&mut self) {
        if self.models.is_empty() {
            return;
        }
        let current_model = self.current_model_id.as_deref();
        let default_effort = self
            .current_effort
            .clone()
            .or_else(|| self.supported_efforts.first().cloned());
        for (index, model) in self.models.iter_mut().enumerate() {
            let is_current = match current_model {
                Some(selected) => model.model_id == selected,
                None => index == 0,
            };
            model.is_default = Some(is_current);
            if is_current {
                if self.thought_level_known {
                    if self.supported_efforts.is_empty() {
                        model.supported_reasoning_efforts.clear();
                        model.default_reasoning_effort = None;
                        model.supports_reasoning_effort = Some(false);
                    } else {
                        model.supported_reasoning_efforts = self.supported_efforts.clone();
                        model.default_reasoning_effort = default_effort.clone();
                        model.supports_reasoning_effort = Some(true);
                    }
                } else if model.supported_reasoning_efforts.is_empty() {
                    if model.supports_reasoning_effort.is_none() {
                        model.supports_reasoning_effort =
                            antigravity_config::builtin_model_supports_effort(&model.model_id);
                    }
                } else {
                    model.supports_reasoning_effort = Some(true);
                }
            } else if model.supported_reasoning_efforts.is_empty()
                && model.supports_reasoning_effort.is_none()
            {
                model.supports_reasoning_effort =
                    antigravity_config::builtin_model_supports_effort(&model.model_id);
            }
        }
    }
}

/// 判断给定 `mode_id` 是否属于 Antigravity 支持的协作模式。
pub fn is_supported_antigravity_mode(mode_id: &str) -> bool {
    SUPPORTED_MODES.contains(&mode_id.trim())
}

/// 返回 Antigravity 默认支持的协作模式列表。
pub fn default_antigravity_modes() -> Vec<AgentMode> {
    SUPPORTED_MODES
        .iter()
        .map(|mode_id| AgentMode {
            mode_id: (*mode_id).to_string(),
            name: default_mode_label(mode_id).map(str::to_string),
        })
        .collect()
}

/// 从 `session/new` / `session/load` / `config_option_update` 载荷提取完整目录快照。
pub fn parse_session_catalog(payload: &Value) -> AntigravityCatalog {
    parse_session_catalog_internal(payload).catalog
}

fn parse_session_catalog_internal(payload: &Value) -> ParsedSessionCatalog {
    let target = payload.get("update").unwrap_or(payload);
    let mut current_model_id = None;
    let mut current_effort = None;
    let mut current_mode_id = non_empty_str(target.get("currentModeId"));
    let mut model_entries = Vec::new();
    let mut supported_efforts = Vec::new();
    let mut mode_entries = Vec::new();
    let mut has_config_options = false;
    let mut has_thought_level_options = false;

    if let Some(config_options) = target.get("configOptions").and_then(Value::as_array) {
        has_config_options = true;
        for option in config_options {
            let id = non_empty_str(option.get("id")).unwrap_or_default();
            let category = non_empty_str(option.get("category")).unwrap_or_default();
            let key = if !id.is_empty() { id } else { category };
            match key.to_ascii_lowercase().as_str() {
                "model" => {
                    if current_model_id.is_none() {
                        current_model_id = non_empty_str(option.get("currentValue"));
                    }
                    collect_select_options(option.get("options"), &mut model_entries);
                }
                "thought_level" | "reasoning_effort" => {
                    if option.get("options").and_then(Value::as_array).is_some() {
                        has_thought_level_options = true;
                    }
                    if current_effort.is_none() {
                        current_effort = non_empty_str(option.get("currentValue"));
                    }
                    let mut raw_efforts = Vec::new();
                    collect_select_options(option.get("options"), &mut raw_efforts);
                    push_unique_strings(
                        raw_efforts.into_iter().map(|entry| entry.id),
                        &mut supported_efforts,
                    );
                }
                "mode" => {
                    if current_mode_id.is_none() {
                        current_mode_id = non_empty_str(option.get("currentValue"));
                    }
                    collect_select_options(option.get("options"), &mut mode_entries);
                }
                _ => {}
            }
        }
    }

    if let Some(models_value) = target.get("models") {
        if current_model_id.is_none() {
            current_model_id = non_empty_str(models_value.get("currentModelId"));
        }
        if model_entries.is_empty() {
            collect_model_entries(models_value, &mut model_entries);
        }
    }

    if let Some(modes_value) = target.get("modes") {
        if current_mode_id.is_none() {
            current_mode_id = non_empty_str(modes_value.get("currentModeId"));
        }
        if mode_entries.is_empty() {
            collect_mode_entries(modes_value, &mut mode_entries);
        }
    }

    let thought_level_known = has_config_options;
    let models = build_models(
        model_entries,
        current_model_id.as_deref(),
        current_effort.as_deref(),
        &supported_efforts,
        thought_level_known,
    );
    let modes = build_modes(mode_entries);

    ParsedSessionCatalog {
        catalog: AntigravityCatalog {
            models,
            modes,
            current_model_id,
            current_effort,
            supported_efforts,
            thought_level_known,
            current_mode_id,
        },
        has_config_options,
        has_thought_level_options,
    }
}

/// 仅提取模型列表的便捷入口。
pub fn parse_models_from_payload(payload: &Value) -> Vec<AgentModel> {
    parse_session_catalog(payload).models
}

/// 仅提取协作模式列表的便捷入口。
pub fn parse_modes_from_payload(payload: &Value) -> Vec<AgentMode> {
    parse_session_catalog(payload).modes
}

struct ParsedEntry {
    id: String,
    name: Option<String>,
    default_effort: Option<String>,
    supported_efforts: Vec<String>,
}

fn collect_select_options(options: Option<&Value>, out: &mut Vec<ParsedEntry>) {
    let Some(items) = options.and_then(Value::as_array) else {
        return;
    };
    for item in items {
        if let Some(nested) = item.get("options").and_then(Value::as_array) {
            for child in nested {
                push_select_entry(child, out);
            }
            continue;
        }
        push_select_entry(item, out);
    }
}

fn push_select_entry(item: &Value, out: &mut Vec<ParsedEntry>) {
    let Some(id) = non_empty_str(item.get("value")).or_else(|| non_empty_str(item.get("id")))
    else {
        return;
    };
    let name = non_empty_str(item.get("name"))
        .or_else(|| non_empty_str(item.get("displayName")))
        .or_else(|| non_empty_str(item.get("label")));
    out.push(ParsedEntry {
        id,
        name,
        default_effort: None,
        supported_efforts: Vec::new(),
    });
}

fn collect_model_entries(models_value: &Value, out: &mut Vec<ParsedEntry>) {
    let list = models_value
        .get("availableModels")
        .and_then(Value::as_array)
        .or_else(|| models_value.as_array());
    let Some(items) = list else {
        return;
    };
    for item in items {
        let Some(id) = non_empty_str(item.get("modelId"))
            .or_else(|| non_empty_str(item.get("id")))
            .or_else(|| non_empty_str(item.get("value")))
        else {
            continue;
        };
        let name =
            non_empty_str(item.get("name")).or_else(|| non_empty_str(item.get("displayName")));
        let default_effort = non_empty_str(item.get("defaultReasoningEffort"));
        let mut supported_efforts = Vec::new();
        if let Some(efforts) = item
            .get("supportedReasoningEfforts")
            .and_then(Value::as_array)
        {
            push_unique_strings(
                efforts
                    .iter()
                    .filter_map(|value| non_empty_str(Some(value))),
                &mut supported_efforts,
            );
        }
        out.push(ParsedEntry {
            id,
            name,
            default_effort,
            supported_efforts,
        });
    }
}

fn collect_mode_entries(modes_value: &Value, out: &mut Vec<ParsedEntry>) {
    let list = modes_value
        .get("availableModes")
        .and_then(Value::as_array)
        .or_else(|| modes_value.as_array());
    let Some(items) = list else {
        return;
    };
    for item in items {
        let Some(id) = non_empty_str(item.get("id"))
            .or_else(|| non_empty_str(item.get("modeId")))
            .or_else(|| non_empty_str(item.get("value")))
        else {
            continue;
        };
        let name =
            non_empty_str(item.get("name")).or_else(|| non_empty_str(item.get("displayName")));
        out.push(ParsedEntry {
            id,
            name,
            default_effort: None,
            supported_efforts: Vec::new(),
        });
    }
}

fn build_models(
    entries: Vec<ParsedEntry>,
    current_model_id: Option<&str>,
    current_effort: Option<&str>,
    global_efforts: &[String],
    thought_level_known: bool,
) -> Vec<AgentModel> {
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for entry in entries {
        if !seen.insert(entry.id.clone()) {
            continue;
        }
        let is_current = match current_model_id {
            Some(selected) => entry.id == selected,
            None => models.is_empty(),
        };
        let (supported, default_effort, supports_reasoning_effort) =
            if !entry.supported_efforts.is_empty() {
                let default = entry
                    .default_effort
                    .or_else(|| {
                        if is_current {
                            current_effort.map(str::to_string)
                        } else {
                            None
                        }
                    })
                    .or_else(|| entry.supported_efforts.first().cloned());
                (entry.supported_efforts, default, Some(true))
            } else if is_current && thought_level_known {
                if global_efforts.is_empty() {
                    (Vec::new(), None, Some(false))
                } else {
                    let default = entry
                        .default_effort
                        .or_else(|| current_effort.map(str::to_string))
                        .or_else(|| global_efforts.first().cloned());
                    (global_efforts.to_vec(), default, Some(true))
                }
            } else {
                let supports = antigravity_config::builtin_model_supports_effort(&entry.id);
                (Vec::new(), entry.default_effort, supports)
            };
        let display_name = entry.name.or_else(|| Some(entry.id.clone()));
        models.push(AgentModel {
            model_id: entry.id,
            wire_model: None,
            display_name,
            is_default: Some(is_current),
            default_reasoning_effort: default_effort,
            supported_reasoning_efforts: supported,
            supports_reasoning_effort,
            cost_tier: None,
        });
    }
    models
}

fn build_modes(entries: Vec<ParsedEntry>) -> Vec<AgentMode> {
    let mut seen = HashSet::new();
    let mut modes = Vec::new();
    for entry in entries {
        if !seen.insert(entry.id.clone()) {
            continue;
        }
        let name = entry
            .name
            .or_else(|| default_mode_label(&entry.id).map(str::to_string));
        modes.push(AgentMode {
            mode_id: entry.id,
            name,
        });
    }
    modes
}

fn default_mode_label(mode_id: &str) -> Option<&'static str> {
    match mode_id {
        "default" => Some("Default"),
        "accept-edits" => Some("Accept Edits"),
        "auto" => Some("Auto"),
        "plan" => Some("Plan"),
        "full-access" => Some("Full Access"),
        _ => None,
    }
}

fn push_unique_strings(values: impl IntoIterator<Item = String>, out: &mut Vec<String>) {
    for value in values {
        if !out.contains(&value) {
            out.push(value);
        }
    }
}

fn non_empty_str(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
