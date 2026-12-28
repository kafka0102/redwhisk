//! Provider 能力描述符：把 Codex / Claude 的启动期能力差异从 service / command 层
//! 下沉到 provider 实现。
//!
//! service / command 通过 [`descriptor_for`] 查表获取描述符，不再 `match agent_type`。
//! 新增第 3 种 agent：实现 [`AgentProviderDescriptor`] + 在 [`descriptor_for`] 注册一行，
//! service / command 零改动。见 ADR-0015。

use std::path::{Path, PathBuf};

use crate::agent::claude_config;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentModel;

#[path = "provider_descriptor_opencode.rs"]
mod opencode_descriptor;
pub use opencode_descriptor::OpenCodeDescriptor;

#[path = "provider_descriptor_grok.rs"]
mod grok_descriptor;
pub use grok_descriptor::GrokDescriptor;

#[path = "provider_descriptor_deepseek.rs"]
mod deepseek_descriptor;
pub use deepseek_descriptor::DeepSeekDescriptor;

#[path = "provider_descriptor_antigravity.rs"]
mod antigravity_descriptor;
pub use antigravity_descriptor::AntigravityDescriptor;

#[path = "provider_descriptor_shell.rs"]
mod shell;

#[path = "provider_descriptor_command.rs"]
mod command;
use command::{
    append_missing_args, build_claude_tui_command_snapshot, build_claude_tui_resume_command,
    build_codex_original_session_resume_command, build_codex_tui_command_snapshot,
    build_codex_tui_resume_command, claude_models_from_home, codex_models_from_command,
    ensure_claude_bypass_permission_args, resolve_codex_runtime_config, CLAUDE_FALLBACK_BINARY,
    CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG, CODEX_FALLBACK_BINARY,
};
pub(crate) use shell::{command_has_arg, command_has_arg_or_equals, shell_single_quote};

/// 启动期 runtime 配置（model / effort），由 descriptor 按 provider 规则解析后填入
/// [`crate::agent::provider_factory::AgentSessionStartRequest`]。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeConfig {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub config_home: Option<PathBuf>,
}

/// 模型目录查询结果（含是否来自内置静态回退的标记）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelCatalogFetch {
    pub models: Vec<AgentModel>,
    pub is_fallback: bool,
}

/// TUI 启动期模型透传覆盖（改写 command + 附加环境变量）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TuiLaunchOverrides {
    pub command: String,
    pub extra_env: Vec<(String, String)>,
}

/// TUI 首条 prompt 投递方式（ADR-0022：能作 CLI 参数则注入参数，否则 stdin）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TuiInitialPromptDelivery {
    /// `cmd <prompt>` 位置参数（codex / claude / grok）。
    TrailingArgument,
    /// `cmd --prompt <prompt>`（opencode）。
    PromptFlag,
    /// `cmd -i <prompt>`（antigravity）。
    InteractivePromptFlag,
    /// PTY 就绪后写 stdin + CR（未知/自定义 binary 回退）。
    StdinSubmit,
}

/// 把首条 prompt 落到具体 spawn 命令 / trailing argv / stdin 注入计划。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TuiInitialPromptPlan {
    /// 实际 spawn 使用的命令（OpenCode 会内联 `--prompt`，Antigravity 会内联 `-i`；其余保持 snapshot）。
    pub spawn_command: String,
    /// 作为位置参数附加的 prompt（仅 TrailingArgument）。
    pub trailing_prompt: Option<String>,
    /// register 后是否再写 stdin（仅 StdinSubmit）。
    pub inject_stdin_after_register: bool,
}

/// 按 provider 解析 TUI 首条 prompt 投递计划；不改 DB 中的 command_snapshot。
pub fn plan_tui_initial_prompt(
    agent_type: &AgentType,
    command_snapshot: &str,
    prompt: &str,
) -> TuiInitialPromptPlan {
    match descriptor_for(agent_type).tui_initial_prompt_delivery() {
        TuiInitialPromptDelivery::TrailingArgument => TuiInitialPromptPlan {
            spawn_command: command_snapshot.to_string(),
            trailing_prompt: Some(prompt.to_string()),
            inject_stdin_after_register: false,
        },
        TuiInitialPromptDelivery::PromptFlag => TuiInitialPromptPlan {
            spawn_command: command::append_prompt_flag_arg(command_snapshot, prompt),
            trailing_prompt: None,
            inject_stdin_after_register: false,
        },
        TuiInitialPromptDelivery::InteractivePromptFlag => TuiInitialPromptPlan {
            spawn_command: command::append_interactive_prompt_flag_arg(command_snapshot, prompt),
            trailing_prompt: None,
            inject_stdin_after_register: false,
        },
        TuiInitialPromptDelivery::StdinSubmit => TuiInitialPromptPlan {
            spawn_command: command_snapshot.to_string(),
            trailing_prompt: None,
            inject_stdin_after_register: true,
        },
    }
}

