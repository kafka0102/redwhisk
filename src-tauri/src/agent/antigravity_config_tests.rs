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
    assert!(ids.contains(&"gemini-pro-orchestrator-neon"));
    assert!(ids.contains(&"gemini-pro-orchestrator"));
    for model in &models {
        if matches!(
            model.model_id.as_str(),
            "gemini-pro-orchestrator-neon" | "gemini-pro-orchestrator"
        ) {
            assert!(
                model.supported_reasoning_efforts.is_empty(),
                "{} must not advertise reasoning efforts",
                model.model_id
            );
            assert_eq!(model.default_reasoning_effort, None);
            assert_eq!(model.supports_reasoning_effort, Some(false));
        } else {
            assert!(
                !model.supported_reasoning_efforts.is_empty(),
                "{} must keep reasoning efforts",
                model.model_id
            );
            assert_eq!(model.supports_reasoning_effort, Some(true));
        }
    }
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
    assert!(neon.supported_reasoning_efforts.is_empty());
    assert_eq!(neon.default_reasoning_effort, None);
    let carbon = models
        .iter()
        .find(|m| m.model_id == "gemini-pro-orchestrator")
        .expect("must include gemini-pro-orchestrator");
    assert_eq!(
        carbon.display_name.as_deref(),
        Some("Orchestrator (Carbon)")
    );
    assert!(carbon.supported_reasoning_efforts.is_empty());
    assert_eq!(carbon.default_reasoning_effort, None);
}

#[test]
fn resolve_models_maps_orchestrator_settings_display_name_to_builtin_entry() {
    let temp = tempfile::tempdir().expect("temp");
    let dir = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("dir");
    fs::write(
        dir.join("settings.json"),
        r#"{"model": "Orchestrator (Neon)", "effort": "high"}"#,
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
    assert!(default_model.supported_reasoning_efforts.is_empty());
    assert_eq!(default_model.default_reasoning_effort, None);
    assert_eq!(default_model.supports_reasoning_effort, Some(false));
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
    assert_eq!(models[0].supports_reasoning_effort, Some(false));
    assert_eq!(models[0].default_reasoning_effort, None);
    assert!(models[0].supported_reasoning_efforts.is_empty());
}

#[test]
fn builtin_model_supports_effort_reports_orchestrator_false_and_multi_effort_true() {
    assert_eq!(
        builtin_model_supports_effort("gemini-pro-orchestrator-neon"),
        Some(false)
    );
    assert_eq!(
        builtin_model_supports_effort("GEMINI-PRO-ORCHESTRATOR"),
        Some(false)
    );
    assert_eq!(builtin_model_supports_effort("gemini-4-neon"), Some(true));
    assert_eq!(builtin_model_supports_effort("unknown-model"), None);
    assert_eq!(builtin_model_supports_effort("   "), None);
}
