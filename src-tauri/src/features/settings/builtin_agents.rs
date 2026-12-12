//! 内置智能体自动播种顺序、探测命令名与默认 global profile 构造（ADR-0020 / ADR-0060 / ADR-0063）。

use crate::types::agent_profile::{AgentScope, AgentType, SaveAgentProfileInput};

/// 当前可见内置 agent 的播种顺序（ADR-0060 暂隐 DeepSeek 入口）。
pub(super) const BUILTIN_AGENT_SEED_ORDER: [AgentType; 5] = [
    AgentType::Codex,
    AgentType::Claude,
    AgentType::OpenCode,
    AgentType::Grok,
    AgentType::Antigravity,
];

/// 内置 agent 播种时用于命令探测的可执行名。
///
/// Antigravity 的 DB 字面量是 `"antigravity"`，但本机 CLI 二进制名是 `"agy"`。
pub(super) fn builtin_seed_command_name(agent_type: &AgentType) -> &'static str {
    match agent_type {
        AgentType::Antigravity => "agy",
        other => other.as_db_str(),
    }
}

/// 内置 agent 的展示名称。
pub(super) fn builtin_agent_display_name(agent_type: &AgentType) -> &'static str {
    match agent_type {
        AgentType::Codex => "Codex",
        AgentType::Claude => "Claude Code",
        AgentType::OpenCode => "OpenCode",
        AgentType::Grok => "Grok",
        AgentType::DeepSeek => "DeepSeek",
        AgentType::Antigravity => "Antigravity",
    }
}

/// 按 spec 默认值表构造内置 agent 的 global profile；command 用探测解析后的命令字符串。
pub(super) fn default_builtin_profile_input(
    agent_type: AgentType,
    detected_command: &str,
) -> SaveAgentProfileInput {
    let name = builtin_agent_display_name(&agent_type);
    let display_mode = match agent_type {
        AgentType::Grok => "tui",
        _ => "json",
    };
    SaveAgentProfileInput {
        id: None,
        name: name.to_string(),
        agent_type,
        command: detected_command.to_string(),
        scope: AgentScope::Global,
        project_id: None,
        mode: "full-access".to_string(),
        dangerous: true,
        default_skill: String::new(),
        prompt_template: String::new(),
        display_mode: display_mode.to_string(),
        enabled: true,
    }
}
