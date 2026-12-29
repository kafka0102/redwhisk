//! `catalog` 纯函数与增量更新单测。

use super::*;
use serde_json::json;

#[test]
fn parses_config_options_for_models_thought_level_and_modes() {
    let payload = json!({
        "sessionId": "agy-1",
        "configOptions": [
            {
                "id": "model",
                "name": "Model",
                "type": "select",
                "currentValue": "claude-opus-5-5",
                "options": [
                    { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                    { "value": "claude-opus-5-5", "name": "Claude Opus 5.5" },
                    { "value": "gemini-4-neon", "name": "Duplicate Ignored" }
                ]
            },
            {
                "id": "thought_level",
                "name": "Thought Level",
                "type": "select",
                "currentValue": "high",
                "options": [
                    { "value": "low", "name": "Low" },
                    { "value": "medium", "name": "Medium" },
                    { "value": "high", "name": "High" }
                ]
            },
            {
                "id": "mode",
                "name": "Mode",
                "type": "select",
                "currentValue": "accept-edits",
                "options": [
                    { "value": "default", "name": "Default" },
                    { "value": "accept-edits", "name": "Accept Edits" },
                    { "value": "auto", "name": "Auto" },
                    { "value": "plan", "name": "Plan" }
                ]
            }
        ]
    });

    let catalog = parse_session_catalog(&payload);
    assert_eq!(catalog.current_model_id.as_deref(), Some("claude-opus-5-5"));
    assert_eq!(catalog.current_effort.as_deref(), Some("high"));
    assert_eq!(catalog.current_mode_id.as_deref(), Some("accept-edits"));
    assert_eq!(catalog.supported_efforts, vec!["low", "medium", "high"]);

    assert_eq!(catalog.models.len(), 2);
    assert!(catalog.thought_level_known);
    assert_eq!(catalog.models[0].model_id, "gemini-4-neon");
    assert_eq!(
        catalog.models[0].display_name.as_deref(),
        Some("Gemini 4 Neon")
    );
    assert_eq!(catalog.models[0].is_default, Some(false));
    assert_eq!(catalog.models[0].default_reasoning_effort, None);
    assert!(catalog.models[0].supported_reasoning_efforts.is_empty());
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));

    assert_eq!(catalog.models[1].model_id, "claude-opus-5-5");
    assert_eq!(catalog.models[1].is_default, Some(true));
    assert_eq!(
        catalog.models[1].default_reasoning_effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        catalog.models[1].supported_reasoning_efforts,
        vec!["low", "medium", "high"]
    );
    assert_eq!(catalog.models[1].supports_reasoning_effort, Some(true));

    assert_eq!(
        catalog.modes,
        vec![
            AgentMode {
                mode_id: "default".into(),
                name: Some("Default".into()),
            },
            AgentMode {
                mode_id: "accept-edits".into(),
                name: Some("Accept Edits".into()),
            },
            AgentMode {
                mode_id: "auto".into(),
                name: Some("Auto".into()),
            },
            AgentMode {
                mode_id: "plan".into(),
                name: Some("Plan".into()),
            },
        ]
    );
}

#[test]
fn parses_grouped_config_options_and_models_modes_fallback() {
    let grouped = json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-carbon",
                "options": [
                    {
                        "group": "Gemini",
                        "options": [
                            { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                            { "value": "gemini-4-carbon", "name": "Gemini 4 Carbon" }
                        ]
                    }
                ]
            }
        ],
        "modes": {
            "currentModeId": "plan",
            "availableModes": [
                { "id": "default" },
                { "id": "accept-edits" },
                { "id": "auto" },
                { "id": "plan", "name": "Plan Mode" }
            ]
        }
    });

    let catalog = parse_session_catalog(&grouped);
    assert_eq!(catalog.models.len(), 2);
    assert_eq!(catalog.models[1].model_id, "gemini-4-carbon");
    assert_eq!(catalog.models[1].is_default, Some(true));
    assert_eq!(catalog.current_mode_id.as_deref(), Some("plan"));
    assert_eq!(catalog.modes.len(), 4);
    assert_eq!(catalog.modes[0].name.as_deref(), Some("Default"));
    assert_eq!(catalog.modes[1].name.as_deref(), Some("Accept Edits"));
    assert_eq!(catalog.modes[3].name.as_deref(), Some("Plan Mode"));

    let legacy_models = json!({
        "models": {
            "currentModelId": "gemini-3.8-flash",
            "availableModels": [
                {
                    "modelId": "gemini-3.8-flash",
                    "name": "Gemini 3.8 Flash",
                    "defaultReasoningEffort": "medium",
                    "supportedReasoningEfforts": ["low", "medium"]
                }
            ]
        }
    });
    let parsed_models = parse_models_from_payload(&legacy_models);
    assert_eq!(parsed_models.len(), 1);
    assert_eq!(parsed_models[0].model_id, "gemini-3.8-flash");
    assert_eq!(parsed_models[0].is_default, Some(true));
    assert_eq!(
        parsed_models[0].default_reasoning_effort.as_deref(),
        Some("medium")
    );
    assert_eq!(
        parsed_models[0].supported_reasoning_efforts,
        vec!["low", "medium"]
    );
}

