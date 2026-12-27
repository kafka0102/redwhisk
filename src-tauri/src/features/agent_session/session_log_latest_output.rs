use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use crate::types::agent_session_stream::AgentStreamEvent;

use super::service::strip_terminal_control_sequences;
use super::session_log_gzip::{
    is_gzip_log_path, read_terminal_snapshot_compat, scan_gzip_latest_output,
};
use super::timeline::{
    latest_output_from_text, latest_output_from_timeline_item, structured_events_from_log_line,
    TIMELINE_LOG_SNAPSHOT_MAX_BYTES,
};

const TAIL_CHUNK_START_BYTES: u64 = 64 * 1024;
const TAIL_CHUNK_MAX_BYTES: u64 = 1024 * 1024;
const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;
const TERMINAL_CACHE_MAX_ENTRIES: usize = 1024;

#[cfg(test)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct LogReadMetrics {
    pub file_opens: usize,
    pub bytes_read: u64,
}

#[cfg(test)]
std::thread_local! {
    static LOG_READ_METRICS: std::cell::Cell<LogReadMetrics> = const {
        std::cell::Cell::new(LogReadMetrics { file_opens: 0, bytes_read: 0 })
    };
}

#[cfg(test)]
pub(super) fn reset_log_read_metrics() {
    LOG_READ_METRICS.with(|m| m.set(LogReadMetrics::default()));
}

#[cfg(test)]
pub(super) fn read_log_read_metrics() -> LogReadMetrics {
    LOG_READ_METRICS.with(|m| m.get())
}

#[cfg(test)]
fn record_log_read(opens: usize, bytes: u64) {
    LOG_READ_METRICS.with(|m| {
        let cur = m.get();
        m.set(LogReadMetrics {
            file_opens: cur.file_opens + opens,
            bytes_read: cur.bytes_read + bytes,
        });
    });
}

type CacheEntry = (Option<SystemTime>, u64, Option<String>);

pub(super) struct LatestOutputCache {
    capacity: usize,
    entries: HashMap<PathBuf, CacheEntry>,
    order: VecDeque<PathBuf>,
}

impl LatestOutputCache {
    pub(super) fn with_capacity(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    pub(super) fn get(
        &self,
        path: &Path,
        modified: Option<SystemTime>,
        len: u64,
    ) -> Option<Option<String>> {
        let (cached_mod, cached_len, output) = self.entries.get(path)?;
        (*cached_mod == modified && *cached_len == len).then(|| output.clone())
    }

    pub(super) fn insert(
        &mut self,
        path: PathBuf,
        modified: Option<SystemTime>,
        len: u64,
        output: Option<String>,
    ) {
        if let Some(existing) = self.entries.get_mut(&path) {
            *existing = (modified, len, output);
            return;
        }
        while self.entries.len() >= self.capacity {
            let Some(evicted) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&evicted);
        }
        self.order.push_back(path.clone());
        self.entries.insert(path, (modified, len, output));
    }
}

fn terminal_cache() -> &'static Mutex<LatestOutputCache> {
    static CACHE: OnceLock<Mutex<LatestOutputCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(LatestOutputCache::with_capacity(TERMINAL_CACHE_MAX_ENTRIES)))
}

enum ReverseScanOutcome {
    Found(String),
    StructuredEmpty,
    NoStructuredEvents,
}

/// 读取会话日志最近一条有效输出：
/// - `is_terminal = true`（已终结会话）按 `(path, mtime, len)` 有界缓存（含 `None` 负缓存）；
/// - `is_terminal = false`（运行中会话）跳过缓存直接逆向扫描尾部块。
pub(super) fn latest_output_from_session_log_for_status(
    log_path: &str,
    is_terminal: bool,
) -> Option<String> {
    if log_path.trim().is_empty() {
        return None;
    }
    let path = Path::new(log_path);
    if !is_terminal {
        return scan_latest_output(path);
    }
    let Ok(meta) = fs::metadata(path) else {
        return None;
    };
    let (modified, len) = (meta.modified().ok(), meta.len());
    if let Ok(guard) = terminal_cache().lock() {
        if let Some(cached) = guard.get(path, modified, len) {
            return cached;
        }
    }
    let output = scan_latest_output(path);
    if let Ok(mut guard) = terminal_cache().lock() {
        guard.insert(path.to_path_buf(), modified, len, output.clone());
    }
    output
}

