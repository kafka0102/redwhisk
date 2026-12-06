//! Descriptor 命令 snapshot 构造工具（TUI / bypass 参数）。

use std::path::Path;

use crate::agent::claude_config;
use crate::agent::codex_config;
use crate::agent::codex_model_catalog;
use crate::types::agent_session_stream::AgentModel;

use super::{RuntimeConfig, TuiLaunchOverrides};

pub(super) const CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG: &str =
    "--dangerously-bypass-approvals-and-sandbox";
pub(super) const CLAUDE_PERMISSION_MODE_ARG: &str = "--permission-mode";
pub(super) const CLAUDE_BYPASS_PERMISSIONS_MODE: &str = "bypassPermissions";
const CODEX_ASK_FOR_APPROVAL_ARG: &str = "--ask-for-approval";
const CODEX_ON_REQUEST_APPROVAL: &str = "on-request";
const CODEX_SANDBOX_ARG: &str = "--sandbox";
const CODEX_SANDBOX_WORKSPACE_WRITE: &str = "workspace-write";
const CODEX_SANDBOX_READ_ONLY: &str = "read-only";
pub(super) const CODEX_FALLBACK_BINARY: &str = "codex";
pub(super) const CLAUDE_FALLBACK_BINARY: &str = "claude";
pub(super) const OPENCODE_AUTO_ARG: &str = "--auto";
pub(super) const OPENCODE_FALLBACK_BINARY: &str = "opencode";
pub(super) const GROK_ALWAYS_APPROVE_ARG: &str = "--always-approve";
pub(super) const GROK_FALLBACK_BINARY: &str = "grok";
pub(super) const ANTIGRAVITY_DANGEROUS_ARG: &str = "--dangerously-skip-permissions";
const ANTIGRAVITY_MODE_ARG: &str = "--mode";
pub(super) const ANTIGRAVITY_FALLBACK_BINARY: &str = "agy";

/// Codex 交互式 TUI：按 mode/dangerous 映射审批与沙箱，不注入 app-server。
pub(super) fn build_codex_tui_command_snapshot(
    raw_command: &str,
    mode: &str,
    dangerous: bool,
) -> String {
    let trimmed = raw_command.trim();
    match mode {
        "full-access" | "full-auto" => {
            append_missing_args(trimmed, &[CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG])
        }
        "auto" => append_missing_args(
            trimmed,
            &[
                CODEX_ASK_FOR_APPROVAL_ARG,
                CODEX_ON_REQUEST_APPROVAL,
                CODEX_SANDBOX_ARG,
                CODEX_SANDBOX_WORKSPACE_WRITE,
            ],
        ),
        "read-only" | "read_only" => append_missing_args(
            trimmed,
            &[
                CODEX_ASK_FOR_APPROVAL_ARG,
                CODEX_ON_REQUEST_APPROVAL,
                CODEX_SANDBOX_ARG,
                CODEX_SANDBOX_READ_ONLY,
            ],
        ),
        _ if dangerous => append_missing_args(trimmed, &[CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG]),
        _ => trimmed.to_string(),
    }
}

/// Claude 交互式 TUI：按 mode/dangerous 映射 permission-mode，不注入 stream-json / -p。
pub(super) fn build_claude_tui_command_snapshot(
    raw_command: &str,
    mode: &str,
    dangerous: bool,
) -> String {
    let trimmed = raw_command.trim();
    if command_has_arg(trimmed, CLAUDE_PERMISSION_MODE_ARG) {
        return trimmed.to_string();
    }

    if mode == "full-access" || dangerous {
        return append_missing_args(
            trimmed,
            &[CLAUDE_PERMISSION_MODE_ARG, CLAUDE_BYPASS_PERMISSIONS_MODE],
        );
    }

    match mode {
        "plan" | "acceptEdits" | "auto" => {
            append_missing_args(trimmed, &[CLAUDE_PERMISSION_MODE_ARG, mode])
        }
        _ => trimmed.to_string(),
    }
}

