//! 增量时间轴 `seek(cursor)` 热路径读取、有界单行解析与前缀状态预筛。

use std::fs;
use std::io::{self, BufRead};
use std::path::Path;

#[path = "timeline_incremental_cache.rs"]
mod cache;

use super::super::service::agent_session_start_error;
use super::super::session_log_assistant::assistant_snapshot_meta;
use super::super::session_log_gzip::{
    is_gzip_log_path, open_session_log_reader_range, session_log_logical_len,
};
use super::super::session_log_tail::{
    for_each_session_log_line_in_tool_call_window_until, OPEN_REPLAY_TOOL_CALL_LIMIT,
};
use super::timeline_replay::{hydrate_assistant_snapshots, OpenReplay};
use super::{bytes_contain, structured_events_from_log_line, StructuredTimelineHistory};
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::errors::CommandError;

pub(in crate::features::agent_session) use cache::{
    cursor_needs_full_replace, prepend_missing_roster, record_full_or_window_state, StateDelta,
    TimelineState,
};
use cache::{evict_cached_state, file_identity, lookup_cached_state, store_cached_state};
pub(super) use cache::{preflight_cursor, roster_id, CursorPreflight};
#[cfg(test)]
pub(in crate::features::agent_session) use cache::{test_file_identity, StateCache};

/// 归档日志启用尾部开窗的字节阈值（4 MiB）。
pub(super) const ARCHIVE_WINDOW_THRESHOLD_BYTES: u64 = 4 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;
const SUBAGENT_ROSTER_MARK: &[u8] = b"\"type\":\"subagent_roster\"";
const PERMISSION_MARK: &[u8] = b"\"permission_";
const EFFORT_CHANGED_MARKER: &[u8] = b"\"effort_changed\"";
const MODEL_CHANGED_MARKER: &[u8] = b"\"model_changed\"";

#[cfg(test)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct IncrementalReadStats {
    pub(crate) prefix_bytes_read: u64,
    pub(crate) tail_bytes_read: u64,
}
#[cfg(test)]
thread_local! {
    static LAST_STATS: std::cell::Cell<IncrementalReadStats> =
        const { std::cell::Cell::new(IncrementalReadStats { prefix_bytes_read: 0, tail_bytes_read: 0 }) };
}
#[cfg(test)]
pub(crate) fn take_last_incremental_read_stats() -> IncrementalReadStats {
    LAST_STATS.with(std::cell::Cell::take)
}
fn record_read_stats(prefix_bytes_read: u64, tail_bytes_read: u64) {
    #[cfg(test)]
    LAST_STATS.with(|c| {
        c.set(IncrementalReadStats {
            prefix_bytes_read,
            tail_bytes_read,
        })
    });
    #[cfg(not(test))]
    let _ = (prefix_bytes_read, tail_bytes_read);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::features::agent_session) struct BoundedLineRead {
    pub(in crate::features::agent_session) bytes_read: u64,
    pub(in crate::features::agent_session) overflowed: bool,
}

/// Discard bytes through the next `\n` (or EOF) without buffering the line.
pub(in crate::features::agent_session) fn discard_line_until_newline(
    reader: &mut impl BufRead,
) -> io::Result<u64> {
    let mut skipped = 0u64;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(skipped);
        }
        if let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let consume = pos + 1;
            reader.consume(consume);
            return Ok(skipped + consume as u64);
        }
        let len = buf.len();
        reader.consume(len);
        skipped += len as u64;
    }
}

