//! Antigravity TUI transcript 末尾未回答 `ask_question` 的纯解析检测。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::antigravity_tui_archive::is_safe_provider_session_id;

const BRAIN_DIR: &str = "brain";
const SYSTEM_GENERATED_DIR: &str = ".system_generated";
const LOGS_DIR: &str = "logs";
const TRANSCRIPT_COMPACT_FILE: &str = "transcript.jsonl";
const TRANSCRIPT_FULL_FILE: &str = "transcript_full.jsonl";
const TAIL_READ_BYTES: u64 = 64 * 1024;
const TAIL_READ_MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PendingAskQuestionKey {
    pub(super) step_index: Option<i64>,
    pub(super) created_at: Option<String>,
    pub(super) file_len: u64,
}

/// 检测根会话 transcript 最后一条非空记录是否为已落盘且尚未回答的 `ask_question`。
pub(super) fn detect_pending_ask_question(
    cli_root: &Path,
    root_session_id: &str,
) -> Option<PendingAskQuestionKey> {
    let path = transcript_path_prefer_compact(cli_root, root_session_id)?;
    let (tail_text, file_len) = read_tail_text(&path)?;
    let last_line = tail_text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let value = serde_json::from_str::<Value>(last_line).ok()?;
    if !is_pending_ask_question_record(&value) {
        return None;
    }
    Some(PendingAskQuestionKey {
        step_index: value.get("step_index").and_then(Value::as_i64),
        created_at: value
            .get("created_at")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        file_len,
    })
}

pub(super) fn transcript_path_prefer_compact(
    cli_root: &Path,
    root_session_id: &str,
) -> Option<PathBuf> {
    let session_id = root_session_id.trim();
    if !is_safe_provider_session_id(session_id) {
        return None;
    }
    let logs_dir = cli_root
        .join(BRAIN_DIR)
        .join(session_id)
        .join(SYSTEM_GENERATED_DIR)
        .join(LOGS_DIR);
    let compact = logs_dir.join(TRANSCRIPT_COMPACT_FILE);
    if compact.is_file() {
        return Some(compact);
    }
    let full = logs_dir.join(TRANSCRIPT_FULL_FILE);
    full.is_file().then_some(full)
}

fn read_tail_text(path: &Path) -> Option<(String, u64)> {
    read_tail_text_bounded(path, TAIL_READ_BYTES, TAIL_READ_MAX_BYTES)
}

/// 复用已打开文件句柄按倍增窗口倒序读取末尾最后一条非空行，超过 `max_bytes` 直接返回 `None`。
pub(super) fn read_tail_text_bounded(
    path: &Path,
    initial_bytes: u64,
    max_bytes: u64,
) -> Option<(String, u64)> {
    if max_bytes == 0 {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len == 0 {
        return None;
    }
    let mut window = initial_bytes.max(1).min(max_bytes);
    loop {
        let start = file_len.saturating_sub(window);
        let read_len = usize::try_from(file_len.saturating_sub(start)).ok()?;
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut buf = vec![0u8; read_len];
        file.read_exact(&mut buf).ok()?;
        // 先剥离尾随空白与换行，避免超长单行带尾随 `\n` 时被误切为空。
        let trimmed_end = buf
            .iter()
            .rposition(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            .map_or(0, |idx| idx + 1);
        if trimmed_end == 0 {
            if start == 0 || window >= max_bytes {
                return None;
            }
            window = window.saturating_mul(2).min(max_bytes);
            continue;
        }
        let trimmed = &buf[..trimmed_end];
        if let Some(newline_pos) = trimmed.iter().rposition(|&byte| byte == b'\n') {
            let text = std::str::from_utf8(&trimmed[newline_pos + 1..])
                .ok()?
                .to_string();
            return Some((text, file_len));
        }
        if start == 0 {
            let text = std::str::from_utf8(trimmed).ok()?.to_string();
            return Some((text, file_len));
        }
        if window >= max_bytes {
            return None;
        }
        window = window.saturating_mul(2).min(max_bytes);
    }
}

fn is_pending_ask_question_record(value: &Value) -> bool {
    if value.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE") {
        return false;
    }
    if value.get("status").and_then(Value::as_str) != Some("DONE") {
        return false;
    }
    let source_ok = match value.get("source") {
        None | Some(Value::Null) => true,
        Some(Value::String(src)) => src == "MODEL",
        Some(_) => false,
    };
    if !source_ok {
        return false;
    }
    value
        .get("tool_calls")
        .and_then(Value::as_array)
        .is_some_and(|calls| {
            calls
                .iter()
                .any(|call| call.get("name").and_then(Value::as_str) == Some("ask_question"))
        })
}
