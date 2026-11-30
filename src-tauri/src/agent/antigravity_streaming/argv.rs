//! Antigravity ACP 结构化启动参数（`agy acp`）。

pub const ANTIGRAVITY_FALLBACK_BINARY: &str = "agy";
pub const ANTIGRAVITY_ACP_SUBCOMMAND: &str = "acp";
pub const ANTIGRAVITY_DANGEROUS_FLAG: &str = "--dangerously-skip-permissions";

const FULL_ACCESS_MODE: &str = "full-access";

/// 构造 `agy acp` 运行时参数。
///
/// 仅在 `dangerous` 为真或 `mode_id == Some("full-access")` 时追加
/// `--dangerously-skip-permissions`，其余情况只返回 `["acp"]`。
pub fn build_antigravity_acp_args(dangerous: bool, mode_id: Option<&str>) -> Vec<String> {
    let mut args = vec![ANTIGRAVITY_ACP_SUBCOMMAND.to_string()];
    if dangerous || mode_id.map(str::trim) == Some(FULL_ACCESS_MODE) {
        args.push(ANTIGRAVITY_DANGEROUS_FLAG.to_string());
    }
    args
}

/// 将原始命令规范化为 `<program> acp` 快照，剥离 TUI 或无关参数。
pub fn build_antigravity_structured_command_snapshot(raw_command: &str) -> String {
    let program = raw_command
        .split_whitespace()
        .next()
        .filter(|part| !part.is_empty() && !part.starts_with('-'))
        .unwrap_or(ANTIGRAVITY_FALLBACK_BINARY);
    format!("{program} {ANTIGRAVITY_ACP_SUBCOMMAND}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_antigravity_acp_args_for_permission_modes() {
        assert_eq!(build_antigravity_acp_args(false, Some("auto")), vec!["acp"]);
        assert_eq!(build_antigravity_acp_args(false, None), vec!["acp"]);
        assert_eq!(build_antigravity_acp_args(false, Some("plan")), vec!["acp"]);
        assert_eq!(
            build_antigravity_acp_args(false, Some("default")),
            vec!["acp"]
        );
        assert_eq!(
            build_antigravity_acp_args(true, Some("auto")),
            vec!["acp", "--dangerously-skip-permissions"]
        );
        assert_eq!(
            build_antigravity_acp_args(false, Some("full-access")),
            vec!["acp", "--dangerously-skip-permissions"]
        );
        assert_eq!(
            build_antigravity_acp_args(true, Some("full-access")),
            vec!["acp", "--dangerously-skip-permissions"]
        );
    }

    #[test]
    fn structured_command_snapshot_keeps_program_and_forces_acp_subcommand() {
        assert_eq!(build_antigravity_structured_command_snapshot(""), "agy acp");
        assert_eq!(
            build_antigravity_structured_command_snapshot("   "),
            "agy acp"
        );
        assert_eq!(
            build_antigravity_structured_command_snapshot("agy"),
            "agy acp"
        );
        assert_eq!(
            build_antigravity_structured_command_snapshot("  /opt/bin/agy --mode plan  "),
            "/opt/bin/agy acp"
        );
        assert_eq!(
            build_antigravity_structured_command_snapshot("agy -p --output-format stream-json"),
            "agy acp"
        );
        assert_eq!(
            build_antigravity_structured_command_snapshot("--flag-only"),
            "agy acp"
        );
    }
}
