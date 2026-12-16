//! TUI + Antigravity Issue 归档：读本机 `~/.gemini/antigravity-cli` 会话记录。
//!
//! 仅 `agent_type=antigravity` 时优先读取
//! `<cli_root>/brain/<provider_session_id>/.system_generated/logs/transcript_full.jsonl`
//! （不存在时回退同目录 `transcript.jsonl`）。定位或解析失败返回 `None`，由调用方回退终端提取。

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::Value;

use crate::types::agent_profile::AgentType;

use super::antigravity_session_id_capture::resolve_once;
use super::codex_tui_archive::{
    normalize_archive_block, push_user_archive_block, TuiSessionLogSource,
};

pub(super) const ANTIGRAVITY_CLI_DIR: &str = ".gemini/antigravity-cli";
const BRAIN_DIR: &str = "brain";
const SYSTEM_GENERATED_DIR: &str = ".system_generated";
const LOGS_DIR: &str = "logs";
const TRANSCRIPT_FULL_FILE: &str = "transcript_full.jsonl";
const TRANSCRIPT_COMPACT_FILE: &str = "transcript.jsonl";
const CONVERSATION_SUMMARIES_DB: &str = "conversation_summaries.db";

pub(super) struct AntigravityTurn {
    pub(super) user_text: String,
    pub(super) conclusion: Option<String>,
}

struct AntigravityRecord {
    kind: AntigravityRecordKind,
    tool_calls_present_and_nonempty: bool,
    text: String,
}

enum AntigravityRecordKind {
    User,
    Assistant,
    Other,
}

pub(super) fn antigravity_session_archive_text(source: TuiSessionLogSource<'_>) -> Option<String> {
    let turns = antigravity_session_turns(source)?;
    if turns.is_empty() {
        return None;
    }
    let mut blocks = Vec::new();
    for turn in turns {
        push_user_archive_block(&mut blocks, &turn.user_text);
        if let Some(conclusion) = turn.conclusion.as_deref() {
            push_block(&mut blocks, conclusion);
        }
    }
    let text = blocks.join("\n\n");
    (!text.is_empty()).then_some(text)
}

/// 读取 Antigravity 本机 transcript 并提取已完成的用户/结论轮次；定位或解析失败返回 `None`。
pub(super) fn antigravity_session_turns(
    source: TuiSessionLogSource<'_>,
) -> Option<Vec<AntigravityTurn>> {
    if source.agent_type != Some(&AgentType::Antigravity) {
        return None;
    }
    let cli_root = source.antigravity_cli_root?;
    let resolved_id = resolve_antigravity_session_id(source, cli_root)?;
    let session_id = resolved_id.trim();
    if !is_safe_provider_session_id(session_id) {
        return None;
    }
    let path = antigravity_transcript_path(cli_root, session_id)?;
    let raw = fs::read_to_string(path).ok()?;
    let records = parse_antigravity_records(&raw)?;
    let turns = antigravity_turns(&records);
    (!turns.is_empty()).then_some(turns)
}

fn resolve_antigravity_session_id(
    source: TuiSessionLogSource<'_>,
    cli_root: &Path,
) -> Option<String> {
    // 显式给定非空 provider_session_id（即使非法或目录不存在）时，绝不越权查 summary DB。
    if let Some(explicit) = source.provider_session_id.map(str::trim) {
        if !explicit.is_empty() {
            return Some(explicit.to_string());
        }
    }
    let cwd = source
        .session_cwd
        .filter(|cwd| !cwd.as_os_str().is_empty())?;
    let started_at = source.session_started_at?;
    resolve_once(
        &cli_root.join(CONVERSATION_SUMMARIES_DB),
        &cwd.to_string_lossy(),
        started_at,
    )
}

pub(super) fn is_safe_provider_session_id(id: &str) -> bool {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('\0')
    {
        return false;
    }
    let mut components = Path::new(trimmed).components();
    matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    )
}

