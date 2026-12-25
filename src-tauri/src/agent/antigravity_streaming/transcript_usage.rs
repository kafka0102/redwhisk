//! Antigravity 本机对话树 `transcript.jsonl` 增量 Token 用量尾读（主会话 + 全部子智能体）。
//!
//! 参照 `codex_session_log::CodexSessionLogTail`，按字节偏移增量读取
//! `<cli_dir>/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
//! （缺失时回退 `transcript_full.jsonl`），汇总整棵会话树的累计输入/输出/缓存。

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use crate::agent::antigravity_streaming::subagent_discovery::DiscoveredSubagent;
use crate::agent::session_token_usage::SessionTokenUsage;

const BRAIN_DIR: &str = "brain";
const SYSTEM_GENERATED_DIR: &str = ".system_generated";
const LOGS_DIR: &str = "logs";
const TRANSCRIPT_COMPACT_FILE: &str = "transcript.jsonl";
const TRANSCRIPT_FULL_FILE: &str = "transcript_full.jsonl";
const TOKEN_FIELD_NEEDLE: &[u8] = b"_tokens";

#[derive(Deserialize)]
struct TranscriptTokenLine {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_tokens: Option<u64>,
    #[serde(default)]
    cache_write_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_tokens: Option<u64>,
}

/// 校验 `conversation_id` 为安全单级路径段，防目录穿越。
pub(crate) fn is_safe_conversation_id(id: &str) -> bool {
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

/// 解析 `<cli_dir>/brain/<id>/.system_generated/logs/transcript.jsonl`（缺失时回退 `transcript_full.jsonl`）。
pub(crate) fn resolve_transcript_path(cli_dir: &Path, conversation_id: &str) -> Option<PathBuf> {
    let id = conversation_id.trim();
    if !is_safe_conversation_id(id) {
        return None;
    }
    let logs_dir = cli_dir
        .join(BRAIN_DIR)
        .join(id)
        .join(SYSTEM_GENERATED_DIR)
        .join(LOGS_DIR);
    let primary = logs_dir.join(TRANSCRIPT_COMPACT_FILE);
    if primary.is_file() {
        return Some(primary);
    }
    let fallback = logs_dir.join(TRANSCRIPT_FULL_FILE);
    fallback.is_file().then_some(fallback)
}

/// 单个 Antigravity 会话 `transcript.jsonl` 的增量字节尾读器。
#[derive(Debug, Default)]
pub(crate) struct TranscriptUsageTail {
    path: Option<PathBuf>,
    offset: u64,
    usage: SessionTokenUsage,
    has_usage: bool,
    terminal_settled: bool,
    settled_last_modified_time: Option<String>,
    #[cfg(test)]
    poll_attempts: usize,
}

impl TranscriptUsageTail {
    /// 增量读取新增完整行；IO 或 JSON 异常静默跳过且不回退已有累计值。
    pub(crate) fn poll(&mut self, cli_dir: &Path, conversation_id: &str) {
        #[cfg(test)]
        {
            self.poll_attempts = self.poll_attempts.saturating_add(1);
        }
        if self.path.is_none() {
            self.path = resolve_transcript_path(cli_dir, conversation_id);
        }
        let Some(path) = self.path.clone() else {
            return;
        };
        let Ok(metadata) = fs::metadata(&path) else {
            self.path = None;
            return;
        };
        let length = metadata.len();
        if length == self.offset {
            return;
        }
        if length < self.offset {
            self.offset = 0;
            self.usage = SessionTokenUsage::default();
            self.has_usage = false;
        }
        let Ok(mut file) = File::open(&path) else {
            self.path = None;
            return;
        };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return;
        }
        let mut buffer = Vec::new();
        if file.read_to_end(&mut buffer).is_err() {
            return;
        }
        let Some(last_newline) = buffer.iter().rposition(|byte| *byte == b'\n') else {
            return;
        };
        let consumed = last_newline + 1;
        for raw_line in buffer[..consumed].split(|byte| *byte == b'\n') {
            self.ingest_line(raw_line);
        }
        self.offset += consumed as u64;
    }

    fn ingest_line(&mut self, raw_line: &[u8]) {
        let trimmed = raw_line.trim_ascii();
        if trimmed.is_empty()
            || !trimmed
                .windows(TOKEN_FIELD_NEEDLE.len())
                .any(|window| window == TOKEN_FIELD_NEEDLE)
        {
            return;
        }
        let Ok(parsed) = serde_json::from_slice::<TranscriptTokenLine>(trimmed) else {
            return;
        };
        let has_any = parsed.input_tokens.is_some()
            || parsed.output_tokens.is_some()
            || parsed.cache_read_tokens.is_some()
            || parsed.cache_write_tokens.is_some()
            || parsed.cache_creation_tokens.is_some();
        if !has_any {
            return;
        }
        self.has_usage = true;
        let cache_write = parsed
            .cache_write_tokens
            .or(parsed.cache_creation_tokens)
            .unwrap_or(0);
        let input = parsed.input_tokens.unwrap_or(0).saturating_add(cache_write);
        self.usage.input = self.usage.input.saturating_add(input);
        self.usage.output = self
            .usage
            .output
            .saturating_add(parsed.output_tokens.unwrap_or(0));
        self.usage.cache = self
            .usage
            .cache
            .saturating_add(parsed.cache_read_tokens.unwrap_or(0));
    }
}