/// Read one line into `out`, capping buffered content at `max_bytes` (excluding line ending).
/// Oversized lines discard their remainder through `\n` (or EOF) and set `overflowed = true`.
pub(in crate::features::agent_session) fn read_bounded_line(
    reader: &mut impl BufRead,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<BoundedLineRead> {
    out.clear();
    let mut bytes_read = 0u64;
    let mut pending_cr = false;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(BoundedLineRead {
                bytes_read,
                overflowed: false,
            });
        }
        let (chunk, found_nl) = match buf.iter().position(|b| *b == b'\n') {
            Some(pos) => (&buf[..pos + 1], true),
            None => (buf, false),
        };
        let chunk_len = chunk.len();
        let mut payload = if found_nl {
            &chunk[..chunk_len - 1]
        } else {
            chunk
        };
        let had_pending_cr = pending_cr;
        let next_pending_cr = if !found_nl && payload.ends_with(b"\r") {
            payload = &payload[..payload.len() - 1];
            true
        } else {
            false
        };
        let flush_cr = usize::from(had_pending_cr && !(found_nl && payload.is_empty()));
        let trimmed_len = if found_nl {
            payload
                .strip_suffix(b"\r")
                .map_or(payload.len(), |s| s.len())
        } else {
            payload.len()
        };
        if out
            .len()
            .saturating_add(flush_cr)
            .saturating_add(trimmed_len)
            > max_bytes
        {
            reader.consume(chunk_len);
            bytes_read += chunk_len as u64;
            if !found_nl {
                bytes_read += discard_line_until_newline(reader)?;
            }
            out.clear();
            return Ok(BoundedLineRead {
                bytes_read,
                overflowed: true,
            });
        }
        if flush_cr == 1 {
            out.push(b'\r');
        }
        out.extend_from_slice(&payload[..trimmed_len]);
        pending_cr = next_pending_cr;
        reader.consume(chunk_len);
        bytes_read += chunk_len as u64;
        if found_nl {
            return Ok(BoundedLineRead {
                bytes_read,
                overflowed: false,
            });
        }
    }
}

pub(super) fn read_structured_timeline_since_cursor(
    path: &Path,
    cursor: u64,
) -> Result<Option<StructuredTimelineHistory>, CommandError> {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            evict_cached_state(path);
            record_read_stats(0, 0);
            return Ok(Some(StructuredTimelineHistory::default()));
        }
        Err(e) => return Err(agent_session_start_error(e)),
    };
    let is_gz = is_gzip_log_path(path);
    let file_len = if is_gz {
        session_log_logical_len(path).map_err(agent_session_start_error)?
    } else {
        meta.len()
    };
    let id = file_identity(&meta);
    let cached = if is_gz {
        None
    } else {
        lookup_cached_state(path, id, file_len)
    };
    if cursor == file_len {
        if let Some(entry) = cached.as_ref().filter(|e| e.scanned_offset == file_len) {
            record_read_stats(0, 0);
            return Ok(Some(build_history(
                StructuredTimelineHistory::default(),
                entry.state.clone(),
            )));
        }
    }
    let delta_min = cached.as_ref().map_or(0, |e| e.scanned_offset);
    let mut replay = OpenReplay::new_incremental(delta_min);
    let (mut prefix_bytes, mut tail_bytes) = (0u64, 0u64);
    let read_start = if cursor == file_len {
        file_len
    } else {
        let (start, overflowed) =
            read_tail_from_cursor(path, cursor, file_len, &mut replay, &mut tail_bytes)
                .map_err(agent_session_start_error)?;
        if overflowed {
            replay = OpenReplay::new_incremental(delta_min);
            for_each_session_log_line_in_tool_call_window_until(
                path,
                OPEN_REPLAY_TOOL_CALL_LIMIT,
                Some(file_len),
                |offset, line| {
                    tail_bytes += line.len() as u64 + 1;
                    replay.apply_line(offset, line)
                },
            )
            .map_err(agent_session_start_error)?
        } else {
            start
        }
    };
    let (mut state, scan_from, known) = match cached {
        Some(e) => (e.state, e.scanned_offset, true),
        None => (TimelineState::default(), 0, replay.saw_structured_line),
    };
    if scan_from < read_start {
        let (delta, bytes) = scan_prefix_state_range(path, scan_from, read_start, known)
            .map_err(agent_session_start_error)?;
        prefix_bytes = bytes;
        delta.apply_into(&mut state);
    }
    replay.delta.apply_into(&mut state);
    record_read_stats(prefix_bytes, tail_bytes);
    if !state.saw_structured_line {
        return Ok(None);
    }
    if !replay.history.items.is_empty() {
        hydrate_assistant_snapshots(path, &mut replay.history.items)
            .map_err(agent_session_start_error)?;
    }
    if !is_gz {
        store_cached_state(path, id, file_len, state.clone());
    }
    Ok(Some(build_history(replay.history, state)))
}

