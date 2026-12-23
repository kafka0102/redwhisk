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
    assert!(models
        .iter()
        .all(|m| m.default_reasoning_effort.as_deref() == Some("high")));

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
fn apply_configured_default_effort_sets_value_when_supported_list_is_empty() {
    let mut models = vec![AgentModel {
        model_id: "bare-model".into(),
        wire_model: None,
        display_name: None,
        is_default: Some(true),
        default_reasoning_effort: None,
        supported_reasoning_efforts: Vec::new(),
        cost_tier: None,
    }];

    apply_configured_default_effort(&mut models, Some("high"));
    assert_eq!(models[0].default_reasoning_effort.as_deref(), Some("high"));

    apply_configured_default_effort(&mut models, Some("   "));
    assert_eq!(models[0].default_reasoning_effort.as_deref(), Some("high"));

    apply_configured_default_effort(&mut models, None);
    assert_eq!(models[0].default_reasoning_effort.as_deref(), Some("high"));
}