/// Provider 能力描述符：把 Codex / Claude 的启动期能力差异收回 provider 实现。
///
/// service / command 不再 `match agent_type`，而是 `descriptor_for(agent_type).<method>()`。
pub trait AgentProviderDescriptor: Send + Sync {
    /// 对应的 agent 类型。
    fn agent_type(&self) -> AgentType;

    /// 解析启动期 model / effort。
    ///
    /// `data_dir` 用于定位 provider 配置目录；`command` 供 Codex 解析 `CODEX_HOME`。
    /// `requested_*` 为调用方显式入参，优先于配置文件读取。
    fn resolve_runtime_config(
        &self,
        data_dir: &Path,
        command: &str,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> RuntimeConfig;

    /// 构造 PTY 进程启动命令（补全 provider 必需的 bypass 参数）。
    ///
    /// 用于非 structured 的进程启动路径（`spawn_agent_process`）。
    fn build_command_snapshot_with_bypass(&self, raw_command: &str) -> String;

    /// 构造 issue launch 路径的 command snapshot。
    ///
    /// Codex 走 structured 协议（仅 trim，不加 CLI bypass）；Claude 走 CLI（补 bypass）。
    fn build_launch_command_snapshot(&self, raw_command: &str) -> String;

    /// 构造交互式 TUI 路径的 command snapshot（不含 app-server / stream-json）。
    ///
    /// `mode` 为 profile 协作模式 id；`dangerous` 为 profile 危险开关。
    /// 实现须按 provider 的交互式 CLI 语义映射审批/沙箱参数，且不得注入结构化协议参数。
    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String;

    /// TUI CLI 的模型参数名（Codex / Grok / OpenCode 为 `-m`，Claude 为 `--model`）。
    ///
    /// 供启动期模型选择在 TUI 快照上注入（ADR-0036 第 8 条：能作 CLI 参数则注入）。
    fn tui_model_flag(&self) -> &str;

    /// 构造交互式 TUI resume 启动命令（基于已持久化的 `command_snapshot` + Provider 会话标识）。
    ///
    /// **不**改写 DB 中的 `command_snapshot`；**不**注入额外 prompt。
    /// resume 命令只用于本次 spawn。
    fn build_tui_resume_command(&self, command_snapshot: &str, provider_session_id: &str)
        -> String;

    /// 原 worktree 已删除时，是否允许回落到项目主目录打开原始会话。
    fn supports_original_session_fallback_cwd(&self) -> bool {
        false
    }

    /// 构造打开原始会话的交互式 resume 命令。默认委托 `build_tui_resume_command`。
    fn build_original_session_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
        _fallback_working_dir: Option<&str>,
    ) -> String {
        self.build_tui_resume_command(command_snapshot, provider_session_id)
    }

    /// TUI 进程实际 spawn 前的命令补全（仅作用于本次 spawn，不写回 DB `command_snapshot`）。
    ///
    /// 用于注入仅对本次运行生效的目录级参数（如 Antigravity 的会话内 `trustedWorkspaces`）。
    fn prepare_tui_spawn_command(&self, command: &str, _working_dir: &str) -> String {
        command.trim().to_string()
    }

    /// TUI 首条 prompt 如何投递（CLI 参数优先，stdin 仅作回退）。
    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery;

    /// resume 路径下 `command_snapshot` 为空时的兜底命令（provider 默认 binary + bypass）。
    fn fallback_command_when_snapshot_empty(&self) -> String;

    /// 列出 provider 可切换的模型。`command` 供 Codex 解析 `CODEX_HOME`。
    fn list_models(&self, home_dir: &Path, command: &str) -> Vec<AgentModel>;

