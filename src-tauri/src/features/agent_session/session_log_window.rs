//! Bidirectional session log line scanning and capped prefix state recovery.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::ops::ControlFlow;
use std::path::Path;

use crate::types::agent_session_stream::AgentStreamEvent;

use super::session_log_chunked_gzip::{
    for_each_chunked_gzip_line_range, for_each_chunked_gzip_line_reverse, read_chunk_index,
};
use super::session_log_gzip::{is_gzip_log_path, open_session_log_reader_range};
use super::session_log_line::SESSION_LOG_LINE_MAX_BYTES;
use super::timeline::{
    bytes_contain, discard_line_until_newline, read_bounded_line, scan_prefix_state_range,
    structured_events_from_log_line, TimelineState, EFFORT_CHANGED_MARKER, MODEL_CHANGED_MARKER,
};
use super::timeline_filter::{PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES, PREFIX_HEADER_PROBE_BYTES};

const REVERSE_CHUNK_START: u64 = 64 * 1024;
const REVERSE_CHUNK_MAX: u64 = 1024 * 1024;

#[cfg(test)]
thread_local! {
    static LAST_PREFIX_PROBE_BYTES: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(crate) fn take_last_prefix_probe_bytes() -> u64 {
    LAST_PREFIX_PROBE_BYTES.with(std::cell::Cell::take)
}

fn record_prefix_probe_bytes(bytes: u64) {
    #[cfg(test)]
    LAST_PREFIX_PROBE_BYTES.with(|cell| cell.set(bytes));
    #[cfg(not(test))]
    let _ = bytes;
}

/// Returns `(logical_size_bytes, is_legacy_single_stream_gzip)`.
pub(crate) fn log_logical_size(path: &Path) -> io::Result<(u64, bool)> {
    let meta = fs::metadata(path)?;
    if !is_gzip_log_path(path) {
        return Ok((meta.len(), false));
    }
    let mut file = File::open(path)?;
    if let Some(index) = read_chunk_index(&mut file)? {
        return Ok((index.total_uncompressed_bytes, false));
    }
    Ok((meta.len(), true))
}

/// Iterates non-empty lines strictly below `end_offset` in descending start-offset order.
/// Returns `Ok(Some(logical_size))` for plain and chunked gzip logs, or `Ok(None)` for legacy gzip.
pub(crate) fn for_each_log_line_reverse(
    path: &Path,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<Option<u64>> {
    if is_gzip_log_path(path) {
        let mut file = File::open(path)?;
        let Some(index) = read_chunk_index(&mut file)? else {
            return Ok(None);
        };
        let total = index.total_uncompressed_bytes;
        drop(file);
        let Some(()) = for_each_chunked_gzip_line_reverse(path, end_offset, |off, line| {
            let trimmed = line.strip_suffix(b"\r").unwrap_or(line);
            if trimmed.is_empty() {
                return Ok(ControlFlow::Continue(()));
            }
            visit(off, trimmed)
        })?
        else {
            return Ok(None);
        };
        return Ok(Some(total));
    }
    let mut file = File::open(path)?;
    let file_len = file.metadata()?.len();
    let end = end_offset.map_or(file_len, |limit| limit.min(file_len));
    if end > 0 {
        scan_plain_reverse(&mut file, end, &mut visit)?;
    }
    Ok(Some(file_len))
}

fn scan_plain_reverse(
    file: &mut File,
    end_offset: u64,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<()> {
    let (mut cursor, mut chunk_size) = (end_offset, REVERSE_CHUNK_START);
    let (mut carry, mut dropping_oversized) = (Vec::<u8>::new(), false);
    while cursor > 0 {
        let read_size = chunk_size.min(cursor);
        let start = cursor - read_size;
        file.seek(SeekFrom::Start(start))?;
        let mut buf = vec![0u8; read_size as usize];
        file.read_exact(&mut buf)?;
        let mut scan_end = buf.len();
        if dropping_oversized {
            match buf.iter().rposition(|b| *b == b'\n') {
                Some(nl) => (dropping_oversized, scan_end) = (false, nl),
                None => {
                    cursor = start;
                    chunk_size = chunk_size.saturating_mul(2).min(REVERSE_CHUNK_MAX);
                    continue;
                }
            }
        } else if !carry.is_empty() {
            if let Some(nl) = buf[..scan_end].iter().rposition(|b| *b == b'\n') {
                let head = &buf[nl + 1..scan_end];
                if head.len().saturating_add(carry.len()) <= SESSION_LOG_LINE_MAX_BYTES {
                    let merged = [head, carry.as_slice()].concat();
                    carry.clear();
                    if emit_rev_line(start + nl as u64 + 1, &merged, visit)? {
                        return Ok(());
                    }
                } else {
                    carry.clear();
                }
                scan_end = nl;
            } else if scan_end.saturating_add(carry.len()) > SESSION_LOG_LINE_MAX_BYTES {
                (dropping_oversized, carry) = (true, Vec::new());
                cursor = start;
                chunk_size = chunk_size.saturating_mul(2).min(REVERSE_CHUNK_MAX);
                continue;
            } else {
                carry = [&buf[..scan_end], carry.as_slice()].concat();
                if start == 0 {
                    let _ = emit_rev_line(0, &carry, visit)?;
                }
                cursor = start;
                chunk_size = chunk_size.saturating_mul(2).min(REVERSE_CHUNK_MAX);
                continue;
            }
        }
        while let Some(nl) = buf[..scan_end].iter().rposition(|b| *b == b'\n') {
            if emit_rev_line(start + nl as u64 + 1, &buf[nl + 1..scan_end], visit)? {
                return Ok(());
            }
            scan_end = nl;
        }
        if start == 0 {
            let _ = emit_rev_line(0, &buf[..scan_end], visit)?;
        } else if scan_end > SESSION_LOG_LINE_MAX_BYTES {
            (dropping_oversized, carry) = (true, Vec::new());
        } else if scan_end > 0 {
            carry.extend_from_slice(&buf[..scan_end]);
        }
        cursor = start;
        chunk_size = chunk_size.saturating_mul(2).min(REVERSE_CHUNK_MAX);
    }
    Ok(())
}

fn emit_rev_line(
    offset: u64,
    raw: &[u8],
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<bool> {
    let line = raw.strip_suffix(b"\r").unwrap_or(raw);
    Ok(!line.is_empty() && matches!(visit(offset, line)?, ControlFlow::Break(())))
}

/// Iterates non-empty lines within `[start_offset, end_offset)` in ascending offset order.
pub(crate) fn for_each_log_line_forward(
    path: &Path,
    start_offset: u64,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<()> {
    if is_gzip_log_path(path) {
        if for_each_chunked_gzip_line_range(path, start_offset, end_offset, |off, line| {
            let trimmed = line.strip_suffix(b"\r").unwrap_or(line);
            if trimmed.is_empty() {
                return Ok(ControlFlow::Continue(()));
            }
            visit(off, trimmed)
        })?
        .is_some()
        {
            return Ok(());
        }
        let limit = end_offset.map(|end| end.saturating_sub(start_offset));
        if limit == Some(0) {
            return Ok(());
        }
        let mut reader = open_session_log_reader_range(path, start_offset, limit)?;
        return read_lines_forward_from_buf(&mut reader, start_offset, &mut visit);
    }
    let mut file = File::open(path)?;
    let file_len = file.metadata()?.len();
    let end = end_offset.map_or(file_len, |limit| limit.min(file_len));
    if start_offset >= end {
        return Ok(());
    }
    file.seek(SeekFrom::Start(start_offset))?;
    let mut reader = BufReader::new(file.take(end - start_offset));
    read_lines_forward_from_buf(&mut reader, start_offset, &mut visit)
}

fn read_lines_forward_from_buf(
    reader: &mut impl BufRead,
    start_offset: u64,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<()> {
    let (mut line, mut offset) = (Vec::new(), start_offset);
    loop {
        let read = read_bounded_line(reader, &mut line, SESSION_LOG_LINE_MAX_BYTES)?;
        if read.bytes_read == 0 {
            break;
        }
        if !read.overflowed
            && !line.is_empty()
            && matches!(visit(offset, &line)?, ControlFlow::Break(()))
        {
            break;
        }
        offset = offset.saturating_add(read.bytes_read);
    }
    Ok(())
}

/// Checks whether at least one line in `[start_offset, end_offset)` matches `predicate`.
pub(crate) fn has_matching_line_in_range(
    path: &Path,
    start_offset: u64,
    end_offset: Option<u64>,
    reverse: bool,
    mut predicate: impl FnMut(&[u8]) -> bool,
) -> io::Result<bool> {
    if end_offset.is_some_and(|end| end <= start_offset) {
        return Ok(false);
    }
    let mut found = false;
    if reverse
        && for_each_log_line_reverse(path, end_offset, |off, line| {
            if off < start_offset {
                return Ok(ControlFlow::Break(()));
            }
            if predicate(line) {
                found = true;
                return Ok(ControlFlow::Break(()));
            }
            Ok(ControlFlow::Continue(()))
        })?
        .is_some()
    {
        return Ok(found);
    }
    for_each_log_line_forward(path, start_offset, end_offset, |_, line| {
        if predicate(line) {
            found = true;
            return Ok(ControlFlow::Break(()));
        }
        Ok(ControlFlow::Continue(()))
    })?;
    Ok(found)
}

/// Bounded prefix state scan (archive/closed never scans `0..window_start`; running caps cold open).
pub(in crate::features::agent_session) fn scan_capped_prefix_state(
    path: &Path,
    window_start: u64,
    is_archive_or_closed: bool,
    need_model_or_effort: bool,
) -> io::Result<TimelineState> {
    if window_start == 0 {
        record_prefix_probe_bytes(0);
        return Ok(TimelineState::default());
    }
    if is_archive_or_closed {
        if !need_model_or_effort {
            record_prefix_probe_bytes(0);
            return Ok(TimelineState::default());
        }
        let header_end = window_start.min(PREFIX_HEADER_PROBE_BYTES);
        let (mut state, mut probed) = scan_model_effort_range(path, 0, header_end, false)?;
        if (state.model.is_none() || state.effort.is_none())
            && window_start > PREFIX_HEADER_PROBE_BYTES
        {
            let tail_start = window_start
                .saturating_sub(PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES)
                .max(PREFIX_HEADER_PROBE_BYTES);
            let skip_partial = tail_start > PREFIX_HEADER_PROBE_BYTES;
            let (tail_state, tail_bytes) =
                scan_model_effort_range(path, tail_start, window_start, skip_partial)?;
            probed = probed.saturating_add(tail_bytes);
            if tail_state.model.is_some() {
                state.model = tail_state.model;
            }
            if tail_state.effort.is_some() {
                state.effort = tail_state.effort;
            }
        }
        record_prefix_probe_bytes(probed);
        return Ok(state);
    }
    if window_start <= PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES {
        let (delta, bytes) = scan_prefix_state_range(path, 0, window_start, true)?;
        let mut state = TimelineState::default();
        delta.apply_into(&mut state);
        record_prefix_probe_bytes(bytes);
        return Ok(state);
    }
    // 跳过中间段时，头部 64 KiB 仅用于兜底恢复 model/effort；
    // 绝不从头部收集 SubagentRoster 或 PermissionRequested，避免其配对的
    // Ended/Resolved 落在被跳过的中间区间，导致历史子智能体永久卡在 running
    // 或已解决审批幽灵复活。
    let (mut state, header_bytes) = if need_model_or_effort {
        scan_model_effort_range(path, 0, PREFIX_HEADER_PROBE_BYTES, false)?
    } else {
        (TimelineState::default(), 0)
    };
    let tail_start = window_start.saturating_sub(PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES);
    let mut reader =
        open_session_log_reader_range(path, tail_start, Some(window_start - tail_start))?;
    let skipped = discard_line_until_newline(&mut reader)?;
    let safe_tail_start = tail_start.saturating_add(skipped);
    let (tail_delta, tail_bytes) = if safe_tail_start < window_start {
        scan_prefix_state_range(path, safe_tail_start, window_start, true)?
    } else {
        Default::default()
    };
    tail_delta.apply_into(&mut state);
    record_prefix_probe_bytes(
        header_bytes
            .saturating_add(skipped)
            .saturating_add(tail_bytes),
    );
    Ok(state)
}

fn scan_model_effort_range(
    path: &Path,
    start: u64,
    end: u64,
    skip_partial_first_line: bool,
) -> io::Result<(TimelineState, u64)> {
    let limit = end.saturating_sub(start);
    if limit == 0 {
        return Ok((TimelineState::default(), 0));
    }
    if is_gzip_log_path(path) {
        let mut state = TimelineState::default();
        let mut bytes_read = 0u64;
        let mut skipped_first = !skip_partial_first_line;
        if for_each_chunked_gzip_line_range(path, start, Some(end), |off, line| {
            bytes_read = bytes_read.saturating_add(line.len() as u64 + 1).min(limit);
            if !skipped_first && off == start {
                skipped_first = true;
                return Ok(ControlFlow::Continue(()));
            }
            apply_model_effort_line(line, &mut state);
            Ok(ControlFlow::Continue(()))
        })?
        .is_some()
        {
            return Ok((state, bytes_read));
        }
    }
    let mut reader = open_session_log_reader_range(path, start, Some(limit))?;
    let mut bytes_read = if skip_partial_first_line {
        discard_line_until_newline(&mut reader)?
    } else {
        0
    };
    let (mut state, mut line) = (TimelineState::default(), Vec::new());
    loop {
        let read = read_bounded_line(&mut reader, &mut line, SESSION_LOG_LINE_MAX_BYTES)?;
        if read.bytes_read == 0 {
            break;
        }
        bytes_read = bytes_read.saturating_add(read.bytes_read);
        if read.overflowed || line.is_empty() {
            continue;
        }
        apply_model_effort_line(&line, &mut state);
    }
    Ok((state, bytes_read))
}

fn apply_model_effort_line(line: &[u8], state: &mut TimelineState) {
    if !(bytes_contain(line, EFFORT_CHANGED_MARKER) || bytes_contain(line, MODEL_CHANGED_MARKER)) {
        return;
    }
    let Some(events) = std::str::from_utf8(line)
        .ok()
        .and_then(|s| structured_events_from_log_line(s.trim()))
    else {
        return;
    };
    state.saw_structured_line = true;
    for ev in events {
        match ev {
            AgentStreamEvent::EffortChanged { effort } => state.effort = effort,
            AgentStreamEvent::ModelChanged { model_id } => state.model = Some(model_id),
            _ => {}
        }
    }
}
