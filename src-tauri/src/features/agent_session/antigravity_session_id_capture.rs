//! Antigravity TUI provider session id 捕获：读取本机
//! `<home>/.gemini/antigravity-cli/conversation_summaries.db` 的 `conversation_summaries` 表，
//! 按 `workspace_uris`（canonical / 字面 cwd 对应 `file://` URI）与 `last_modified_time`
//! 匹配本次启动的最新 `conversation_id`。
//!
//! 与 `grok_session_id_capture` 同构：纯模块，零业务 DB 依赖，输入只有 summary DB 路径与
//! 会话元信息，输出 `Option<String>`。业务库持久化留在编排侧。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use chrono::{DateTime, NaiveDateTime};
use rusqlite::{Connection, OpenFlags};

use crate::local_data_path::user_home_from_data_dir;
use crate::types::agent_profile::AgentType;

const ANTIGRAVITY_SESSION_CAPTURE_TOTAL_MS: u64 = 30_000;
const ANTIGRAVITY_SESSION_CAPTURE_INTERVAL_MS: u64 = 500;
const SESSION_CAPTURE_SLACK_MS: i64 = 1_000;

/// 是否为 Antigravity TUI 会话（决定是否尝试捕获 session_id）。
pub(super) fn should_attempt(agent_type: &AgentType, display_mode: &str) -> bool {
    *agent_type == AgentType::Antigravity && display_mode == "tui"
}

/// 从 user home 解析 Antigravity 本机 summary DB 路径：`<home>/.gemini/antigravity-cli/conversation_summaries.db`。
pub(super) fn summaries_db_path_from_home(home: &Path) -> PathBuf {
    home.join(".gemini")
        .join("antigravity-cli")
        .join("conversation_summaries.db")
}

/// 解析 Antigravity 本机 summary DB 路径：`<user home>/.gemini/antigravity-cli/conversation_summaries.db`。
pub(super) fn resolve_summaries_db_path(data_dir: &Path) -> Option<PathBuf> {
    user_home_from_data_dir(data_dir).map(|home| summaries_db_path_from_home(&home))
}

/// 单次匹配本次会话的 Antigravity conversation_id。续接与展示形式切换在库内标识为空时用它补查。
pub(super) fn resolve_once(db_path: &Path, cwd: &str, started_at: i64) -> Option<String> {
    detect_once(db_path, cwd, started_at)
}

/// 轮询匹配本次会话的 Antigravity conversation_id。命中即返回，未命中按间隔重试至超时。
pub(super) fn resolve(db_path: &Path, cwd: &str, started_at: i64) -> Option<String> {
    detect(
        db_path,
        cwd,
        started_at,
        ANTIGRAVITY_SESSION_CAPTURE_TOTAL_MS,
        ANTIGRAVITY_SESSION_CAPTURE_INTERVAL_MS,
    )
}

fn detect(
    db_path: &Path,
    cwd: &str,
    started_at: i64,
    total_ms: u64,
    interval_ms: u64,
) -> Option<String> {
    let attempts = std::cmp::max(1, total_ms / std::cmp::max(1, interval_ms));
    for attempt in 0..attempts {
        if let Some(session_id) = detect_once(db_path, cwd, started_at) {
            return Some(session_id);
        }
        if attempt + 1 < attempts {
            thread::sleep(Duration::from_millis(interval_ms));
        }
    }
    None
}

fn detect_once(db_path: &Path, cwd: &str, started_at: i64) -> Option<String> {
    if !db_path.is_file() {
        return None;
    }
    let expected_paths = expected_cwd_paths(cwd);
    if expected_paths.is_empty() {
        return None;
    }

    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(200));

    let mut stmt = conn
        .prepare("SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries")
        .ok()?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .ok()?;

    let min_modified_ms = started_at.saturating_sub(SESSION_CAPTURE_SLACK_MS);
    let mut newest: Option<(i64, String)> = None;

    for (raw_id, uris_raw, modified_raw) in rows.flatten() {
        let conversation_id = raw_id.trim();
        let Some(modified_ms) = parse_last_modified_millis(&modified_raw) else {
            continue;
        };
        if conversation_id.is_empty()
            || modified_ms < min_modified_ms
            || !workspace_uris_match(&uris_raw, &expected_paths)
        {
            continue;
        }
        if newest.as_ref().is_none_or(|(ms, _)| modified_ms > *ms) {
            newest = Some((modified_ms, conversation_id.to_string()));
        }
    }
    newest.map(|(_, id)| id)
}