/// OpenCode 交互式 TUI：trim；dangerous 或 mode=full-access 追加 `--auto`；
/// 不注入 `run` / `--format`（structured 见 build_opencode_structured_command_snapshot）。
pub(super) fn build_opencode_tui_command_snapshot(
    raw_command: &str,
    mode: &str,
    dangerous: bool,
) -> String {
    let trimmed = raw_command.trim();
    if mode == "full-access" || dangerous {
        append_missing_args(trimmed, &[OPENCODE_AUTO_ARG])
    } else {
        trimmed.to_string()
    }
}

/// Grok 交互式 TUI：trim；`dangerous` 或 mode=full-access 追加 `--always-approve`；
/// 不注入 `-p` / `--output-format` / `agent stdio` 等结构化协议参数。
pub(super) fn build_grok_tui_command_snapshot(
    raw_command: &str,
    mode: &str,
    dangerous: bool,
) -> String {
    let trimmed = raw_command.trim();
    if dangerous || mode == "full-access" {
        append_missing_args(trimmed, &[GROK_ALWAYS_APPROVE_ARG])
    } else {
        trimmed.to_string()
    }
}

/// Antigravity 交互式 TUI：已有 `--dangerously-skip-permissions` 或 `--mode` 保留原参数；
/// `dangerous` 或 `full-access` 追加 `--dangerously-skip-permissions`；
/// `accept-edits` / `auto` / `plan` 追加 `--mode <mode>`；其余原样 trim。
/// 不注入 `acp` / `-p` / `--output-format`。
pub(super) fn build_antigravity_tui_command_snapshot(
    raw_command: &str,
    mode: &str,
    dangerous: bool,
) -> String {
    let trimmed = raw_command.trim();
    if command_has_arg(trimmed, ANTIGRAVITY_DANGEROUS_ARG)
        || command_has_arg_or_equals(trimmed, ANTIGRAVITY_MODE_ARG)
    {
        return trimmed.to_string();
    }

    if dangerous || mode == "full-access" {
        return append_missing_args(trimmed, &[ANTIGRAVITY_DANGEROUS_ARG]);
    }

    match mode {
        "accept-edits" | "auto" | "plan" => {
            append_missing_args(trimmed, &[ANTIGRAVITY_MODE_ARG, mode])
        }
        _ => trimmed.to_string(),
    }
}

/// 从 command_snapshot 拆出 program 与其余参数（空白分词；空 snapshot 用 fallback）。
fn split_program_and_args(command_snapshot: &str, fallback_binary: &str) -> (String, Vec<String>) {
    let trimmed = command_snapshot.trim();
    if trimmed.is_empty() {
        return (fallback_binary.to_string(), Vec::new());
    }
    let mut parts = trimmed.split_whitespace().map(str::to_string);
    let program = parts.next().unwrap_or_else(|| fallback_binary.to_string());
    (program, parts.collect())
}

/// Codex 交互式 TUI resume：`codex resume <id> [原 snapshot 其余参数]`；不注入 prompt。
pub(super) fn build_codex_tui_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
) -> String {
    let (program, rest) = split_program_and_args(command_snapshot, CODEX_FALLBACK_BINARY);
    let mut out = vec![
        program,
        "resume".to_string(),
        provider_session_id.to_string(),
    ];
    out.extend(rest);
    out.join(" ")
}

/// Codex 打开原始会话 resume：在 `build_codex_tui_resume_command` 基础上，若提供非空回落目录
/// 且命令中尚未包含 `-C` / `--cd`（含 `--cd=`），追加 `-C '<dir>'`。
pub(super) fn build_codex_original_session_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
    fallback_working_dir: Option<&str>,
) -> String {
    let base = build_codex_tui_resume_command(command_snapshot, provider_session_id);
    let Some(dir) = fallback_working_dir
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
    else {
        return base;
    };
    if command_has_arg_or_equals(&base, "-C") || command_has_arg_or_equals(&base, "--cd") {
        return base;
    }
    format!("{base} -C {}", shell_single_quote(dir))
}

