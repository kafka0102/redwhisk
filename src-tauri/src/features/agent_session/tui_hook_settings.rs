//! TUI hook 设置：路径、偏好与通道检查。文件改写复用 install 纯函数。
//!
//! 安装不改 Codex `config.toml`。`[features] hooks = true` 只由单独的 enable 写入。

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::tui_hook_install::{
    antigravity_hook_file_state, codex_hook_file_state, enable_codex_hooks_feature,
    grok_hook_file_state, install_antigravity_hooks, install_codex_hooks, install_grok_hooks,
    uninstall_antigravity_hooks, uninstall_codex_hooks, uninstall_grok_hooks, TuiHookFileState,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TuiHookAgentKind {
    Codex,
    Grok,
    Antigravity,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TuiHookRegistrationStatus {
    pub codex_registered: bool,
    pub grok_registered: bool,
    pub antigravity_registered: bool,
    /// 文件里已有 RedWhisk command，但缺当前事件表里的条目。
    pub codex_hooks_outdated: bool,
    pub grok_hooks_outdated: bool,
    pub antigravity_hooks_outdated: bool,
    pub codex_hooks_feature_enabled: bool,
    pub channel_available: bool,
    pub registration_allowed: bool,
}

impl TuiHookRegistrationStatus {
    /// 检测只知道文件是否写上了 RedWhisk command，不知道 CLI 是否已信任。
    pub fn codex_registered_label_is_trusted(&self) -> bool {
        false
    }
}

/// 注册状态只读 hook 文件。`codex_hooks_feature` 来自调用方已跑过的 `codex features list`，
/// 本函数不再读 `config.toml`，也不启动 Codex agent。
pub fn detect_tui_hook_registration_with_feature(
    home: &Path,
    command_path: &str,
    channel_available: bool,
    registration_allowed: bool,
    codex_hooks_feature: Option<super::tui_hook_install::CodexHooksFeature>,
) -> io::Result<TuiHookRegistrationStatus> {
    let codex = codex_hook_file_state(&codex_hooks_path(home), command_path)?;
    let grok = grok_hook_file_state(&grok_hook_path(home), command_path)?;
    let antigravity = antigravity_hook_file_state(&antigravity_hooks_path(home), command_path)?;
    Ok(TuiHookRegistrationStatus {
        codex_registered: codex == TuiHookFileState::Current,
        grok_registered: grok == TuiHookFileState::Current,
        antigravity_registered: antigravity == TuiHookFileState::Current,
        codex_hooks_outdated: codex == TuiHookFileState::Outdated,
        grok_hooks_outdated: grok == TuiHookFileState::Outdated,
        antigravity_hooks_outdated: antigravity == TuiHookFileState::Outdated,
        codex_hooks_feature_enabled: codex_hooks_feature
            .is_none_or(|feature| !feature.effective_value_is_false()),
        channel_available,
        registration_allowed,
    })
}

/// 只补写已经装过、但事件列表落后的 hook 文件。
/// 没有 RedWhisk command 时不自动安装。不改 `config.toml`，不代用户信任。
pub fn upgrade_stale_tui_hook_files(home: &Path, command_path: &str) -> io::Result<()> {
    if command_path.is_empty() {
        return Ok(());
    }
    if codex_hook_file_state(&codex_hooks_path(home), command_path)? == TuiHookFileState::Outdated {
        install_codex_hooks(
            &codex_hooks_path(home),
            &codex_config_path(home),
            command_path,
            false,
        )?;
    }
    if grok_hook_file_state(&grok_hook_path(home), command_path)? == TuiHookFileState::Outdated {
        install_grok_hooks(&grok_hooks_dir(home), command_path)?;
    }
    if antigravity_hook_file_state(&antigravity_hooks_path(home), command_path)?
        == TuiHookFileState::Outdated
    {
        install_antigravity_hooks(&antigravity_hooks_path(home), command_path)?;
    }
    Ok(())
}

/// 只写 hook 文件。不改 `config.toml`，即使 hooks feature 为 false。
pub fn install_tui_hook_registration(
    home: &Path,
    kind: TuiHookAgentKind,
    command_path: &str,
) -> io::Result<()> {
    match kind {
        TuiHookAgentKind::Codex => install_codex_hooks(
            &codex_hooks_path(home),
            &codex_config_path(home),
            command_path,
            false,
        ),
        TuiHookAgentKind::Grok => install_grok_hooks(&grok_hooks_dir(home), command_path),
        TuiHookAgentKind::Antigravity => {
            install_antigravity_hooks(&antigravity_hooks_path(home), command_path)
        }
    }
}

pub fn uninstall_tui_hook_registration(
    home: &Path,
    kind: TuiHookAgentKind,
    command_path: &str,
) -> io::Result<()> {
    match kind {
        TuiHookAgentKind::Codex => uninstall_codex_hooks(&codex_hooks_path(home), command_path),
        TuiHookAgentKind::Grok => uninstall_grok_hooks(&grok_hooks_dir(home), command_path),
        TuiHookAgentKind::Antigravity => {
            uninstall_antigravity_hooks(&antigravity_hooks_path(home), command_path)
        }
    }
}

pub fn enable_codex_hooks_feature_file(config_path: &Path) -> io::Result<()> {
    enable_codex_hooks_feature(config_path)
}

/// 通道不可用时拒绝安装，不写 hook 文件。
pub fn apply_tui_hook_registration(
    home: &Path,
    kind: TuiHookAgentKind,
    command_path: &str,
    channel_available: bool,
) -> Result<(), CommandError> {
    if !channel_available {
        return Err(channel_unavailable_error());
    }
    install_tui_hook_registration(home, kind, command_path).map_err(hook_io_error)
}

pub fn channel_unavailable_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "The local status channel is unavailable.",
    )
    .with_reason("channelUnavailable")
}

pub fn codex_hooks_path(home: &Path) -> PathBuf {
    home.join(".codex").join("hooks.json")
}

pub fn codex_config_path(home: &Path) -> PathBuf {
    home.join(".codex").join("config.toml")
}

pub fn grok_hooks_dir(home: &Path) -> PathBuf {
    home.join(".grok").join("hooks")
}

pub fn grok_hook_path(home: &Path) -> PathBuf {
    grok_hooks_dir(home).join("redwhisk.json")
}

pub fn antigravity_hooks_path(home: &Path) -> PathBuf {
    home.join(".gemini").join("config").join("hooks.json")
}

fn hook_io_error(error: io::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Failed to update the TUI hook registration.",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