fn scan_latest_output(path: &Path) -> Option<String> {
    let outcome = if is_gzip_log_path(path) {
        scan_gzip_latest_output(path, inspect_structured_line).map(
            |(output, saw_structured)| match (output, saw_structured) {
                (Some(text), _) => ReverseScanOutcome::Found(text),
                (None, true) => ReverseScanOutcome::StructuredEmpty,
                (None, false) => ReverseScanOutcome::NoStructuredEvents,
            },
        )
    } else {
        reverse_scan_structured_log(path)
    };
    match outcome {
        Ok(ReverseScanOutcome::Found(output)) => Some(output),
        Ok(ReverseScanOutcome::StructuredEmpty) | Err(_) => None,
        Ok(ReverseScanOutcome::NoStructuredEvents) => {
            let snapshot =
                read_terminal_snapshot_compat(path, TIMELINE_LOG_SNAPSHOT_MAX_BYTES).ok()?;
            latest_output_from_text(
                &strip_terminal_control_sequences(&snapshot).replace('\r', "\n"),
            )
        }
    }
}

fn ensure_line_within_limit(len: usize) -> io::Result<()> {
    if len > MAX_LINE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "session log line exceeds read limit",
        ));
    }
    Ok(())
}

fn reverse_scan_structured_log(path: &Path) -> io::Result<ReverseScanOutcome> {
    let mut file = File::open(path)?;
    #[cfg(test)]
    record_log_read(1, 0);

    let file_len = file.metadata()?.len();
    if file_len == 0 {
        return Ok(ReverseScanOutcome::NoStructuredEvents);
    }

    let (mut end, mut chunk_size) = (file_len, TAIL_CHUNK_START_BYTES);
    let mut carry_chunks: Vec<Vec<u8>> = Vec::new();
    let (mut carry_len, mut saw_structured) = (0usize, false);

    while end > 0 {
        let read_size = chunk_size.min(end);
        let start = end - read_size;
        file.seek(SeekFrom::Start(start))?;
        let mut buf = vec![0u8; read_size as usize];
        file.read_exact(&mut buf)?;
        #[cfg(test)]
        record_log_read(0, read_size);

        let mut slice_end = buf.len();
        while let Some(nl_idx) = buf[..slice_end].iter().rposition(|&b| b == b'\n') {
            ensure_line_within_limit(carry_len + (slice_end - nl_idx - 1))?;
            let line = take_line_with_carry(
                &buf[nl_idx + 1..slice_end],
                &mut carry_chunks,
                &mut carry_len,
            );
            if let Some(output) = inspect_structured_line(&line, &mut saw_structured) {
                return Ok(ReverseScanOutcome::Found(output));
            }
            slice_end = nl_idx;
        }
        ensure_line_within_limit(carry_len + slice_end)?;
        if start == 0 {
            let line = take_line_with_carry(&buf[..slice_end], &mut carry_chunks, &mut carry_len);
            if let Some(output) = inspect_structured_line(&line, &mut saw_structured) {
                return Ok(ReverseScanOutcome::Found(output));
            }
            break;
        }
        carry_len += slice_end;
        buf.truncate(slice_end);
        carry_chunks.push(buf);
        end = start;
        chunk_size = chunk_size.saturating_mul(2).min(TAIL_CHUNK_MAX_BYTES);
    }

    if saw_structured {
        Ok(ReverseScanOutcome::StructuredEmpty)
    } else {
        Ok(ReverseScanOutcome::NoStructuredEvents)
    }
}

fn take_line_with_carry<'a>(
    head: &'a [u8],
    carry_chunks: &mut Vec<Vec<u8>>,
    carry_len: &mut usize,
) -> Cow<'a, [u8]> {
    let total_carry = std::mem::take(carry_len);
    if carry_chunks.is_empty() {
        return Cow::Borrowed(head);
    }
    let mut joined = Vec::with_capacity(head.len() + total_carry);
    joined.extend_from_slice(head);
    for piece in carry_chunks.drain(..).rev() {
        joined.extend_from_slice(&piece);
    }
    Cow::Owned(joined)
}

fn inspect_structured_line(line: &[u8], saw_structured: &mut bool) -> Option<String> {
    let trimmed = std::str::from_utf8(line).ok()?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let events = structured_events_from_log_line(trimmed)?;
    *saw_structured = true;
    events.iter().rev().find_map(|event| match event {
        AgentStreamEvent::Timeline { item, .. } => latest_output_from_timeline_item(item),
        _ => None,
    })
}