fn expected_cwd_paths(cwd: &str) -> HashSet<String> {
    let mut paths = HashSet::new();
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return paths;
    }
    paths.insert(trim_trailing_slash(trimmed));
    if let Ok(canonical) = fs::canonicalize(trimmed) {
        paths.insert(trim_trailing_slash(&canonical.to_string_lossy()));
    }
    paths
}

fn workspace_uris_match(raw_json: &str, expected_paths: &HashSet<String>) -> bool {
    let Ok(uris) = serde_json::from_str::<Vec<String>>(raw_json) else {
        return false;
    };
    uris.iter().any(|uri| {
        let Some(decoded_path) = file_uri_to_normalized_path(uri) else {
            return false;
        };
        expected_paths.contains(&decoded_path)
            || fs::canonicalize(&decoded_path)
                .ok()
                .map(|c| trim_trailing_slash(&c.to_string_lossy()))
                .is_some_and(|c| expected_paths.contains(&c))
    })
}

fn file_uri_to_normalized_path(uri: &str) -> Option<String> {
    let rest = uri.trim().strip_prefix("file://")?;
    let path_part = rest.strip_prefix("localhost").unwrap_or(rest);
    let decoded = percent_decode(path_part)?;
    (!decoded.is_empty()).then(|| trim_trailing_slash(&decoded))
}