fn antigravity_transcript_path(cli_root: &Path, provider_session_id: &str) -> Option<PathBuf> {
    let logs_dir = cli_root
        .join(BRAIN_DIR)
        .join(provider_session_id)
        .join(SYSTEM_GENERATED_DIR)
        .join(LOGS_DIR);
    let primary = logs_dir.join(TRANSCRIPT_FULL_FILE);
    if primary.is_file() {
        return Some(primary);
    }
    let fallback = logs_dir.join(TRANSCRIPT_COMPACT_FILE);
    fallback.is_file().then_some(fallback)
}

fn parse_antigravity_records(raw: &str) -> Option<Vec<AntigravityRecord>> {
    let mut records = Vec::new();
    let mut saw_valid_json = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        saw_valid_json = true;
        records.push(record_from_value(&value));
    }
    saw_valid_json.then_some(records)
}

fn record_from_value(value: &Value) -> AntigravityRecord {
    match value.get("type").and_then(Value::as_str) {
        Some("USER_INPUT") => user_record(value),
        Some("PLANNER_RESPONSE") => assistant_record(value),
        _ => other_record(),
    }
}

fn user_record(value: &Value) -> AntigravityRecord {
    if value.get("source").and_then(Value::as_str) != Some("USER_EXPLICIT") {
        return other_record();
    }
    let Some(content) = value.get("content").and_then(Value::as_str) else {
        return other_record();
    };
    let Some(text) = extract_user_request_body(content) else {
        return other_record();
    };
    AntigravityRecord {
        kind: AntigravityRecordKind::User,
        tool_calls_present_and_nonempty: false,
        text,
    }
}

fn assistant_record(value: &Value) -> AntigravityRecord {
    let source_ok = match value.get("source") {
        None | Some(Value::Null) => true,
        Some(Value::String(src)) => src == "MODEL",
        Some(_) => false,
    };
    if !source_ok {
        return other_record();
    }
    let tool_calls_present_and_nonempty = match value.get("tool_calls") {
        None | Some(Value::Null) => false,
        Some(Value::Array(calls)) => !calls.is_empty(),
        Some(_) => true,
    };
    let text = value
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    AntigravityRecord {
        kind: AntigravityRecordKind::Assistant,
        tool_calls_present_and_nonempty,
        text,
    }
}

fn other_record() -> AntigravityRecord {
    AntigravityRecord {
        kind: AntigravityRecordKind::Other,
        tool_calls_present_and_nonempty: false,
        text: String::new(),
    }
}

fn extract_user_request_body(content: &str) -> Option<String> {
    let open = content.find("<USER_REQUEST>")?;
    let after_open = &content[open + "<USER_REQUEST>".len()..];
    let close = after_open.rfind("</USER_REQUEST>")?;
    let body = after_open[..close].trim();
    (!body.is_empty()).then(|| body.to_string())
}

fn antigravity_turns(records: &[AntigravityRecord]) -> Vec<AntigravityTurn> {
    let user_indexes: Vec<usize> = records
        .iter()
        .enumerate()
        .filter(|(_, record)| matches!(record.kind, AntigravityRecordKind::User))
        .map(|(index, _)| index)
        .collect();
    user_indexes
        .iter()
        .enumerate()
        .map(|(turn_index, &start)| {
            let end = user_indexes
                .get(turn_index + 1)
                .copied()
                .unwrap_or(records.len());
            AntigravityTurn {
                user_text: records[start].text.clone(),
                conclusion: last_finished_assistant(&records[start + 1..end]),
            }
        })
        .collect()
}

fn last_finished_assistant(records: &[AntigravityRecord]) -> Option<String> {
    records.iter().rev().find_map(|record| {
        if !matches!(record.kind, AntigravityRecordKind::Assistant) {
            return None;
        }
        if record.tool_calls_present_and_nonempty || record.text.trim().is_empty() {
            return None;
        }
        Some(record.text.clone())
    })
}

fn push_block(blocks: &mut Vec<String>, text: &str) {
    let normalized = normalize_archive_block(text);
    if !normalized.is_empty() {
        blocks.push(normalized);
    }
}