/// Claude 交互式 TUI resume：`claude --resume <id> [原 snapshot 其余参数]`；不注入 prompt。
pub(super) fn build_claude_tui_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
) -> String {
    let (program, rest) = split_program_and_args(command_snapshot, CLAUDE_FALLBACK_BINARY);
    let mut out = vec![
        program,
        "--resume".to_string(),
        provider_session_id.to_string(),
    ];
    out.extend(rest);
    out.join(" ")
}

/// OpenCode 交互式 TUI resume：剥离结构化子命令/参数（`run`、`--format json`、`--format=json`）
/// 后保留有效 flag 再追加 `-s <id>`；不注入 prompt。
pub(super) fn build_opencode_tui_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
) -> String {
    let (program, rest) = split_program_and_args(command_snapshot, OPENCODE_FALLBACK_BINARY);
    let mut out = vec![program];
    let mut iter = rest.into_iter().peekable();
    while let Some(arg) = iter.next() {
        if arg == "run" || arg == "--format=json" {
            continue;
        }
        if arg == "--format" && iter.peek().is_some_and(|next| next == "json") {
            iter.next();
            continue;
        }
        out.push(arg);
    }
    out.push("-s".to_string());
    out.push(provider_session_id.to_string());
    out.join(" ")
}

/// Grok 交互式 TUI resume：`grok --resume <id> [原 snapshot 其余参数]`；
/// 剥离结构化子命令 `agent` 与 `stdio`，不注入 prompt。
pub(super) fn build_grok_tui_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
) -> String {
    let (program, rest) = split_program_and_args(command_snapshot, GROK_FALLBACK_BINARY);
    let mut out = vec![
        program,
        "--resume".to_string(),
        provider_session_id.to_string(),
    ];
    out.extend(
        rest.into_iter()
            .filter(|arg| arg != "agent" && arg != "stdio"),
    );
    out.join(" ")
}

/// Antigravity 交互式 TUI resume：`agy -r <id> [原 snapshot 其余参数]`；
/// 不注入 prompt，且在 `json → tui` 切换时剥离结构化 `acp` 子命令。
pub(super) fn build_antigravity_tui_resume_command(
    command_snapshot: &str,
    provider_session_id: &str,
) -> String {
    let (program, rest) = split_program_and_args(command_snapshot, ANTIGRAVITY_FALLBACK_BINARY);
    let mut out = vec![program, "-r".to_string(), provider_session_id.to_string()];
    out.extend(rest.into_iter().filter(|arg| arg != "acp"));
    out.join(" ")
}

/// Antigravity structured/json launch snapshot：只保留可执行文件并固定为 `acp` 子命令，
/// 去除重复或无关 TUI/结构化参数。
pub(super) fn build_antigravity_structured_command_snapshot(raw_command: &str) -> String {
    let program = raw_command
        .split_whitespace()
        .next()
        .filter(|part| !part.is_empty() && !part.starts_with('-'))
        .unwrap_or(ANTIGRAVITY_FALLBACK_BINARY);
    format!("{program} acp")
}

