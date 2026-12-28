//! Antigravity ACP 启动握手与 `Unknown model ID` 启动期自愈（A + B 组合）。
//!
//! 根因：`agy acp` 启动期请求 `loadCodeAssist` 遇瞬时网络错误时，会把该错误负缓存固定 10 秒，
//! 导致 `session/new` / `session/load` 返回空模型目录且随后 10 秒内同进程 `set_config_option`
//! 全命中负缓存返回 `Unknown model ID`。
//! 策略：
//! - 方案 A（快速重启）：模型目录为空且命中 `Unknown model ID` 时，优先销毁被污染子进程并
//!   短暂退避后拉起干净进程（新建会话复用首次创建的 `sessionId` 走 `session/load`，避免残留空对话）。
//! - 方案 B（兜底退避）：末次进程仍为空目录时，在同进程内按超过 10 秒负缓存窗口的序列退避重试。
//! - 非空目录或非 `Unknown model ID` 错误立即失败，不做无效等待或重启。

use std::time::Duration;

use crate::agent::acp_commands::EarlyAcpCommandsCollector;
use crate::agent::antigravity_streaming::argv::{
    build_antigravity_acp_args, ANTIGRAVITY_FALLBACK_BINARY,
};
use crate::agent::antigravity_streaming::prompt::declares_image_input;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::{
    attach_early_commands_collector, initialize_params, is_unknown_model_error, open_session,
    resume_failure_fact, resume_session_id_from, sync_startup_config, OpenedSession,
    StartupSyncResult, INITIALIZE_METHOD,
};
use crate::agent::antigravity_streaming::session_runtime::{canonical_cwd, emit};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::provider_spawn::{program_from_command_snapshot, StdioMcpServerSpec};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentStreamEvent;

/// 方案 A：启动期空目录命中 `Unknown model ID` 时，重启干净 `agy acp` 进程的退避间隔（最多重启 2 次）。
pub(super) const STARTUP_MODEL_RESPAWN_DELAYS_MS: [u64; 2] = [500, 1500];

/// 方案 B：末次启动进程仍为空目录时的同进程兜底退避间隔（合计 17s > `agy` 10s 负缓存 TTL）。
pub(super) const UNKNOWN_MODEL_FALLBACK_DELAYS_MS: [u64; 4] = [2000, 4000, 5000, 6000];

pub(super) struct BootedAntigravitySession {
    pub(super) transport: AntigravityStreamingTransport,
    pub(super) early_commands: EarlyAcpCommandsCollector,
    pub(super) images_supported: bool,
    pub(super) opened: OpenedSession,
    pub(super) startup: StartupSyncResult,
}

fn resolve_startup_respawn_delays_ms(config: &AntigravitySessionConfig) -> Vec<u64> {
    #[cfg(test)]
    if let Some(delays) = config.startup_model_respawn_delays_ms.as_ref() {
        return delays.clone();
    }
    #[cfg(not(test))]
    let _ = config;
    STARTUP_MODEL_RESPAWN_DELAYS_MS.to_vec()
}

fn resolve_startup_fallback_delays_ms(config: &AntigravitySessionConfig) -> Vec<u64> {
    #[cfg(test)]
    if let Some(delays) = config.startup_model_fallback_delays_ms.as_ref() {
        return delays.clone();
    }
    #[cfg(not(test))]
    let _ = config;
    UNKNOWN_MODEL_FALLBACK_DELAYS_MS.to_vec()
}

fn should_retry_startup_unknown_model(
    error: &AntigravityStreamingError,
    catalog_models_empty: bool,
) -> bool {
    catalog_models_empty && is_unknown_model_error(error)
}