/// 跨整棵 Antigravity 会话树（主会话 + 全部子孙）聚合累计 Token 用量。
#[derive(Debug, Default)]
pub(crate) struct AntigravityTreeUsageTracker {
    tails: HashMap<String, TranscriptUsageTail>,
    last_emitted: Option<SessionTokenUsage>,
}

impl AntigravityTreeUsageTracker {
    /// 轮询主会话与全部已发现/历史追踪过的子孙会话，汇总已有用量的总快照。
    pub(crate) fn poll_snapshot(
        &mut self,
        cli_dir: &Path,
        root_session_id: &str,
        descendants: &[DiscoveredSubagent],
    ) -> Option<SessionTokenUsage> {
        let root_id = root_session_id.trim();
        if is_safe_conversation_id(root_id) && !self.tails.contains_key(root_id) {
            self.tails
                .insert(root_id.to_string(), TranscriptUsageTail::default());
        }
        let mut active_descendants: HashMap<&str, (bool, &str)> = HashMap::new();
        for child in descendants {
            let id = child.conversation_id.trim();
            if is_safe_conversation_id(id) {
                if !self.tails.contains_key(id) {
                    self.tails
                        .insert(id.to_string(), TranscriptUsageTail::default());
                }
                active_descendants
                    .insert(id, (child.is_running, child.last_modified_time.as_str()));
            }
        }

        let mut total = SessionTokenUsage::default();
        let mut any_usage = false;
        for (id, tail) in &mut self.tails {
            if id == root_id {
                tail.poll(cli_dir, id);
            } else if let Some(&(is_running, last_modified_time)) =
                active_descendants.get(id.as_str())
            {
                if is_running {
                    tail.terminal_settled = false;
                    tail.settled_last_modified_time = None;
                    tail.poll(cli_dir, id);
                } else if !tail.terminal_settled
                    || tail.settled_last_modified_time.as_deref() != Some(last_modified_time)
                {
                    tail.poll(cli_dir, id);
                    tail.terminal_settled = true;
                    tail.settled_last_modified_time = Some(last_modified_time.to_string());
                }
            } else if !tail.terminal_settled {
                tail.poll(cli_dir, id);
                tail.terminal_settled = true;
            }
            if tail.has_usage {
                any_usage = true;
                total = add_usage(total, tail.usage);
            }
        }
        any_usage.then_some(total)
    }

    #[cfg(test)]
    pub(crate) fn poll_attempts(&self, id: &str) -> usize {
        self.tails
            .get(id.trim())
            .map_or(0, |tail| tail.poll_attempts)
    }

    /// 轮询并返回自上次发出以来发生变化的新快照；无变化或尚无用量时返回 `None`。
    pub(crate) fn poll_if_changed(
        &mut self,
        cli_dir: &Path,
        root_session_id: &str,
        descendants: &[DiscoveredSubagent],
    ) -> Option<SessionTokenUsage> {
        let current = self.poll_snapshot(cli_dir, root_session_id, descendants)?;
        if self.last_emitted == Some(current) {
            return None;
        }
        self.last_emitted = Some(current);
        Some(current)
    }

    /// 同步记录由其它路径（如 `TurnCompleted`）刚发出的快照，避免紧随其后的扫描重复广播。
    pub(crate) fn note_emitted(&mut self, snapshot: SessionTokenUsage) {
        self.last_emitted = Some(snapshot);
    }
}

fn add_usage(acc: SessionTokenUsage, next: SessionTokenUsage) -> SessionTokenUsage {
    SessionTokenUsage {
        input: acc.input.saturating_add(next.input),
        output: acc.output.saturating_add(next.output),
        cache: acc.cache.saturating_add(next.cache),
    }
}

#[cfg(test)]
#[path = "transcript_usage_tests.rs"]
mod tests;
