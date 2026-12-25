//! Antigravity `transcript.jsonl` 子智能体角色字节预筛与增量偏移缓存。

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::subagent_discovery::{
    process_transcript_entry, query_cached_tree_snapshot_with_change, ConversationTreeSnapshot,
    TranscriptSubagentMeta, SUBAGENT_CREATED_MARKER,
};
use super::summaries_db_cache::{FileSignature, SummariesDbCache};
use super::transcript_usage::{
    is_safe_conversation_id, resolve_transcript_path, AntigravityTreeUsageTracker,
};

const MAX_TRANSCRIPT_LINE_BYTES: usize = 8 * 1024 * 1024;

/// 后台 `SubagentWatcher` 共享缓存集合，集中持有用法、树快照与角色增量状态。
#[derive(Clone, Default)]
pub(super) struct WatcherCaches {
    pub(super) tree_usage: Arc<Mutex<AntigravityTreeUsageTracker>>,
    pub(super) tree_cache: Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>>,
    pub(super) role_cache: Arc<Mutex<TranscriptRoleCache>>,
}

impl WatcherCaches {
    #[cfg(test)]
    pub(super) fn from_parts(
        tree_usage: Arc<Mutex<AntigravityTreeUsageTracker>>,
        tree_cache: Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>>,
    ) -> Self {
        Self {
            tree_usage,
            tree_cache,
            role_cache: Arc::new(Mutex::new(TranscriptRoleCache::default())),
        }
    }

    pub(super) fn query_tree_snapshot_changed(
        &self,
        cli_dir: &Path,
        root_session_id: &str,
    ) -> (Option<ConversationTreeSnapshot>, bool) {
        self.tree_cache
            .lock()
            .ok()
            .map(|mut c| {
                let res = query_cached_tree_snapshot_with_change(&mut c, cli_dir, root_session_id);
                (res.value, res.value_changed)
            })
            .unwrap_or((None, false))
    }

    pub(super) fn resolve_roles_by_parent(
        &self,
        cli_dir: &Path,
        parent_ids: Vec<String>,
    ) -> HashMap<String, HashMap<String, TranscriptSubagentMeta>> {
        let mut roles_by_parent = HashMap::new();
        for parent_id in parent_ids {
            let roles = self
                .role_cache
                .lock()
                .ok()
                .map(|mut rc| rc.resolve_roles(cli_dir, &parent_id))
                .unwrap_or_default();
            roles_by_parent.insert(parent_id, roles);
        }
        roles_by_parent
    }
}

struct RoleCacheEntry {
    path: PathBuf,
    dev: u64,
    ino: u64,
    offset: u64,
    pending: VecDeque<TranscriptSubagentMeta>,
    roles: HashMap<String, TranscriptSubagentMeta>,
    #[cfg(test)]
    last_bytes_read: u64,
    #[cfg(test)]
    open_count: u64,
}

impl RoleCacheEntry {
    fn new(path: PathBuf, sig: FileSignature) -> Self {
        Self {
            path,
            dev: sig.dev,
            ino: sig.ino,
            offset: 0,
            pending: VecDeque::new(),
            roles: HashMap::new(),
            #[cfg(test)]
            last_bytes_read: 0,
            #[cfg(test)]
            open_count: 0,
        }
    }

    fn reset_if_stale(&mut self, path: &Path, sig: FileSignature) {
        if self.path != path || self.dev != sig.dev || self.ino != sig.ino || sig.len < self.offset
        {
            self.path = path.to_path_buf();
            self.dev = sig.dev;
            self.ino = sig.ino;
            self.offset = 0;
            self.pending.clear();
            self.roles.clear();
        }
    }

    fn set_last_bytes_read(&mut self, _bytes: u64) {
        #[cfg(test)]
        {
            self.last_bytes_read = _bytes;
        }
    }
}

/// 按 `parent_id` 缓存 `transcript.jsonl` 的增量偏移与角色配对状态。
#[derive(Default)]
pub(super) struct TranscriptRoleCache {
    entries: HashMap<String, RoleCacheEntry>,
}

impl TranscriptRoleCache {
    /// 增量解析父会话子智能体角色；无变化 0 字节读盘，无尾换行末行在克隆状态上合并返回。
    pub(super) fn resolve_roles(
        &mut self,
        cli_dir: &Path,
        parent_id: &str,
    ) -> HashMap<String, TranscriptSubagentMeta> {
        let trimmed = parent_id.trim();
        let Some(path) = is_safe_conversation_id(trimmed)
            .then(|| resolve_transcript_path(cli_dir, trimmed))
            .flatten()
        else {
            self.entries.remove(trimmed);
            return HashMap::new();
        };
        let sig = FileSignature::from_path(&path);
        if !sig.exists {
            self.entries.remove(trimmed);
            return HashMap::new();
        }
        let entry = self
            .entries
            .entry(trimmed.to_string())
            .or_insert_with(|| RoleCacheEntry::new(path.clone(), sig));
        entry.reset_if_stale(&path, sig);
        if sig.len == entry.offset {
            entry.set_last_bytes_read(0);
            return entry.roles.clone();
        }
        #[cfg(test)]
        {
            entry.open_count = entry.open_count.saturating_add(1);
        }
        let Ok(mut file) = File::open(&path) else {
            self.entries.remove(trimmed);
            return HashMap::new();
        };
        if file.seek(SeekFrom::Start(entry.offset)).is_err() {
            return entry.roles.clone();
        }
        read_incremental_roles(entry, BufReader::new(file))
    }