fn open_session_for_attempt(
    transport: &AntigravityStreamingTransport,
    cwd: &str,
    original_resume_id: Option<&str>,
    reused_session_id: Option<&str>,
    mcp_servers: &[StdioMcpServerSpec],
) -> Result<OpenedSession, AntigravityStreamingError> {
    if let Some(resume_id) = original_resume_id {
        return open_session(transport, cwd, Some(resume_id), mcp_servers);
    }
    if let Some(reused_id) = reused_session_id {
        return open_session(transport, cwd, Some(reused_id), mcp_servers)
            .or_else(|_| open_session(transport, cwd, None, mcp_servers));
    }
    open_session(transport, cwd, None, mcp_servers)
}

/// 启动 `agy acp` 并完成 `initialize`、`session/new|load` 与启动期配置同步（含空目录自愈）。
pub(super) fn boot_antigravity_session(
    config: &AntigravitySessionConfig,
) -> Result<BootedAntigravitySession, AntigravityStreamingError> {
    boot_antigravity_session_with_sleep(config, std::thread::sleep)
}

fn boot_antigravity_session_with_sleep(
    config: &AntigravitySessionConfig,
    mut sleep: impl FnMut(Duration),
) -> Result<BootedAntigravitySession, AntigravityStreamingError> {
    let program = program_from_command_snapshot(&config.binary);
    let program = if program.is_empty() {
        ANTIGRAVITY_FALLBACK_BINARY
    } else {
        program
    };
    let mut args = build_antigravity_acp_args(config.dangerous, config.mode_id.as_deref());
    args.extend(config.spawn_overrides.extra_args.iter().cloned());
    let cwd = canonical_cwd(&config.cwd);

    config
        .broadcaster
        .register_session_agent_type(config.session_id, AgentType::Antigravity);

    let respawn_delays = resolve_startup_respawn_delays_ms(config);
    let fallback_delays = resolve_startup_fallback_delays_ms(config);
    let original_resume_id = resume_session_id_from(config.resume_session_id.as_deref());
    let mut reused_session_id: Option<String> = None;
    let mut attempt = 0usize;

    loop {
        let next_respawn_delay_ms = respawn_delays.get(attempt).copied();
        let is_final_attempt = next_respawn_delay_ms.is_none();

        let transport = AntigravityStreamingTransport::spawn_with_env(
            program,
            &args,
            Some(&cwd),
            &config.spawn_overrides.extra_env,
        )?;
        let early_commands = attach_early_commands_collector(&transport);

        let initialize = match transport.request(INITIALIZE_METHOD, initialize_params()) {
            Ok(value) => value,
            Err(error) => {
                transport.shutdown();
                return Err(error);
            }
        };
        let images_supported = declares_image_input(&initialize);

        let mut opened = match open_session_for_attempt(
            &transport,
            &cwd,
            original_resume_id,
            reused_session_id.as_deref(),
            &config.spawn_overrides.mcp_servers,
        ) {
            Ok(opened) => opened,
            Err(error) => {
                if original_resume_id.is_some() {
                    emit(
                        config,
                        AgentStreamEvent::TurnFailed {
                            turn_id: None,
                            error: resume_failure_fact(&error),
                            code: None,
                        },
                    );
                }
                transport.shutdown();
                return Err(error);
            }
        };

        let catalog_empty = opened.catalog.models.is_empty();
        let in_process_delays: &[u64] = if is_final_attempt && catalog_empty {
            &fallback_delays
        } else {
            &[]
        };

        match sync_startup_config(
            &transport,
            &opened.session_id,
            config,
            &mut opened.catalog,
            in_process_delays,
        ) {
            Ok(startup) => {
                return Ok(BootedAntigravitySession {
                    transport,
                    early_commands,
                    images_supported,
                    opened,
                    startup,
                });
            }
            Err(error) => {
                transport.shutdown();
                if let Some(delay_ms) = next_respawn_delay_ms {
                    if should_retry_startup_unknown_model(&error, catalog_empty) {
                        if original_resume_id.is_none() {
                            reused_session_id = Some(opened.session_id);
                        }
                        sleep(Duration::from_millis(delay_ms));
                        attempt += 1;
                        continue;
                    }
                }
                return Err(error);
            }
        }
    }
}

#[cfg(test)]
#[path = "session_startup_tests.rs"]
mod tests;
