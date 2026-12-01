//! OpenCode descriptor 单测（从 `provider_descriptor_tests.rs` 拆出，控制单文件行数）。

use super::*;

#[test]
fn opencode_tui_launch_overrides_injects_standalone_and_config_env_when_model_given() {
    let overrides =
        OpenCodeDescriptor.tui_launch_overrides("opencode", Some("opencode/glm-5-free"));
    assert_eq!(overrides.command, "opencode --standalone");
    assert!(!overrides.command.contains(" -m "));
    assert_eq!(
        overrides.extra_env,
        vec![(
            "OPENCODE_CONFIG_CONTENT".to_string(),
            r#"{"model":"opencode/glm-5-free"}"#.to_string(),
        )]
    );

    let no_model = OpenCodeDescriptor.tui_launch_overrides("opencode", None);
    assert_eq!(no_model.command, "opencode");
    assert!(no_model.extra_env.is_empty());
}

#[test]
fn opencode_tui_full_access_or_dangerous_appends_auto() {
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("opencode", "full-access", false),
        "opencode --auto"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("opencode", "auto", true),
        "opencode --auto"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("  opencode  ", "full-access", true),
        "opencode --auto"
    );
}

#[test]
fn opencode_tui_safe_mode_trims_only_without_auto() {
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("  opencode  ", "auto", false),
        "opencode"
    );
}

#[test]
fn opencode_tui_does_not_inject_run_or_format() {
    let command = OpenCodeDescriptor.build_tui_command_snapshot("opencode", "full-access", true);
    assert!(!command.split_whitespace().any(|part| part == "run"));
    assert!(!command.contains("--format"));
}

#[test]
fn opencode_tui_preserves_user_args_and_does_not_duplicate_auto() {
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("opencode --auto", "full-access", true),
        "opencode --auto"
    );
    assert_eq!(
        OpenCodeDescriptor.build_tui_command_snapshot("opencode --model foo", "full-access", false),
        "opencode --model foo --auto"
    );
}

#[test]
fn opencode_bypass_snapshot_appends_auto() {
    assert_eq!(
        OpenCodeDescriptor.build_command_snapshot_with_bypass("opencode"),
        "opencode --auto"
    );
    assert_eq!(
        OpenCodeDescriptor.build_command_snapshot_with_bypass("opencode --auto"),
        "opencode --auto"
    );
}

#[test]
fn opencode_ui_capabilities_enable_model_switching() {
    let opencode = OpenCodeDescriptor.ui_capabilities();
    assert_eq!(opencode.model_type_label, "OpenCode");
    assert!(opencode.can_show_model);
    assert!(opencode.supports_model_switching);
    assert!(!opencode.supports_reasoning_effort);
    assert!(!opencode.supports_modes);
    assert!(opencode.supports_tui_resume);
    let temp = tempfile::tempdir().expect("temp");
    assert!(!OpenCodeDescriptor.is_model_list_read_only(temp.path()));
}

#[test]
fn opencode_launch_snapshot_includes_run_format_json() {
    assert_eq!(
        OpenCodeDescriptor.build_launch_command_snapshot("opencode"),
        "opencode run --format json"
    );
    assert_eq!(
        OpenCodeDescriptor.build_launch_command_snapshot("  opencode  "),
        "opencode run --format json"
    );
}

#[test]
fn opencode_launch_snapshot_does_not_duplicate_run_or_format() {
    assert_eq!(
        OpenCodeDescriptor.build_launch_command_snapshot("opencode run --format json"),
        "opencode run --format json"
    );
    assert_eq!(
        OpenCodeDescriptor.build_launch_command_snapshot("opencode run"),
        "opencode run --format json"
    );
}

#[test]
fn opencode_launch_snapshot_does_not_inject_command_flag() {
    let command = OpenCodeDescriptor.build_launch_command_snapshot("opencode");
    assert!(!command.split_whitespace().any(|part| part == "--command"));
    assert!(command.contains("run"));
    assert!(command.contains("--format"));
    assert!(command.contains("json"));
}