    #[cfg(test)]
    pub(super) fn last_bytes_read(&self, id: &str) -> u64 {
        self.entries.get(id.trim()).map_or(0, |e| e.last_bytes_read)
    }

    #[cfg(test)]
    pub(super) fn open_count(&self, id: &str) -> u64 {
        self.entries.get(id.trim()).map_or(0, |e| e.open_count)
    }
}

fn read_incremental_roles(
    entry: &mut RoleCacheEntry,
    mut reader: impl BufRead,
) -> HashMap<String, TranscriptSubagentMeta> {
    let (mut line_buf, mut bytes_read) = (Vec::new(), 0u64);
    while let Ok((consumed, saw_newline, exceeded)) =
        read_bounded_line(&mut reader, &mut line_buf, MAX_TRANSCRIPT_LINE_BYTES)
    {
        if consumed == 0 {
            break;
        }
        bytes_read = bytes_read.saturating_add(consumed as u64);
        if saw_newline {
            if !exceeded {
                process_raw_line(&line_buf, &mut entry.pending, &mut entry.roles);
            }
            entry.offset = entry.offset.saturating_add(consumed as u64);
            continue;
        }
        entry.set_last_bytes_read(bytes_read);
        if exceeded {
            return entry.roles.clone();
        }
        // 无尾换行残段不推进 offset，仅在临时克隆上解析合并，避免半行撕裂或重复入队。
        let (mut pending, mut roles) = (entry.pending.clone(), entry.roles.clone());
        process_raw_line(&line_buf, &mut pending, &mut roles);
        return roles;
    }
    entry.set_last_bytes_read(bytes_read);
    entry.roles.clone()
}

/// 零分配字节预筛：仅可能包含 `invoke_subagent` 或子会话创建标记的行进入 JSON 解析。
pub(super) fn line_may_contain_subagent_role(line: &[u8]) -> bool {
    (contains_bytes(line, b"PLANNER_RESPONSE")
        && contains_ascii_ignore_case(line, b"invoke_subagent"))
        || (contains_bytes(line, b"GENERIC")
            && contains_bytes(line, SUBAGENT_CREATED_MARKER.as_bytes()))
}

/// 一次性预筛解析指定 `transcript.jsonl`，供 `subagent_discovery` 复用。
pub(super) fn parse_transcript_roles_prefiltered(
    path: &Path,
) -> HashMap<String, TranscriptSubagentMeta> {
    let Ok(file) = File::open(path) else {
        return HashMap::new();
    };
    let (mut reader, mut line_buf) = (BufReader::new(file), Vec::new());
    let (mut pending, mut roles) = (VecDeque::new(), HashMap::new());
    while let Ok((consumed, _, exceeded)) =
        read_bounded_line(&mut reader, &mut line_buf, MAX_TRANSCRIPT_LINE_BYTES)
    {
        if consumed == 0 {
            break;
        }
        if !exceeded {
            process_raw_line(&line_buf, &mut pending, &mut roles);
        }
    }
    roles
}

pub(super) fn read_bounded_line(
    reader: &mut impl BufRead,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<(usize, bool, bool)> {
    buf.clear();
    let (mut total, mut exceeded) = (0usize, false);
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok((total, false, exceeded));
        }
        let nl = available.iter().position(|&b| b == b'\n');
        let (copy_len, consume_len) = nl.map_or((available.len(), available.len()), |p| (p, p + 1));
        if !exceeded && buf.len() + copy_len <= max_bytes {
            buf.extend_from_slice(&available[..copy_len]);
        } else {
            exceeded = true;
            buf.clear();
        }
        reader.consume(consume_len);
        total += consume_len;
        if nl.is_some() {
            return Ok((total, true, exceeded));
        }
    }
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn contains_ascii_ignore_case(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn process_raw_line(
    raw_line: &[u8],
    pending: &mut VecDeque<TranscriptSubagentMeta>,
    roles: &mut HashMap<String, TranscriptSubagentMeta>,
) {
    let trimmed = raw_line.trim_ascii();
    if trimmed.is_empty() || !line_may_contain_subagent_role(trimmed) {
        return;
    }
    if let Ok(entry) = serde_json::from_slice::<Value>(trimmed) {
        process_transcript_entry(&entry, pending, roles);
    }
}
