use std::fs;

use super::*;

#[test]
fn resolve_models_normalizes_display_name_selected_model_id() {
    let models = resolve_models(None, Some("Orchestrator (Neon)"));
    let default = models
        .iter()
        .find(|m| m.is_default == Some(true))
        .expect("default model");
    assert_eq!(default.model_id, "gemini-pro-orchestrator-neon");
    assert_eq!(default.display_name.as_deref(), Some("Orchestrator (Neon)"));
    assert_eq!(
        models
            .iter()
            .filter(|m| m.model_id == "gemini-pro-orchestrator-neon")
            .count(),
        1
    );
}

#[test]
fn resolve_models_applies_supported_configured_effort_and_ignores_unsupported_value() {
    let temp = tempfile::tempdir().expect("temp");
    let dir = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("dir");
    fs::write(
        dir.join("settings.json"),
        r#"{"model": "gemini-4-argon", "effort": "HIGH"}"#,
    )
    .expect("write");

    let models = resolve_models(Some(temp.path()), None);
    for model in &models {
        if matches!(
            model.model_id.as_str(),
            "gemini-pro-orchestrator-neon" | "gemini-pro-orchestrator"
        ) {
            assert_eq!(model.default_reasoning_effort, None);
            assert!(model.supported_reasoning_efforts.is_empty());
            assert_eq!(model.supports_reasoning_effort, Some(false));
        } else {
            assert_eq!(model.default_reasoning_effort.as_deref(), Some("high"));
            assert_eq!(model.supports_reasoning_effort, Some(true));
        }
    }

    // 不支持的 effort 值不得污染目录中的 default_reasoning_effort
    fs::write(
        dir.join("settings.json"),
        r#"{"model": "gemini-4-argon", "effort": "ultra"}"#,
    )
    .expect("write");
    let unchanged = resolve_models(Some(temp.path()), None);
    let argon = unchanged
        .iter()
        .find(|m| m.model_id == "gemini-4-argon")
        .expect("argon");
    assert_eq!(argon.default_reasoning_effort.as_deref(), Some("medium"));
}

#[test]
fn apply_configured_default_effort_skips_models_without_effort_support() {
    let mut models = vec![
        AgentModel {
            model_id: "bare-model".into(),
            wire_model: None,
            display_name: None,
            is_default: Some(true),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
        AgentModel {
            model_id: "explicit-disabled".into(),
            wire_model: None,
            display_name: None,
            is_default: Some(false),
            default_reasoning_effort: None,
            supported_reasoning_efforts: vec!["low".into(), "high".into()],
            supports_reasoning_effort: Some(false),
            cost_tier: None,
        },
    ];

    apply_configured_default_effort(&mut models, Some("high"));
    assert_eq!(models[0].default_reasoning_effort, None);
    assert_eq!(models[1].default_reasoning_effort, None);

    apply_configured_default_effort(&mut models, Some("   "));
    assert_eq!(models[0].default_reasoning_effort, None);

    apply_configured_default_effort(&mut models, None);
    assert_eq!(models[0].default_reasoning_effort, None);
}

#[test]
fn resolve_models_builtin_catalog_includes_helium_and_extended_efforts() {
    let models = resolve_models(None, None);
    let helium = models
        .iter()
        .find(|m| m.model_id == "gemini-helium")
        .expect("builtin catalog must include gemini-helium");
    assert_eq!(helium.display_name.as_deref(), Some("Gemini Helium"));
    assert_eq!(helium.default_reasoning_effort.as_deref(), Some("high"));
    assert_eq!(
        helium.supported_reasoning_efforts,
        vec!["low", "medium", "high", "xhigh"]
    );
    assert_eq!(
        display_name_for_model_id("gemini-helium"),
        Some("Gemini Helium")
    );
    assert_eq!(
        display_name_for_model_id("GEMINI-HELIUM"),
        Some("Gemini Helium")
    );

    let neon = models
        .iter()
        .find(|m| m.model_id == "gemini-4-neon")
        .expect("neon");
    assert_eq!(
        neon.supported_reasoning_efforts,
        vec!["low", "medium", "high", "xhigh"]
    );
    let hydrogen = models
        .iter()
        .find(|m| m.model_id == "gemini-4-hydrogen")
        .expect("hydrogen");
    assert_eq!(
        hydrogen.supported_reasoning_efforts,
        vec!["low", "medium", "high", "xhigh"]
    );
}

#[test]
fn normalize_model_alias_maps_helium_hydrogen_and_neon_variants() {
    assert_eq!(
        normalize_model_alias("Gemini Helium (High)"),
        "gemini-helium"
    );
    assert_eq!(
        normalize_model_alias("Gemini Helium (XHigh)"),
        "gemini-helium"
    );
    assert_eq!(normalize_model_alias("Gemini 4 Helium"), "gemini-helium");
    assert_eq!(
        normalize_model_alias("Gemini Hydrogen (High)"),
        "gemini-4-hydrogen"
    );
    assert_eq!(
        normalize_model_alias("Gemini Neon (XHigh)"),
        "gemini-4-neon"
    );
    assert_eq!(normalize_model_alias("(high)"), "(high)");
    assert_eq!(
        parse_settings(r#"{"model": "Gemini Helium (High)"}"#)
            .expect("valid")
            .model
            .as_deref(),
        Some("gemini-helium")
    );
}