    /// 带 `force_refresh` 穿透的模型查询；默认委托 `list_models`。
    fn list_models_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        _force_refresh: bool,
    ) -> Vec<AgentModel> {
        self.list_models(home_dir, command)
    }

    /// 带回退来源标记的模型查询；默认委托 `list_models_with_refresh`。
    fn list_models_catalog_with_refresh(
        &self,
        home_dir: &Path,
        command: &str,
        force_refresh: bool,
    ) -> ModelCatalogFetch {
        ModelCatalogFetch {
            models: self.list_models_with_refresh(home_dir, command, force_refresh),
            is_fallback: false,
        }
    }

    /// TUI 启动期模型透传覆盖（默认追加 `tui_model_flag()` + model，不注入 env）。
    fn tui_launch_overrides(&self, command: &str, model: Option<&str>) -> TuiLaunchOverrides {
        let command = match model.map(str::trim).filter(|m| !m.is_empty()) {
            Some(m) => append_model_arg_if_missing(command, self.tui_model_flag(), m),
            None => command.trim().to_string(),
        };
        TuiLaunchOverrides {
            command,
            extra_env: Vec::new(),
        }
    }

    /// 模型列表是否只读（第三方接口不允许切换）。
    fn is_model_list_read_only(&self, home_dir: &Path) -> bool;

    /// UI 能力投影（模型展示 / Think / modes 等），由 list_agent_models 下发前端。
    fn ui_capabilities(&self) -> crate::types::agent_session::AgentUiCapabilities;

    /// 校验展示形式。默认原样接受。不支持的组合必须由调用方失败，不能静默改写。
    fn accepted_display_mode(&self, raw: &str) -> Result<String, &'static str> {
        Ok(raw.to_string())
    }
}

/// 按 agent 类型查表获取 descriptor。
///
/// 各 provider 用 `match` 查表（编译期穷尽性是优点）；若未来需动态注册再换
/// `HashMap`（见 ADR-0015）。
pub fn descriptor_for(agent_type: &AgentType) -> &'static dyn AgentProviderDescriptor {
    static CODEX: CodexDescriptor = CodexDescriptor;
    static CLAUDE: ClaudeDescriptor = ClaudeDescriptor;
    static OPENCODE: OpenCodeDescriptor = OpenCodeDescriptor;
    static GROK: GrokDescriptor = GrokDescriptor;
    static DEEPSEEK: DeepSeekDescriptor = DeepSeekDescriptor;
    static ANTIGRAVITY: AntigravityDescriptor = AntigravityDescriptor;
    match agent_type {
        AgentType::Codex => &CODEX,
        AgentType::Claude => &CLAUDE,
        AgentType::OpenCode => &OPENCODE,
        AgentType::Grok => &GROK,
        AgentType::DeepSeek => &DEEPSEEK,
        AgentType::Antigravity => &ANTIGRAVITY,
    }
}

/// 若命令尚未包含 `arg`（含 `arg=value` 同型参数）则追加 `arg <value>`，
/// 否则原样 trim 返回。
///
/// 与 `append_missing_args`（只处理无值 flag）互补；用于 TUI 启动期模型参数注入，
/// 已含同类参数时不重复注入、保留用户写法（ADR-0036 第 8 条）。
pub fn append_model_arg_if_missing(command: &str, arg: &str, model: &str) -> String {
    let trimmed = command.trim();
    if shell::command_has_arg_or_equals(trimmed, arg) {
        return trimmed.to_string();
    }
    let quoted_model = shell::shell_quote_arg_if_needed(model);
    format!("{trimmed} {arg} {quoted_model}")
}

// ===== Codex =====

/// Codex provider 描述符。
#[derive(Debug, Clone, Copy)]
pub struct CodexDescriptor;

impl AgentProviderDescriptor for CodexDescriptor {
    fn agent_type(&self) -> AgentType {
        AgentType::Codex
    }

    fn resolve_runtime_config(
        &self,
        data_dir: &Path,
        command: &str,
        requested_model: Option<&str>,
        requested_effort: Option<&str>,
    ) -> RuntimeConfig {
        resolve_codex_runtime_config(data_dir, command, requested_model, requested_effort)
    }

    fn build_command_snapshot_with_bypass(&self, raw_command: &str) -> String {
        append_missing_args(raw_command, &[CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG])
    }

    fn build_launch_command_snapshot(&self, raw_command: &str) -> String {
        // structured 协议走 app-server，CLI 命令只需 trim，不加 bypass。
        raw_command.trim().to_string()
    }

    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String {
        build_codex_tui_command_snapshot(raw_command, mode, dangerous)
    }

    fn tui_model_flag(&self) -> &str {
        "-m"
    }

