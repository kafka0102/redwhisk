//! TUI 会话 Provider session id 异步捕获与缺失单次补查编排。
//!
//! 统一调度 Codex / Grok TUI / Antigravity TUI / OpenCode TUI 的后台捕获与按需单次补查回写。

use std::path::{Path, PathBuf};
use std::thread;

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentSessionRecord;

use super::antigravity_session_id_capture;
use super::codex_session_id_capture::{self, should_attempt_codex_session_capture};
use super::grok_session_id_capture;
use super::grok_tui_archive::TuiArchiveSource;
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
    let user_home = crate::local_data_path::user_home_from_data_dir(data_dir);
    backfill_tui_provider_session_id_with_repo(
        &service.agent_session_repository,
        user_home.as_deref(),
        session,
        agent_type,
        None,
    )
}

/// TUI `provider_session_id` 单次补查定位到的本机存储目标。
pub(super) enum BackfillStoreTarget {
    Grok(PathBuf),
    Antigravity(PathBuf),
    OpenCode(PathBuf),
}

/// 解析单次补查所需的本机存储路径；`user_home` 缺失或为空时不回退读取宿主 `$HOME`。
pub(super) fn resolve_backfill_store_target(
    user_home: Option<&Path>,
    agent_type: &AgentType,
    display_mode: &str,
    grok_sessions_root_override: Option<&Path>,
) -> Option<BackfillStoreTarget> {
    let home = user_home.filter(|path| !path.as_os_str().is_empty());
    if grok_session_id_capture::should_attempt(agent_type, display_mode) {
        let sessions_root = grok_sessions_root_override
            .map(Path::to_path_buf)
            .or_else(|| home.map(grok_session_id_capture::sessions_root_from_home))?;
        Some(BackfillStoreTarget::Grok(sessions_root))
    } else if antigravity_session_id_capture::should_attempt(agent_type, display_mode) {
        let db_path = home.map(antigravity_session_id_capture::summaries_db_path_from_home)?;
        Some(BackfillStoreTarget::Antigravity(db_path))
    } else if opencode_session_id_capture::should_attempt(agent_type, display_mode) {
        let db_path = home.map(super::grok_tui_archive::default_opencode_db_path)?;
        Some(BackfillStoreTarget::OpenCode(db_path))
    } else {
        None
    }
}

/// 归档与续接共享的单次补查核心；`repo` 可绑定普通连接或活动事务。
pub(super) fn backfill_tui_provider_session_id_with_repo(
    repo: &AgentSessionRepository<'_>,
    user_home: Option<&Path>,
    session: &AgentSessionRecord,
    agent_type: &AgentType,
    grok_sessions_root_override: Option<&Path>,
) -> Option<String> {
    let stored = non_empty_provider_session_id(session.provider_session_id.as_deref());
    if stored.is_some() {
        return stored;
    }

    let target = resolve_backfill_store_target(
        user_home,
        agent_type,
        &session.display_mode,
        grok_sessions_root_override,
    )?;
    let cwd = preferred_session_cwd(session);
    let detected = match target {
        BackfillStoreTarget::Grok(sessions_root) => {
            grok_session_id_capture::resolve_once(&sessions_root, &cwd, session.started_at)?
        }
        BackfillStoreTarget::Antigravity(db_path) => {
            antigravity_session_id_capture::resolve_once(&db_path, &cwd, session.started_at)?
        }
        BackfillStoreTarget::OpenCode(db_path) => {
            opencode_session_id_capture::resolve_once(&db_path, &cwd, session.started_at)?
        }
    };

    repo.update_provider_session_id(session.id, &detected)
        .ok()
        .flatten()
        .and_then(|updated| non_empty_provider_session_id(updated.provider_session_id.as_deref()))
        .or(Some(detected))
}

/// 归档前统一补查缺失 `provider_session_id` 并组装 `TuiArchiveSource`。
///
/// 已有非空标识保留原值；原为空/空白且补查未命中时传 `None`。
pub(crate) fn prepare_tui_archive_source_with_backfill(
    repo: &AgentSessionRepository<'_>,
    session: &AgentSessionRecord,
    agent_type: Option<AgentType>,
    codex_home: Option<PathBuf>,
    user_home: Option<&Path>,
    grok_sessions_root_override: Option<PathBuf>,
) -> TuiArchiveSource {
    let resolved = agent_type
        .as_ref()
        .and_then(|kind| {
            backfill_tui_provider_session_id_with_repo(
                repo,
                user_home,
                session,
                kind,
                grok_sessions_root_override.as_deref(),
            )
        })
        .or_else(|| non_empty_provider_session_id(session.provider_session_id.as_deref()));

    TuiArchiveSource::new(
        agent_type,
        session,
        codex_home,
        user_home,
        grok_sessions_root_override,
    )
    .with_provider_session_id(resolved)
}

fn non_empty_provider_session_id(value: Option<&str>) -> Option<String> {
    value
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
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
