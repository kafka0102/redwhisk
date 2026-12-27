//! 增量时间轴有界状态缓存、文件身份校验与游标预检。

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::features::agent_session::session_log_gzip::{
    is_gzip_log_path, open_session_log_reader, session_log_logical_len,
};
use crate::features::agent_session::session_log_line::read_session_log_line_at;
use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{AgentPermissionRequest, AgentTimelineItem};

const STATE_CACHE_MAX_ENTRIES: usize = 64;

#[cfg(unix)]
pub(super) type FileIdentity = (u64, u64);
#[cfg(not(unix))]
pub(super) type FileIdentity = ();

pub(super) fn file_identity(meta: &fs::Metadata) -> FileIdentity {
    #[cfg(unix)]
    return (meta.dev(), meta.ino());
    #[cfg(not(unix))]
    let _ = meta;
}

#[cfg(test)]
pub(in crate::features::agent_session) fn test_file_identity(dev: u64, ino: u64) -> FileIdentity {
    #[cfg(unix)]
    return (dev, ino);
    #[cfg(not(unix))]
    {
        let _ = (dev, ino);
    }
}

pub(in crate::features::agent_session) enum CursorPreflight {
    Proceed,
    ResetRequired,
    UnstructuredFallback,
}

#[derive(Clone)]
enum PermissionOp {
    Requested(AgentPermissionRequest),
    Resolved(String),
}

#[derive(Clone, Default)]
pub(in crate::features::agent_session) struct TimelineState {
    pub(in crate::features::agent_session) saw_structured_line: bool,
    pub(in crate::features::agent_session) latest_roster: Vec<AgentTimelineItem>,
    pub(in crate::features::agent_session) pending_permissions: Vec<AgentPermissionRequest>,
    pub(in crate::features::agent_session) effort: Option<String>,
    pub(in crate::features::agent_session) model: Option<String>,
}

#[derive(Default)]
pub(in crate::features::agent_session) struct StateDelta {
    pub(in crate::features::agent_session) saw_structured_line: bool,
    roster_updates: Vec<AgentTimelineItem>,
    permission_ops: Vec<PermissionOp>,
    effort_update: Option<Option<String>>,
    model_update: Option<String>,
}

impl StateDelta {
    pub(in crate::features::agent_session) fn record_roster(&mut self, item: AgentTimelineItem) {
        if roster_id(&item).is_some() {
            self.roster_updates.push(item);
        }
    }
    pub(in crate::features::agent_session) fn record_permission_requested(
        &mut self,
        req: AgentPermissionRequest,
    ) {
        self.permission_ops.push(PermissionOp::Requested(req));
    }
    pub(in crate::features::agent_session) fn record_permission_resolved(&mut self, id: String) {
        self.permission_ops.push(PermissionOp::Resolved(id));
    }
    pub(in crate::features::agent_session) fn record_effort(&mut self, effort: Option<String>) {
        self.effort_update = Some(effort);
    }
    pub(in crate::features::agent_session) fn record_model(&mut self, model_id: String) {
        self.model_update = Some(model_id);
    }
    pub(in crate::features::agent_session) fn apply_into(self, state: &mut TimelineState) {
        state.saw_structured_line |= self.saw_structured_line;
        for item in self.roster_updates {
            upsert_latest_roster(&mut state.latest_roster, item);
        }
        for op in self.permission_ops {
            match op {
                PermissionOp::Requested(r)
                    if !state.pending_permissions.iter().any(|p| p.id == r.id) =>
                {
                    state.pending_permissions.push(r)
                }
                PermissionOp::Resolved(id) => state.pending_permissions.retain(|p| p.id != id),
                _ => {}
            }
        }
        if let Some(effort) = self.effort_update {
            state.effort = effort;
        }
        if let Some(model) = self.model_update {
            state.model = Some(model);
        }
    }
}

#[derive(Clone)]
pub(in crate::features::agent_session) struct CachedState {
    path: PathBuf,
    identity: FileIdentity,
    pub(in crate::features::agent_session) scanned_offset: u64,
    pub(in crate::features::agent_session) state: TimelineState,
}

#[derive(Default)]
pub(in crate::features::agent_session) struct StateCache {
    entries: VecDeque<CachedState>,
}

impl StateCache {
    pub(in crate::features::agent_session) fn lookup(
        &mut self,
        path: &Path,
        id: FileIdentity,
        len: u64,
    ) -> Option<CachedState> {
        let idx = self.entries.iter().position(|e| e.path == path)?;
        if self.entries[idx].identity != id || self.entries[idx].scanned_offset > len {
            self.entries.remove(idx);
            return None;
        }
        let entry = self.entries.remove(idx)?;
        self.entries.push_back(entry.clone());
        Some(entry)
    }
    pub(in crate::features::agent_session) fn store(
        &mut self,
        path: &Path,
        id: FileIdentity,
        offset: u64,
        state: TimelineState,
    ) {
        if !state.saw_structured_line {
            return;
        }
        if let Some(idx) = self.entries.iter().position(|e| e.path == path) {
            if self.entries[idx].identity == id && offset < self.entries[idx].scanned_offset {
                return;
            }
            self.entries.remove(idx);
        } else if self.entries.len() >= STATE_CACHE_MAX_ENTRIES {
            self.entries.pop_front();
        }
        self.entries.push_back(CachedState {
            path: path.to_path_buf(),
            identity: id,
            scanned_offset: offset,
            state,
        });
    }
    fn evict(&mut self, path: &Path) -> bool {
        let before = self.entries.len();
        self.entries.retain(|e| e.path != path);
        self.entries.len() < before
    }
    fn evict_if_identity_mismatch(&mut self, path: &Path, id: FileIdentity) -> bool {
        let Some(idx) = self.entries.iter().position(|e| e.path == path) else {
            return false;
        };
        if self.entries[idx].identity != id {
            self.entries.remove(idx);
            return true;
        }
        false
    }
}

