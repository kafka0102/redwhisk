//! Codex / Grok / Antigravity TUI spawn 与 resume 注入的 hook 环境变量，
//! 以及 OpenCode TUI 模型覆盖环境变量合并。

use std::collections::BTreeMap;

use crate::agent::descriptor_for;
use crate::agent::provider_spawn::{REDWHISK_MANAGED_SESSION_ENV, REDWHISK_MANAGED_SESSION_VALUE};
use crate::types::agent_profile::AgentType;

pub const REDWHISK_SESSION_ID: &str = "REDWHISK_SESSION_ID";
pub const REDWHISK_AGENT_KIND: &str = "REDWHISK_AGENT_KIND";

/// 仅 `codex` / `grok` / `antigravity` 返回两个键。session id 为十进制。
pub fn tui_hook_spawn_env(agent_type: &str, session_id: i64) -> BTreeMap<String, String> {
    match agent_type {
        "codex" | "grok" | "antigravity" => {
            let mut env = BTreeMap::new();
            env.insert(REDWHISK_SESSION_ID.to_string(), session_id.to_string());
            env.insert(REDWHISK_AGENT_KIND.to_string(), agent_type.to_string());
            env
        }
        _ => BTreeMap::new(),
    }
}

/// 合并 TUI hook 环境变量与 descriptor `tui_launch_overrides` 声明的环境变量。
pub(super) fn build_tui_spawn_env(
    agent_type: &AgentType,
    session_id: i64,
    command: &str,
    model: Option<&str>,
) -> Vec<(String, String)> {
    let mut env = tui_hook_spawn_env(agent_type.as_db_str(), session_id);
    for (key, value) in descriptor_for(agent_type)
        .tui_launch_overrides(command, model)
        .extra_env
    {
        env.insert(key, value);
    }
    env.insert(
        REDWHISK_MANAGED_SESSION_ENV.to_string(),
        REDWHISK_MANAGED_SESSION_VALUE.to_string(),
    );
    env.into_iter().collect()
}