    fn build_tui_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
    ) -> String {
        build_codex_tui_resume_command(command_snapshot, provider_session_id)
    }

    fn supports_original_session_fallback_cwd(&self) -> bool {
        true
    }

    fn build_original_session_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
        fallback_working_dir: Option<&str>,
    ) -> String {
        build_codex_original_session_resume_command(
            command_snapshot,
            provider_session_id,
            fallback_working_dir,
        )
    }

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::TrailingArgument
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        append_missing_args(
            CODEX_FALLBACK_BINARY,
            &[CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG],
        )
    }

    fn list_models(&self, home_dir: &Path, command: &str) -> Vec<AgentModel> {
        codex_models_from_command(home_dir, command)
    }

    fn is_model_list_read_only(&self, _home_dir: &Path) -> bool {
        false
    }

    fn ui_capabilities(&self) -> crate::types::agent_session::AgentUiCapabilities {
        crate::types::agent_session::AgentUiCapabilities {
            model_type_label: "Codex".to_string(),
            can_show_model: true,
            supports_model_switching: true,
            supports_reasoning_effort: true,
            supports_modes: true,
            supports_tui_resume: true,
        }
    }
}

// ===== Claude =====

/// Claude provider 描述符。
#[derive(Debug, Clone, Copy)]
pub struct ClaudeDescriptor;

impl AgentProviderDescriptor for ClaudeDescriptor {
    fn agent_type(&self) -> AgentType {
        AgentType::Claude
    }

    fn resolve_runtime_config(
        &self,
        data_dir: &Path,
        _command: &str,
        requested_model: Option<&str>,
        _requested_effort: Option<&str>,
    ) -> RuntimeConfig {
        // Claude 不支持 reasoning effort；model 取调用方入参。
        RuntimeConfig {
            model: requested_model.map(str::to_string),
            effort: None,
            config_home: data_dir.parent().map(Path::to_path_buf),
        }
    }

    fn build_command_snapshot_with_bypass(&self, raw_command: &str) -> String {
        ensure_claude_bypass_permission_args(raw_command)
    }

    fn build_launch_command_snapshot(&self, raw_command: &str) -> String {
        ensure_claude_bypass_permission_args(raw_command)
    }

    fn build_tui_command_snapshot(&self, raw_command: &str, mode: &str, dangerous: bool) -> String {
        build_claude_tui_command_snapshot(raw_command, mode, dangerous)
    }

    fn tui_model_flag(&self) -> &str {
        "--model"
    }

    fn build_tui_resume_command(
        &self,
        command_snapshot: &str,
        provider_session_id: &str,
    ) -> String {
        build_claude_tui_resume_command(command_snapshot, provider_session_id)
    }

    fn supports_original_session_fallback_cwd(&self) -> bool {
        true
    }

    fn tui_initial_prompt_delivery(&self) -> TuiInitialPromptDelivery {
        TuiInitialPromptDelivery::TrailingArgument
    }

    fn fallback_command_when_snapshot_empty(&self) -> String {
        ensure_claude_bypass_permission_args(CLAUDE_FALLBACK_BINARY)
    }

    fn list_models(&self, home_dir: &Path, _command: &str) -> Vec<AgentModel> {
        claude_models_from_home(home_dir)
    }

    fn is_model_list_read_only(&self, home_dir: &Path) -> bool {
        claude_config::read_settings_from_home(home_dir)
            .map(|snapshot| claude_config::is_third_party(&snapshot))
            .unwrap_or(false)
    }

    fn ui_capabilities(&self) -> crate::types::agent_session::AgentUiCapabilities {
        crate::types::agent_session::AgentUiCapabilities {
            model_type_label: "Claude".to_string(),
            can_show_model: true,
            supports_model_switching: true,
            supports_reasoning_effort: false,
            supports_modes: false,
            supports_tui_resume: true,
        }
    }
}

#[cfg(test)]
#[path = "provider_descriptor_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "provider_descriptor_opencode_tests.rs"]
mod opencode_tests;

#[cfg(test)]
#[path = "provider_descriptor_grok_tests.rs"]
mod grok_tests;

#[cfg(test)]
#[path = "provider_descriptor_codex_home_tests.rs"]
mod codex_home_tests;

#[cfg(test)]
#[path = "provider_descriptor_codex_model_tests.rs"]
mod codex_model_tests;

#[cfg(test)]
#[path = "provider_descriptor_resume_tests.rs"]
mod resume_tests;

#[cfg(test)]
#[path = "provider_descriptor_prompt_tests.rs"]
mod prompt_tests;