fn with_cache<R>(f: impl FnOnce(&mut StateCache) -> R) -> R {
    static CACHE: OnceLock<Mutex<StateCache>> = OnceLock::new();
    let mut guard = CACHE
        .get_or_init(|| Mutex::new(StateCache::default()))
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    f(&mut guard)
}

pub(super) fn lookup_cached_state(path: &Path, id: FileIdentity, len: u64) -> Option<CachedState> {
    with_cache(|c| c.lookup(path, id, len))
}

pub(super) fn store_cached_state(path: &Path, id: FileIdentity, offset: u64, state: TimelineState) {
    with_cache(|c| c.store(path, id, offset, state));
}

pub(super) fn evict_cached_state(path: &Path) -> bool {
    with_cache(|c| c.evict(path))
}

fn has_identity_mismatch_and_evict(path: &Path, id: FileIdentity) -> bool {
    with_cache(|c| c.evict_if_identity_mismatch(path, id))
}

pub(in crate::features::agent_session) fn record_full_or_window_state(
    path: &Path,
    meta: &fs::Metadata,
    state: TimelineState,
) {
    store_cached_state(path, file_identity(meta), meta.len(), state);
}

pub(in crate::features::agent_session) fn cursor_needs_full_replace(
    path: &Path,
    since_log_offset: Option<u64>,
) -> bool {
    since_log_offset.is_some_and(|cursor| {
        let len = if is_gzip_log_path(path) {
            match session_log_logical_len(path) {
                Ok(len) => len,
                Err(_) => return true,
            }
        } else {
            match fs::metadata(path) {
                Ok(m) => m.len(),
                Err(_) => return true,
            }
        };
        is_cursor_invalid(path, len, cursor)
    })
}

pub(in crate::features::agent_session) fn preflight_cursor(
    path: &Path,
    cursor: u64,
) -> CursorPreflight {
    let Ok(meta) = fs::metadata(path) else {
        evict_cached_state(path);
        super::record_read_stats(0, 0);
        return CursorPreflight::ResetRequired;
    };
    if has_identity_mismatch_and_evict(path, file_identity(&meta)) {
        super::record_read_stats(0, 0);
        return CursorPreflight::ResetRequired;
    }
    let len = if is_gzip_log_path(path) {
        match session_log_logical_len(path) {
            Ok(len) => len,
            Err(_) => {
                super::record_read_stats(0, 0);
                return CursorPreflight::ResetRequired;
            }
        }
    } else {
        meta.len()
    };
    if !is_cursor_invalid(path, len, cursor) {
        return CursorPreflight::Proceed;
    }
    let was_structured = cursor > len && evict_cached_state(path);
    super::record_read_stats(0, 0);
    let is_structured = if len == 0 {
        was_structured
    } else {
        first_non_empty_line_is_structured(path).unwrap_or(false)
    };
    if is_structured {
        CursorPreflight::ResetRequired
    } else {
        CursorPreflight::UnstructuredFallback
    }
}

fn is_cursor_invalid(path: &Path, file_len: u64, cursor: u64) -> bool {
    if cursor > file_len {
        return true;
    }
    if cursor == 0 || cursor == file_len {
        return false;
    }
    let Ok(line) = read_session_log_line_at(path, cursor) else {
        return true;
    };
    let start = line
        .bytes()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(line.len());
    line.as_bytes()
        .get(start)
        .is_none_or(|b| *b != b'{' && *b != b'[')
}

fn first_non_empty_line_is_structured(path: &Path) -> io::Result<bool> {
    let mut reader = open_session_log_reader(path)?;
    let mut line = Vec::new();
    loop {
        let read = super::read_bounded_line(&mut reader, &mut line, super::MAX_LINE_BYTES)?;
        if read.bytes_read == 0 || read.overflowed {
            return Ok(false);
        }
        if !line.iter().all(u8::is_ascii_whitespace) {
            return Ok(super::line_is_structured(&line));
        }
    }
}

pub(in crate::features::agent_session) fn roster_id(item: &AgentTimelineItem) -> Option<&str> {
    match item {
        AgentTimelineItem::SubagentRoster { subagent_id, .. } => Some(subagent_id.as_str()),
        _ => None,
    }
}

fn upsert_latest_roster(latest: &mut Vec<AgentTimelineItem>, item: AgentTimelineItem) {
    let Some(id) = roster_id(&item) else { return };
    match latest.iter_mut().find(|e| roster_id(e) == Some(id)) {
        Some(existing) => *existing = item,
        None => latest.push(item),
    }
}

pub(in crate::features::agent_session) fn prepend_missing_roster(
    items: &mut Vec<TimelineHistoryItem>,
    latest: Vec<AgentTimelineItem>,
) {
    let seen: HashSet<String> = items
        .iter()
        .filter_map(|e| roster_id(&e.item).map(str::to_string))
        .collect();
    let mut missing: Vec<_> = latest
        .into_iter()
        .filter(|i| roster_id(i).is_some_and(|id| !seen.contains(id)))
        .map(|item| TimelineHistoryItem {
            item,
            log_offset: None,
            turn_id: None,
        })
        .collect();
    if !missing.is_empty() {
        missing.append(items);
        *items = missing;
    }
}