fn read_tail_from_cursor(
    path: &Path,
    cursor: u64,
    file_len: u64,
    replay: &mut OpenReplay,
    tail_bytes: &mut u64,
) -> io::Result<(u64, bool)> {
    let mut reader =
        open_session_log_reader_range(path, cursor, Some(file_len.saturating_sub(cursor)))?;
    let skipped = discard_line_until_newline(&mut reader)?;
    *tail_bytes += skipped;
    let (after_cursor, mut offset) = (cursor + skipped, cursor + skipped);
    let mut line = Vec::new();
    loop {
        let read = read_bounded_line(&mut reader, &mut line, MAX_LINE_BYTES)?;
        if read.bytes_read == 0 {
            return Ok((after_cursor, false));
        }
        *tail_bytes += read.bytes_read;
        if read.overflowed {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "session log line exceeds read limit",
            ));
        }
        if !line.is_empty() {
            replay.apply_line(offset, &line)?;
            if replay.main_tool_call_count() > OPEN_REPLAY_TOOL_CALL_LIMIT {
                return Ok((after_cursor, true));
            }
        }
        offset += read.bytes_read;
    }
}

pub(in crate::features::agent_session) fn scan_prefix_state_range(
    path: &Path,
    start: u64,
    end: u64,
    known_structured: bool,
) -> io::Result<(StateDelta, u64)> {
    let mut delta = StateDelta::default();
    delta.saw_structured_line = known_structured;
    let limit = end.saturating_sub(start);
    if limit == 0 {
        return Ok((delta, 0));
    }
    let mut reader = open_session_log_reader_range(path, start, Some(limit))?;
    let (mut line, mut bytes) = (Vec::new(), 0u64);
    loop {
        let read = read_bounded_line(&mut reader, &mut line, MAX_LINE_BYTES)?;
        if read.bytes_read == 0 {
            return Ok((delta, bytes));
        }
        bytes += read.bytes_read;
        if read.overflowed || line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let hit = bytes_contain(&line, SUBAGENT_ROSTER_MARK)
            || bytes_contain(&line, PERMISSION_MARK)
            || bytes_contain(&line, EFFORT_CHANGED_MARKER)
            || bytes_contain(&line, MODEL_CHANGED_MARKER);
        if !hit {
            delta.saw_structured_line |= !delta.saw_structured_line && line_is_structured(&line);
            continue;
        }
        let Some(events) = std::str::from_utf8(&line)
            .ok()
            .and_then(|s| structured_events_from_log_line(s.trim()))
        else {
            continue;
        };
        delta.saw_structured_line = true;
        for ev in events {
            match ev {
                AgentStreamEvent::Timeline { item, .. } => delta.record_roster(item),
                AgentStreamEvent::PermissionRequested { request } => {
                    delta.record_permission_requested(request)
                }
                AgentStreamEvent::PermissionResolved { request_id, .. } => {
                    delta.record_permission_resolved(request_id)
                }
                AgentStreamEvent::EffortChanged { effort } => delta.record_effort(effort),
                AgentStreamEvent::ModelChanged { model_id } => delta.record_model(model_id),
                _ => {}
            }
        }
    }
}

fn line_is_structured(line: &[u8]) -> bool {
    assistant_snapshot_meta(line).is_some()
        || std::str::from_utf8(line)
            .ok()
            .and_then(|s| structured_events_from_log_line(s.trim()))
            .is_some()
}

fn build_history(mut h: StructuredTimelineHistory, s: TimelineState) -> StructuredTimelineHistory {
    (h.effort, h.model, h.pending_permissions) = (s.effort, s.model, s.pending_permissions);
    prepend_missing_roster(&mut h.items, s.latest_roster);
    h
}