#[test]
fn applies_config_option_update_and_current_mode_update() {
    let mut catalog = parse_session_catalog(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-neon",
                "options": [
                    { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                    { "value": "gemini-4-argon", "name": "Gemini 4 Argon" }
                ]
            },
            {
                "id": "thought_level",
                "currentValue": "low",
                "options": [
                    { "value": "low", "name": "Low" },
                    { "value": "high", "name": "High" }
                ]
            }
        ]
    }));

    let changed = catalog.apply_update(&json!({
        "sessionUpdate": "config_option_update",
        "configOptions": [
            { "id": "model", "currentValue": "gemini-4-argon" },
            { "id": "thought_level", "currentValue": "high" }
        ]
    }));
    assert!(changed);
    assert_eq!(catalog.current_model_id.as_deref(), Some("gemini-4-argon"));
    assert_eq!(catalog.current_effort.as_deref(), Some("high"));
    assert_eq!(catalog.models[0].is_default, Some(false));
    assert_eq!(catalog.models[1].is_default, Some(true));
    assert_eq!(
        catalog.models[1].default_reasoning_effort.as_deref(),
        Some("high")
    );

    assert!(catalog.apply_update(&json!({
        "sessionUpdate": "current_mode_update",
        "currentModeId": "auto"
    })));
    assert_eq!(catalog.current_mode_id.as_deref(), Some("auto"));
}

#[test]
fn degrades_safely_on_missing_or_malformed_fields() {
    for malformed in [
        Value::Null,
        json!(123),
        json!("broken"),
        json!({}),
        json!({ "configOptions": "not-an-array", "models": 42, "modes": true }),
        json!({
            "configOptions": [
                { "id": "model", "currentValue": "   ", "options": [null, {}, { "value": "" }] },
                { "id": "mode", "options": [{ "value": 99 }] }
            ]
        }),
    ] {
        let catalog = parse_session_catalog(&malformed);
        assert!(catalog.models.is_empty());
        assert!(catalog.modes.is_empty());
        assert!(parse_modes_from_payload(&malformed).is_empty());
    }

    assert!(is_supported_antigravity_mode("default"));
    assert!(is_supported_antigravity_mode("accept-edits"));
    assert!(is_supported_antigravity_mode("auto"));
    assert!(is_supported_antigravity_mode("plan"));
    assert!(is_supported_antigravity_mode("full-access"));
    assert!(!is_supported_antigravity_mode("unknown-mode"));
}

#[test]
fn apply_update_clears_efforts_when_config_options_omit_or_empty_thought_level() {
    let mut catalog = parse_session_catalog(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-neon",
                "options": [
                    { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                    { "value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" },
                    { "value": "gemini-pro-orchestrator", "name": "Orchestrator (Carbon)" }
                ]
            },
            {
                "id": "thought_level",
                "currentValue": "high",
                "options": [
                    { "value": "low", "name": "Low" },
                    { "value": "high", "name": "High" }
                ]
            }
        ]
    }));
    assert!(catalog.thought_level_known);
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));
    assert_eq!(catalog.models[1].supports_reasoning_effort, Some(false));
    assert!(catalog.models[1].supported_reasoning_efforts.is_empty());
    assert_eq!(catalog.models[2].supports_reasoning_effort, Some(false));

    let changed = catalog.apply_update(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-pro-orchestrator-neon",
                "options": [
                    { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                    { "value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" }
                ]
            }
        ]
    }));
    assert!(changed);
    assert!(catalog.thought_level_known);
    assert!(catalog.supported_efforts.is_empty());
    assert_eq!(catalog.current_effort, None);
    assert_eq!(catalog.models[1].supports_reasoning_effort, Some(false));
    assert!(catalog.models[1].supported_reasoning_efforts.is_empty());
    assert_eq!(catalog.models[1].default_reasoning_effort, None);
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));
    assert_eq!(
        catalog.models[0].supported_reasoning_efforts,
        vec!["low", "high"]
    );
    assert_eq!(
        catalog.models[0].default_reasoning_effort.as_deref(),
        Some("high")
    );

    // Restore thought_level and verify explicit empty options also clear state.
    catalog.apply_update(&json!({
        "configOptions": [
            { "id": "model", "currentValue": "gemini-4-neon" },
            { "id": "thought_level", "currentValue": "low", "options": [{ "value": "low" }] }
        ]
    }));
    assert_eq!(catalog.current_effort.as_deref(), Some("low"));
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));
    assert_eq!(catalog.models[0].supported_reasoning_efforts, vec!["low"]);

    let cleared = catalog.apply_update(&json!({
        "configOptions": [
            { "id": "model", "currentValue": "gemini-pro-orchestrator-neon" },
            { "id": "thought_level", "currentValue": "low", "options": [] }
        ]
    }));
    assert!(cleared);
    assert!(catalog.supported_efforts.is_empty());
    assert_eq!(catalog.current_effort, None);
    assert_eq!(catalog.models[0].supported_reasoning_efforts, vec!["low"]);
    assert_eq!(
        catalog.models[0].default_reasoning_effort.as_deref(),
        Some("low")
    );
    assert_eq!(catalog.models[1].supports_reasoning_effort, Some(false));
}

