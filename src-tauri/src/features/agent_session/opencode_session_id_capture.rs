//! OpenCode TUI provider session id 捕获：只读读取本机 `opencode.db` 的 `session` 表，
//! 过滤非子代理（`parent_id IS NULL`）、目录匹配（去尾斜杠字面比对与 `fs::canonicalize`
//! 兼容比对）与启动时间窗口内的记录，按 `(time_created DESC, id DESC)` 取最新 `id`。
//!
//! 与 `antigravity_session_id_capture` 同构：纯模块，零业务 DB 依赖；业务库持久化留在编排侧。

use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::local_data_path::user_home_from_data_dir;
use crate::types::agent_profile::AgentType;

use super::grok_tui_archive::default_opencode_db_path;

const OPENCODE_SESSION_CAPTURE_TOTAL_MS: u64 = 30_000;
const OPENCODE_SESSION_CAPTURE_INTERVAL_MS: u64 = 500;
const SESSION_CAPTURE_SLACK_MS: i64 = 1_000;
const OPENCODE_DB_BUSY_TIMEOUT_MS: u64 = 200;

/// 仅当 `agent_type == OpenCode` 且 `display_mode == "tui"` 时尝试捕获或补查。
pub(super) fn should_attempt(agent_type: &AgentType, display_mode: &str) -> bool {
    *agent_type == AgentType::OpenCode && display_mode == "tui"
}

/// 解析本机 `opencode.db` 路径：复用 `user_home_from_data_dir` 与 `default_opencode_db_path`
/// （遵循非空 `XDG_DATA_HOME` 覆盖与 `<home>/.local/share/opencode/opencode.db` 回退）。
pub(super) fn resolve_db_path(data_dir: &Path) -> Option<PathBuf> {
    user_home_from_data_dir(data_dir).map(|home| default_opencode_db_path(&home))
}

/// 比较两个工作目录是否指向同一位置：去空白非空后先比对去尾斜杠字面路径，
/// 未命中再对双边做 `fs::canonicalize` 后比对，兼容 macOS symlink 与尾斜杠差异。
pub(super) fn session_directories_match(left: &str, right: &str) -> bool {
    let left = left.trim();
    let right = right.trim();
    if left.is_empty() || right.is_empty() {
        return false;
    }

    let left_literal = trim_trailing_slash(left);
    let right_literal = trim_trailing_slash(right);
    if left_literal == right_literal {
        return true;
    }

    match (
        canonical_normalized(&left_literal),
        canonical_normalized(&right_literal),
    ) {
        (Some(left_canon), Some(right_canon)) => left_canon == right_canon,
        _ => false,
    }
}

/// 单次从 `opencode.db` 匹配本次会话的 `id`。续接、切模式与归档前补查使用此入口。
pub(super) fn resolve_once(db_path: &Path, cwd: &str, started_at: i64) -> Option<String> {
    if !db_path.is_file() || cwd.trim().is_empty() {
        return None;
    }

    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(OPENCODE_DB_BUSY_TIMEOUT_MS));

    let mut stmt = conn
        .prepare(
            "SELECT id, directory, time_created
             FROM session
             WHERE parent_id IS NULL
             ORDER BY time_created DESC, id DESC",
        )
        .ok()?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<i64>>(2)?,
            ))
        })
        .ok()?;

    let min_created_ms = started_at.saturating_sub(SESSION_CAPTURE_SLACK_MS);
    for (raw_id, raw_directory, raw_time_created) in rows.flatten() {
        let Some(id) = raw_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) else {
            continue;
        };
        let Some(directory) = raw_directory
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        else {
            continue;
        };
        let Some(time_created) = raw_time_created else {
            continue;
        };
        if time_created < min_created_ms || !session_directories_match(directory, cwd) {
            continue;
        }
        return Some(id.to_string());
    }

    None
}

/// 轮询匹配本次会话的 OpenCode session id。命中即返回，未命中按间隔重试至 30 秒超时。
pub(super) fn resolve(db_path: &Path, cwd: &str, started_at: i64) -> Option<String> {
    detect(
        db_path,
        cwd,
        started_at,
        OPENCODE_SESSION_CAPTURE_TOTAL_MS,
        OPENCODE_SESSION_CAPTURE_INTERVAL_MS,
    )
}

pub(super) fn detect(
    db_path: &Path,
    cwd: &str,
    started_at: i64,
    total_ms: u64,
    interval_ms: u64,
) -> Option<String> {
    let attempts = std::cmp::max(1, total_ms / std::cmp::max(1, interval_ms));
    for attempt in 0..attempts {
        if let Some(session_id) = resolve_once(db_path, cwd, started_at) {
            return Some(session_id);
        }
        if attempt + 1 < attempts {
            thread::sleep(Duration::from_millis(interval_ms));
        }
    }
    None
}

fn canonical_normalized(path: &str) -> Option<String> {
    fs::canonicalize(path)
        .ok()
        .map(|resolved| trim_trailing_slash(&resolved.to_string_lossy()))
}

fn trim_trailing_slash(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() && path.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}
