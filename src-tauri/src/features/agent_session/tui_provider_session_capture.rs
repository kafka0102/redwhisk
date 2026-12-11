//! TUI 会话 Provider session id 异步捕获与缺失单次补查编排。
//!
//! 统一调度 Codex / Grok TUI / Antigravity TUI / OpenCode TUI 的后台捕获与按需单次补查回写。

use std::path::Path;
use std::thread;

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentSessionRecord;

use super::antigravity_session_id_capture;
use super::codex_session_id_capture::{self, should_attempt_codex_session_capture};
use super::grok_session_id_capture;
use super::opencode_session_id_capture;
use super::service::{preferred_session_cwd, AgentSessionService};

/// Provider 会话标识的捕获来源。
#[derive(Clone, Copy)]
enum ProviderSessionIdSource {
    /// Codex：扫 `CODEX_HOME` 下 session log。
    Codex,
    /// Grok TUI：扫本机会话存储（见 `grok_session_id_capture`）。
    GrokTui,
    /// Antigravity TUI：扫本机 `conversation_summaries.db`（见 `antigravity_session_id_capture`）。
    AntigravityTui,
    /// OpenCode TUI：扫本机 `opencode.db`（见 `opencode_session_id_capture`）。
    OpenCodeTui,
}

/// TUI 启动后尽力捕获 Provider 会话标识；失败不阻断启动。
///
/// 缺失时后续续接会先尝试单次补查，仍缺失才以 `missingResumeSessionId` 失败。
pub(super) fn spawn_launch_provider_session_id_capture(
    data_dir: &Path,
    session_id: i64,
    agent_type: &AgentType,
    display_mode: &str,
    command_snapshot: &str,
    working_dir: &str,
    started_at: i64,
) {
    let Some(source) = provider_session_id_source(agent_type, display_mode, command_snapshot)
    else {
        return;
    };

    let data_dir = data_dir.to_path_buf();
    let working_dir = working_dir.to_string();
    thread::spawn(move || {
        let Some(detected) =
            detect_provider_session_id(source, &data_dir, &working_dir, started_at)
        else {
            return;
        };
        persist_provider_session_id(&data_dir, session_id, &detected);
    });
}

fn provider_session_id_source(
    agent_type: &AgentType,
    display_mode: &str,
    command_snapshot: &str,
) -> Option<ProviderSessionIdSource> {
    if should_attempt_codex_session_capture(command_snapshot) {
        return Some(ProviderSessionIdSource::Codex);
    }
    if grok_session_id_capture::should_attempt(agent_type, display_mode) {
        return Some(ProviderSessionIdSource::GrokTui);
    }
    if antigravity_session_id_capture::should_attempt(agent_type, display_mode) {
        return Some(ProviderSessionIdSource::AntigravityTui);
    }
    if opencode_session_id_capture::should_attempt(agent_type, display_mode) {
        return Some(ProviderSessionIdSource::OpenCodeTui);
    }
    None
}

fn detect_provider_session_id(
    source: ProviderSessionIdSource,
    data_dir: &Path,
    working_dir: &str,
    started_at: i64,
) -> Option<String> {
    match source {
        ProviderSessionIdSource::Codex => {
            let codex_home = codex_session_id_capture::resolve_codex_home()?;
            codex_session_id_capture::resolve(&codex_home, working_dir, started_at)
        }
        ProviderSessionIdSource::GrokTui => {
            let sessions_root = grok_session_id_capture::resolve_sessions_root(data_dir)?;
            grok_session_id_capture::resolve(&sessions_root, working_dir, started_at)
        }
        ProviderSessionIdSource::AntigravityTui => {
            let db_path = antigravity_session_id_capture::resolve_summaries_db_path(data_dir)?;
            antigravity_session_id_capture::resolve(&db_path, working_dir, started_at)
        }
        ProviderSessionIdSource::OpenCodeTui => {
            let db_path = opencode_session_id_capture::resolve_db_path(data_dir)?;
            opencode_session_id_capture::resolve(&db_path, working_dir, started_at)
        }
    }
}

/// 库内 `provider_session_id` 为空时，按本次启动的 cwd 单次补查 Grok / Antigravity / OpenCode 本机会话记录并回写。
///
/// 已有非空标识原样返回，不覆盖。
pub(super) fn backfill_missing_tui_provider_session_id(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    session: &AgentSessionRecord,
    agent_type: &AgentType,
) -> Option<String> {
    let stored = session
        .provider_session_id
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string);
    if stored.is_some() {
        return stored;
    }

    let cwd = preferred_session_cwd(session);
    let detected = if grok_session_id_capture::should_attempt(agent_type, &session.display_mode) {
        let sessions_root = grok_session_id_capture::resolve_sessions_root(data_dir)?;
        grok_session_id_capture::resolve_once(&sessions_root, &cwd, session.started_at)?
    } else if antigravity_session_id_capture::should_attempt(agent_type, &session.display_mode) {
        let db_path = antigravity_session_id_capture::resolve_summaries_db_path(data_dir)?;
        antigravity_session_id_capture::resolve_once(&db_path, &cwd, session.started_at)?
    } else if opencode_session_id_capture::should_attempt(agent_type, &session.display_mode) {
        let db_path = opencode_session_id_capture::resolve_db_path(data_dir)?;
        opencode_session_id_capture::resolve_once(&db_path, &cwd, session.started_at)?
    } else {
        return None;
    };

    service
        .agent_session_repository
        .update_provider_session_id(session.id, &detected)
        .ok()
        .flatten()
        .and_then(|updated| updated.provider_session_id)
        .filter(|value| !value.trim().is_empty())
        .or(Some(detected))
}

/// 兼容既有 Grok 测试调用入口。
#[cfg(test)]
pub(super) fn backfill_missing_grok_provider_session_id(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    session: &AgentSessionRecord,
    agent_type: &AgentType,
) -> Option<String> {
    backfill_missing_tui_provider_session_id(service, data_dir, session, agent_type)
}

fn persist_provider_session_id(data_dir: &Path, session_id: i64, detected: &str) -> Option<String> {
    let database = DatabaseConfig::new(data_dir).open().ok()?;
    MigrationRunner::default().run(&database.connection).ok()?;
    let repository = AgentSessionRepository::new(&database.connection);
    let session = repository
        .update_provider_session_id(session_id, detected)
        .ok()??;
    session.provider_session_id
}

/// 既有 resume 路径：Codex 续接后刷新会话标识（失败不阻断 resume）。
pub(super) fn refresh_provider_session_id_in_data_dir(
    data_dir: &Path,
    session_id: i64,
    working_dir: &str,
    started_at: i64,
) -> Option<String> {
    let detected = detect_provider_session_id(
        ProviderSessionIdSource::Codex,
        data_dir,
        working_dir,
        started_at,
    )?;
    persist_provider_session_id(data_dir, session_id, &detected)
}