#[test]
fn apply_update_with_null_options_preserves_efforts_and_bare_thought_level_clears_them() {
    let mut catalog = parse_session_catalog(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-neon",
                "options": [{ "value": "gemini-4-neon", "name": "Gemini 4 Neon" }]
            },
            {
                "id": "thought_level",
                "currentValue": "low",
                "options": [{ "value": "low" }, { "value": "high" }]
            }
        ]
    }));

    assert!(catalog.apply_update(&json!({
        "configOptions": [
            { "id": "thought_level", "currentValue": "high", "options": null }
        ]
    })));
    assert_eq!(catalog.supported_efforts, vec!["low", "high"]);
    assert_eq!(catalog.current_effort.as_deref(), Some("high"));
    assert_eq!(
        catalog.models[0].supported_reasoning_efforts,
        vec!["low", "high"]
    );
    assert_eq!(
        catalog.models[0].default_reasoning_effort.as_deref(),
        Some("high")
    );
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));

    assert!(catalog.apply_update(&json!({
        "configOptions": [{ "id": "thought_level" }]
    })));
    assert!(catalog.supported_efforts.is_empty());
    assert_eq!(catalog.current_effort, None);
    assert!(catalog.models[0].supported_reasoning_efforts.is_empty());
    assert_eq!(catalog.models[0].default_reasoning_effort, None);
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(false));
}

#[test]
fn models_only_payload_does_not_mark_current_builtin_model_unsupported() {
    let catalog = parse_session_catalog(&json!({
        "models": {
            "currentModelId": "gemini-4-neon",
            "availableModels": [
                { "modelId": "gemini-4-neon", "name": "Gemini 4 Neon" },
                { "modelId": "custom-unknown", "name": "Custom Unknown" }
            ]
        }
    }));
    assert!(!catalog.thought_level_known);
    assert_eq!(catalog.models[0].is_default, Some(true));
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(true));
    assert_eq!(catalog.models[1].supports_reasoning_effort, None);
}

#[test]
fn switching_away_preserves_observed_unsupported_status_on_custom_model() {
    let mut catalog = parse_session_catalog(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "custom-no-effort",
                "options": [
                    { "value": "custom-no-effort", "name": "Custom No Effort" },
                    { "value": "custom-other", "name": "Custom Other" }
                ]
            }
        ]
    }));
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(false));

    catalog.set_current_model("custom-other".into());
    assert_eq!(catalog.models[0].is_default, Some(false));
    assert_eq!(catalog.models[0].supports_reasoning_effort, Some(false));
}

#[test]
fn build_models_resolves_default_effort_fallbacks_without_collisions() {
    let catalog = parse_session_catalog(&json!({
        "configOptions": [
            { "id": "thought_level", "currentValue": "high", "options": null }
        ],
        "models": {
            "currentModelId": "m-current",
            "availableModels": [
                {
                    "modelId": "m-current",
                    "supportedReasoningEfforts": ["low", "high"]
                },
                {
                    "modelId": "m-other",
                    "supportedReasoningEfforts": ["low", "high"]
                }
            ]
        }
    }));
    assert_eq!(
        catalog.models[0].default_reasoning_effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        catalog.models[1].default_reasoning_effort.as_deref(),
        Some("low")
    );

    let fallback_first = parse_session_catalog(&json!({
        "configOptions": [
            {
                "id": "model",
                "currentValue": "gemini-4-neon",
                "options": [{ "value": "gemini-4-neon" }]
            },
            {
                "id": "thought_level",
                "options": [{ "value": "low" }, { "value": "high" }]
            }
        ]
    }));
    assert_eq!(fallback_first.current_effort, None);
    assert_eq!(
        fallback_first.models[0].default_reasoning_effort.as_deref(),
        Some("low")
    );
    assert_eq!(
        fallback_first.models[0].supported_reasoning_efforts,
        vec!["low", "high"]
    );
    assert_eq!(
        fallback_first.models[0].supports_reasoning_effort,
        Some(true)
    );
}