/// OpenCode structured/json launch snapshot：确保含 `run --format json`；不注入 message / -s / -m。
///
/// 运行时完整 argv 由 `opencode_streaming::session` 拼装。
pub(super) fn build_opencode_structured_command_snapshot(raw_command: &str) -> String {
    let trimmed = raw_command.trim();
    if trimmed.is_empty() {
        return format!("{OPENCODE_FALLBACK_BINARY} run --format json");
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    let has_run = parts.iter().any(|p| *p == "run");
    let has_format_json = parts
        .windows(2)
        .any(|w| w[0] == "--format" && w[1] == "json")
        || parts.iter().any(|p| *p == "--format=json");
    let mut command = trimmed.to_string();
    if !has_run {
        command = append_missing_args(&command, &["run"]);
    }
    if !has_format_json {
        command = append_missing_args(&command, &["--format", "json"]);
    }
    command
}

/// Grok structured/json launch snapshot：确保含 `agent ... stdio` 子命令序列。
///
/// **不**注入 `-m` / `--always-approve` / prompt：结构化参数由
/// `grok_streaming::session` 按 profile 重建（沿用 OpenCode 既有做法），
/// 快照只用于记录基命令与取可执行首段。
pub(super) fn build_grok_structured_command_snapshot(raw_command: &str) -> String {
    let trimmed = raw_command.trim();
    if trimmed.is_empty() {
        return format!("{GROK_FALLBACK_BINARY} agent stdio");
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    let has_agent = parts.iter().any(|part| *part == "agent");
    let has_stdio = parts.iter().any(|part| *part == "stdio");
    match (has_agent, has_stdio) {
        (true, true) => trimmed.to_string(),
        (true, false) => append_missing_args(trimmed, &["stdio"]),
        // 已有 stdio 但缺 agent：把 `agent` 插到 `stdio` 之前，保持子命令顺序。
        (false, true) => {
            let mut rebuilt: Vec<&str> = Vec::with_capacity(parts.len() + 1);
            for part in parts {
                if part == "stdio" {
                    rebuilt.push("agent");
                }
                rebuilt.push(part);
            }
            rebuilt.join(" ")
        }
        (false, false) => append_missing_args(trimmed, &["agent", "stdio"]),
    }
}

pub(super) fn ensure_claude_bypass_permission_args(command: &str) -> String {
    if command_has_arg(command, CLAUDE_PERMISSION_MODE_ARG) {
        command.trim().to_string()
    } else {
        append_missing_args(
            command,
            &[CLAUDE_PERMISSION_MODE_ARG, CLAUDE_BYPASS_PERMISSIONS_MODE],
        )
    }
}

/// 为 OpenCode 等 CLI 追加 `--prompt <quoted>`；写入 shell `-lc` 命令串，值用单引号转义。
pub(super) fn append_prompt_flag_arg(command: &str, prompt: &str) -> String {
    append_quoted_flag_arg(command, "--prompt", prompt)
}

/// 为 Antigravity CLI 追加 `-i <quoted>`；写入 shell `-lc` 命令串，值用单引号转义。
pub(super) fn append_interactive_prompt_flag_arg(command: &str, prompt: &str) -> String {
    append_quoted_flag_arg(command, "-i", prompt)
}

pub(crate) fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

fn append_quoted_flag_arg(command: &str, flag: &str, prompt: &str) -> String {
    let trimmed = command.trim();
    let quoted = shell_single_quote(prompt);
    if trimmed.is_empty() {
        format!("{flag} {quoted}")
    } else {
        format!("{trimmed} {flag} {quoted}")
    }
}

pub(super) fn append_missing_args(command: &str, args: &[&str]) -> String {
    let trimmed = command.trim();
    let mut command_line = trimmed.to_string();

    for arg in args {
        if command_has_arg(trimmed, arg) {
            continue;
        }

        if !command_line.is_empty() {
            command_line.push(' ');
        }
        command_line.push_str(arg);
    }

    command_line
}

fn command_has_arg(command: &str, arg: &str) -> bool {
    command.split_whitespace().any(|part| part == arg)
}

pub(super) fn command_has_arg_or_equals(command: &str, arg: &str) -> bool {
    command.split_whitespace().any(|part| {
        part == arg
            || part
                .strip_prefix(arg)
                .is_some_and(|suffix| suffix.starts_with('='))
    })
}

/// 从 `~/.claude/settings.json` 解析 Claude 可用模型列表（原 commands.rs）。
///
/// - 第三方接口（存在 base_url / auth_token）：返回单个只读模型，modelId 取
///   `env.ANTHROPIC_MODEL` 或顶层 `model`，前端展示但不允许切换。
/// - 官方接口：返回 opus / sonnet / haiku 列表，当前 settings.json 的 `model`
///   字段对应项标 `is_default`，允许用户切换并持久化。
pub(super) fn claude_models_from_home(home_dir: &Path) -> Vec<AgentModel> {
    let snapshot = match claude_config::read_settings_from_home(home_dir) {
        Some(s) => s,
        None => return Vec::new(),
    };
    if claude_config::is_third_party(&snapshot) {
        // 第三方接口：只读展示当前真实模型（env.ANTHROPIC_MODEL 优先于顶层 model）。
        let current = snapshot.anthropic_model.or(snapshot.model.clone());
        let model_id = current.clone().unwrap_or_else(|| "claude".to_string());
        return vec![AgentModel {
            model_id,
            wire_model: None,
            display_name: current,
            is_default: Some(true),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            cost_tier: None,
        }];
    }
    // 官方接口：返回 opus / sonnet / haiku，当前 settings.json 的 model 标默认；未配置时默认 sonnet。
    let current = snapshot
        .model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    claude_config::OFFICIAL_CLAUDE_MODELS
        .iter()
        .map(|(model_id, display_name)| {
            let is_default = match current {
                Some(selected) => selected == *model_id || selected.starts_with(model_id),
                None => *model_id == "sonnet",
            };
            AgentModel {
                model_id: (*model_id).to_string(),
                wire_model: None,
                display_name: Some((*display_name).to_string()),
                is_default: Some(is_default),
                default_reasoning_effort: None,
                supported_reasoning_efforts: Vec::new(),
                cost_tier: None,
            }
        })
        .collect()
}

/// OpenCode TUI 指定模型时追加 `--standalone` 并经 `OPENCODE_CONFIG_CONTENT` 传入模型（不加 `-m`）。
pub(super) fn build_opencode_tui_launch_overrides(
    command: &str,
    model: Option<&str>,
) -> TuiLaunchOverrides {
    let trimmed_model = model.map(str::trim).filter(|value| !value.is_empty());
    match trimmed_model {
        Some(selected) => TuiLaunchOverrides {
            command: append_missing_args(command.trim(), &["--standalone"]),
            extra_env: vec![(
                "OPENCODE_CONFIG_CONTENT".to_string(),
                serde_json::json!({ "model": selected }).to_string(),
            )],
        },
        None => TuiLaunchOverrides {
            command: command.trim().to_string(),
            extra_env: Vec::new(),
        },
    }
}

pub(super) fn resolve_codex_runtime_config(
    data_dir: &Path,
    command: &str,
    requested_model: Option<&str>,
    requested_effort: Option<&str>,
) -> RuntimeConfig {
    let config_home = data_dir
        .parent()
        .map(|user_home| codex_config::resolve_codex_home(user_home, command));
    let model = requested_model.map(str::to_string).or_else(|| {
        config_home
            .as_ref()
            .and_then(|home| codex_config::read_model_from_codex_home(home))
    });
    let effort = requested_effort.map(str::to_string).or_else(|| {
        config_home
            .as_ref()
            .and_then(|home| codex_config::read_reasoning_effort_from_codex_home(home))
    });
    RuntimeConfig {
        model,
        effort,
        config_home,
    }
}

pub(super) fn codex_models_from_command(home_dir: &Path, command: &str) -> Vec<AgentModel> {
    let codex_home = codex_config::resolve_codex_home(home_dir, command);
    // 三级本机来源（模型目录文件 → CLI 模型缓存 → 内置回退列表）由 catalog 模块解析；
    // 当前模型为 None 时该模块自行回退读本 CODEX_HOME 的 config.toml。
    codex_model_catalog::resolve_models(Some(&codex_home), None)
}