fn trim_trailing_slash(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() && path.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn parse_last_modified_millis(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(parsed.timestamp_millis());
    }
    if let Some((date, rest)) = trimmed.split_once(' ') {
        if let Ok(parsed) = DateTime::parse_from_rfc3339(&format!("{date}T{rest}")) {
            return Some(parsed.timestamp_millis());
        }
    }
    NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f")
        .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S"))
        .ok()
        .map(|dt| dt.and_utc().timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use tempfile::tempdir;

    const STARTED_MS: i64 = 1_776_420_000_000; // 2026-04-17T10:00:00Z

    fn create_db(db_path: &Path) -> Connection {
        let conn = Connection::open(db_path).expect("open sqlite db");
        // 测试写线程与轮询只读线程并发访问同一库，开启 WAL 与忙等超时防止锁竞态触发 disk I/O error。
        conn.busy_timeout(Duration::from_secs(2))
            .expect("set busy timeout");
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
            CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                workspace_uris TEXT NOT NULL,
                last_modified_time TEXT NOT NULL
            );",
        )
        .expect("create table");
        conn
    }

    fn insert_row(conn: &Connection, id: &str, uri: &str, modified: &str) {
        let json = serde_json::to_string(&[uri]).unwrap();
        conn.execute(
            "INSERT INTO conversation_summaries VALUES (?1, 'summary', ?2, ?3)",
            rusqlite::params![id, json, modified],
        )
        .expect("insert row");
    }

    fn file_uri(path: &Path) -> String {
        format!("file://{}", path.display())
    }

    #[test]
    fn should_attempt_and_db_path_resolution() {
        assert!(should_attempt(&AgentType::Antigravity, "tui"));
        assert!(!should_attempt(&AgentType::Antigravity, "json"));
        assert!(!should_attempt(&AgentType::Grok, "tui"));
        assert!(!should_attempt(&AgentType::Codex, "tui"));
        assert_eq!(
            resolve_summaries_db_path(&PathBuf::from("/Users/tester/.redwhisk")),
            Some(PathBuf::from(
                "/Users/tester/.gemini/antigravity-cli/conversation_summaries.db"
            ))
        );
    }

    #[test]
    fn resolve_once_handles_missing_db_and_empty_table() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("conversation_summaries.db");
        assert_eq!(resolve_once(&db, "/tmp/repo", STARTED_MS), None);
        assert!(!db.exists());
        let _conn = create_db(&db);
        assert_eq!(resolve_once(&db, "/tmp/repo", STARTED_MS), None);
    }

    #[test]
    fn resolve_once_excludes_wrong_cwd_and_stale_or_zero_timestamps() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("conversation_summaries.db");
        let (target, other) = (dir.path().join("repo-a"), dir.path().join("repo-b"));
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&other).unwrap();
        let conn = create_db(&db);
        insert_row(
            &conn,
            "other-cwd",
            &file_uri(&other),
            "2026-04-17 10:00:10+00:00",
        );
        insert_row(
            &conn,
            "zero-ts",
            &file_uri(&target),
            "0001-01-01 00:00:00+00:00",
        );
        insert_row(
            &conn,
            "before-win",
            &file_uri(&target),
            "2026-04-17 09:59:58.999+00:00",
        );
        assert_eq!(
            resolve_once(&db, &target.to_string_lossy(), STARTED_MS),
            None
        );
    }

    #[test]
    fn resolve_once_picks_latest_matching_and_accepts_slack_boundary() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("conversation_summaries.db");
        let (target, other) = (dir.path().join("repo-a"), dir.path().join("repo-b"));
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&other).unwrap();
        let conn = create_db(&db);
        insert_row(
            &conn,
            "slack-hit",
            &file_uri(&target),
            "2026-04-17 09:59:59+00:00",
        );
        assert_eq!(
            resolve_once(&db, &target.to_string_lossy(), STARTED_MS).as_deref(),
            Some("slack-hit")
        );
        insert_row(
            &conn,
            "latest",
            &file_uri(&target),
            "2026-04-17 10:00:20.250+00:00",
        );
        insert_row(
            &conn,
            "other-new",
            &file_uri(&other),
            "2026-04-17 10:00:30+00:00",
        );
        assert_eq!(
            resolve_once(&db, &target.to_string_lossy(), STARTED_MS).as_deref(),
            Some("latest")
        );
    }

    #[test]
    fn resolve_once_matches_canonical_literal_and_trailing_slash_uris() {
        let dir = tempdir().unwrap();
        let (real, link) = (dir.path().join("real-repo"), dir.path().join("link-repo"));
        fs::create_dir_all(&real).unwrap();
        symlink(&real, &link).unwrap();
        let canonical = fs::canonicalize(&real).unwrap();

        let db_canon = dir.path().join("canon.db");
        let conn = create_db(&db_canon);
        insert_row(
            &conn,
            "canon-hit",
            &format!("{}/", file_uri(&canonical)),
            "2026-04-17 10:00:05+00:00",
        );
        assert_eq!(
            resolve_once(&db_canon, &link.to_string_lossy(), STARTED_MS).as_deref(),
            Some("canon-hit")
        );

        let db_lit = dir.path().join("lit.db");
        let conn_lit = create_db(&db_lit);
        insert_row(
            &conn_lit,
            "lit-hit",
            &file_uri(&link),
            "2026-04-17 10:00:06+00:00",
        );
        assert_eq!(
            resolve_once(&db_lit, &link.to_string_lossy(), STARTED_MS).as_deref(),
            Some("lit-hit")
        );
    }

    #[test]
    fn detect_retries_until_row_arrives_and_times_out_when_absent() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("conversation_summaries.db");
        let repo = dir.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        assert_eq!(
            detect(&db, &repo.to_string_lossy(), STARTED_MS, 20, 10),
            None
        );

        let (db_writer, uri) = (db.clone(), file_uri(&repo));
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(30));
            let conn = create_db(&db_writer);
            insert_row(&conn, "delayed-conv", &uri, "2026-04-17 10:00:02+00:00");
        });
        let found = detect(&db, &repo.to_string_lossy(), STARTED_MS, 500, 15);
        handle.join().unwrap();
        assert_eq!(found.as_deref(), Some("delayed-conv"));
    }
}
