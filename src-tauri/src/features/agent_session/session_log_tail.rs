//! 从 session log 末尾开窗。
//!
//! Grok 会把同一条正文的完整快照逐帧追加，整文件可达几十 GB。
//! 打开回放和交付评论都不能把整份日志读进内存。
//! 打开回放按工具调用次数开窗；交付评论仍按 Turn 开窗。

#[cfg(test)]
use std::cell::Cell;
use std::collections::HashSet;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use super::session_log_gzip::{
    for_each_gzip_tool_call_window_until, for_each_gzip_turn_window, has_matching_gzip_line_before,
    is_gzip_log_path, open_session_log_reader,
};

#[cfg(test)]
thread_local! {
    static TAIL_PEAK: Cell<usize> = const { Cell::new(0) };
}

fn note_tail_peak(len: usize) {
    #[cfg(test)]
    TAIL_PEAK.with(|peak| {
        if len > peak.get() {
            peak.set(len);
        }
    });
    #[cfg(not(test))]
    let _ = len;
}

#[cfg(test)]
pub(super) fn reset_tail_peak() {
    TAIL_PEAK.with(|peak| peak.set(0));
}

#[cfg(test)]
pub(super) fn tail_peak_bytes() -> usize {
    TAIL_PEAK.with(|peak| peak.get())
}

/// 交付评论保留的 Turn 数（以 `turn_started` 计，含未结束的当前 Turn）。
pub(super) const OPEN_REPLAY_TURN_LIMIT: usize = 50;

/// 打开回放保留的工具调用次数。
///
/// 一次命令行、搜索或其它工具调用算一次。同一次调用的多帧快照只算一次。
/// 这不是 session Turn：一个 Turn 里可以有远超 50 次工具调用。
pub(super) const OPEN_REPLAY_TOOL_CALL_LIMIT: usize = 50;

const TAIL_CHUNK_START: u64 = 64 * 1024;
const TAIL_CHUNK_MAX: u64 = 1024 * 1024;

/// 会话日志一行，以及它在文件中的起始字节。
#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SessionLogLine {
    pub offset: u64,
    pub text: String,
}

/// 从文件末尾倒序凑满 `turn_limit` 个 `turn_started`，返回该起点到文件末尾的行。
/// 不足则返回全部可读行。起点落在一行中间时从下一行开始。
#[cfg(test)]
pub(super) fn read_session_log_turn_window(
    path: &Path,
    turn_limit: usize,
) -> io::Result<Vec<String>> {
    Ok(read_session_log_turn_window_located(path, turn_limit)?
        .into_iter()
        .map(|line| line.text)
        .collect())
}

#[cfg(test)]
pub(super) fn read_session_log_turn_window_located(
    path: &Path,
    turn_limit: usize,
) -> io::Result<Vec<SessionLogLine>> {
    read_session_log_turn_window_chunked(path, turn_limit, TAIL_CHUNK_START)
}

const SESSION_LOG_LINE_MAX_BYTES: usize = 32 * 1024 * 1024;

/// 逐行访问交付评论用的 Turn 窗口。回调里的行字节只在本次调用期间有效。
/// 倒序定位 Turn 时只保留当前块和跨块的半行，不会把整份日志留在内存里。
pub(super) fn for_each_session_log_line_in_turn_window(
    path: &Path,
    turn_limit: usize,
    visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    for_each_session_log_line_in_turn_window_chunked(path, turn_limit, TAIL_CHUNK_START, visit)
}

/// 逐行访问整份会话日志（从字节 0 到 EOF，保留单行 32 MiB 上限防爆）。用于只读归档全量回放。
pub(super) fn for_each_session_log_line_full(
    path: &Path,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let mut reader = open_session_log_reader(path)?;
    let mut line = Vec::new();
    let mut offset = 0u64;
    read_lines_from_buf_reader(&mut reader, &mut line, &mut offset, &mut visit)
}

/// 逐行访问打开回放窗口：从文件末尾凑满 `tool_call_limit` 次主智能体的独立工具调用。
/// 子智能体的工具调用不计入配额。窗口起点是这第 N 次调用的最新一帧；更早的快照帧不会被读入。
#[cfg(test)]
pub(super) fn for_each_session_log_line_in_tool_call_window(
    path: &Path,
    tool_call_limit: usize,
    visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let _ =
        for_each_session_log_line_in_tool_call_window_until(path, tool_call_limit, None, visit)?;
    Ok(())
}

/// 逐行访问 `[window_start, end_offset)` 区间内的打开回放窗口，返回实际 `window_start` 偏移。
/// `end_offset` 为独占上界（`None` 表示文件末尾），绝不越界读取 `>= end_offset` 的字节。
pub(super) fn for_each_session_log_line_in_tool_call_window_until(
    path: &Path,
    tool_call_limit: usize,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<u64> {
    if tool_call_limit == 0 {
        return Ok(0);
    }
    if is_gzip_log_path(path) {
        return for_each_gzip_tool_call_window_until(
            path,
            tool_call_limit,
            end_offset,
            main_tool_call_id,
            &mut visit,
        );
    }
    let mut seen = HashSet::<Vec<u8>>::new();
    for_each_from_rewind_until(path, end_offset, TAIL_CHUNK_START, &mut visit, |line| {
        let Some(call_id) = main_tool_call_id(line) else {
            return false;
        };
        if !seen.insert(call_id.to_vec()) {
            return false;
        }
        seen.len() == tool_call_limit
    })
}

/// 从 `end_offset`（独占）倒序扫描，是否存在至少一条满足 `predicate` 的非空行。
pub(super) fn has_matching_line_before(
    path: &Path,
    end_offset: u64,
    mut predicate: impl FnMut(&[u8]) -> bool,
) -> io::Result<bool> {
    if end_offset == 0 {
        return Ok(false);
    }
    if is_gzip_log_path(path) {
        return has_matching_gzip_line_before(path, end_offset, predicate);
    }
    let mut file = File::open(path)?;
    let len = file.metadata()?.len().min(end_offset);
    if len == 0 {
        return Ok(false);
    }
    let mut matched = false;
    let _ = find_rewind_start(&mut file, len, TAIL_CHUNK_START, &mut |line| {
        if !line.iter().all(u8::is_ascii_whitespace) && predicate(line) {
            matched = true;
            return true;
        }
        false
    })?;
    Ok(matched)
}

#[cfg(test)]
fn read_session_log_turn_window_chunked(
    path: &Path,
    turn_limit: usize,
    chunk_start: u64,
) -> io::Result<Vec<SessionLogLine>> {
    let mut lines = Vec::new();
    let mut retained = 0usize;
    for_each_session_log_line_in_turn_window_chunked(
        path,
        turn_limit,
        chunk_start,
        |offset, line| {
            let text = std::str::from_utf8(line)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
            retained = retained.saturating_add(text.len());
            note_tail_peak(retained);
            lines.push(SessionLogLine {
                offset,
                text: text.to_owned(),
            });
            Ok(())
        },
    )?;
    Ok(lines)
}

fn for_each_session_log_line_in_turn_window_chunked(
    path: &Path,
    turn_limit: usize,
    chunk_start: u64,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    if turn_limit == 0 {
        return Ok(());
    }
    if is_gzip_log_path(path) {
        let _ = for_each_gzip_turn_window(path, turn_limit, line_is_turn_started, &mut visit)?;
        return Ok(());
    }
    let mut seen = 0usize;
    let _ = for_each_from_rewind_until(path, None, chunk_start, &mut visit, |line| {
        if !line_is_turn_started(line) {
            return false;
        }
        seen += 1;
        seen == turn_limit
    })?;
    Ok(())
}

/// 从 `end_offset`（独占，`None` 表示 EOF）按块倒序找窗口起点。`is_window_start` 为真的那一行就是起点；
/// 一路到文件头都没有，则从 0 开始。返回实际 `window_start` 起始字节偏移。
fn for_each_from_rewind_until(
    path: &Path,
    end_offset: Option<u64>,
    chunk_start: u64,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
    mut is_window_start: impl FnMut(&[u8]) -> bool,
) -> io::Result<u64> {
    let mut file = File::open(path)?;
    let file_len = file.metadata()?.len();
    let end = end_offset.map_or(file_len, |limit| limit.min(file_len));
    if end == 0 {
        return Ok(0);
    }
    let start = find_rewind_start(&mut file, end, chunk_start.max(1), &mut is_window_start)?;
    read_lines_forward_until(&mut file, start, Some(end), visit)?;
    Ok(start)
}

fn find_rewind_start(
    file: &mut File,
    len: u64,
    mut chunk_size: u64,
    is_window_start: &mut impl FnMut(&[u8]) -> bool,
) -> io::Result<u64> {
    let mut end = len;
    let mut carry: Vec<u8> = Vec::new();
    while end > 0 {
        let read_size = chunk_size.min(end);
        let start = end - read_size;
        file.seek(SeekFrom::Start(start))?;
        let mut buf = vec![0u8; read_size as usize];
        file.read_exact(&mut buf)?;
        buf.append(&mut carry);
        note_tail_peak(buf.len());
        if let Some(offset) = take_window_start(&buf, start, start == 0, is_window_start) {
            return Ok(offset);
        }
        if start == 0 {
            return Ok(0);
        }
        let prefix_len = buf
            .iter()
            .position(|byte| *byte == b'\n')
            .unwrap_or(buf.len());
        if prefix_len > SESSION_LOG_LINE_MAX_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "session log line exceeds read limit",
            ));
        }
        carry = buf[..prefix_len].to_vec();
        end = start;
        chunk_size = chunk_size.saturating_mul(2).min(TAIL_CHUNK_MAX);
    }
    Ok(0)
}

fn take_window_start(
    data: &[u8],
    data_offset: u64,
    at_file_start: bool,
    is_window_start: &mut impl FnMut(&[u8]) -> bool,
) -> Option<u64> {
    let mut line_start = if at_file_start {
        0
    } else {
        match data.iter().position(|byte| *byte == b'\n') {
            Some(index) => index + 1,
            None => return None,
        }
    };
    let mut ranges = Vec::new();
    for (index, byte) in data.iter().enumerate().skip(line_start) {
        if *byte == b'\n' {
            ranges.push((line_start, index));
            line_start = index + 1;
        }
    }
    if line_start < data.len() {
        ranges.push((line_start, data.len()));
    }
    for (start, end) in ranges.into_iter().rev() {
        if is_window_start(&data[start..end]) {
            return Some(data_offset + start as u64);
        }
    }
    None
}

/// 主智能体工具调用行的 `callId`；带非空 `subagentId` 的子智能体工具调用返回 `None`。
fn main_tool_call_id(line: &[u8]) -> Option<&[u8]> {
    let call_id = tool_call_id(line)?;
    if line_has_subagent_id(line) {
        return None;
    }
    Some(call_id)
}

fn line_has_subagent_id(line: &[u8]) -> bool {
    const KEY: &[u8] = b"\"subagentId\":";
    let mut cursor = 0usize;
    while let Some(rel) = find_slice(&line[cursor..], KEY) {
        let key_start = cursor + rel;
        cursor = key_start + KEY.len();
        if key_start > 0 && line[key_start - 1] == b'\\' {
            continue;
        }
        let rest = trim_ascii_start(&line[cursor..]);
        let Some(after_quote) = rest.strip_prefix(b"\"") else {
            continue;
        };
        let Some(end) = after_quote.iter().position(|byte| *byte == b'"') else {
            continue;
        };
        if after_quote[..end]
            .iter()
            .any(|byte| !byte.is_ascii_whitespace())
        {
            return true;
        }
    }
    false
}

/// 行内是否包含非空结构化工具调用 `callId`。
pub(super) fn has_tool_call_id(line: &[u8]) -> bool {
    tool_call_id(line).is_some()
}

/// 结构化工具调用行的 `callId`。正文里的转义引号不会被当成字段。
fn tool_call_id(line: &[u8]) -> Option<&[u8]> {
    const TYPE_MARK: &[u8] = b"\"type\":\"tool_call\"";
    const ID_MARK: &[u8] = b"\"callId\":\"";
    if find_slice(line, TYPE_MARK).is_none() {
        return None;
    }
    let start = find_slice(line, ID_MARK)?;
    let value = &line[start + ID_MARK.len()..];
    let end = value.iter().position(|byte| *byte == b'"')?;
    if end == 0 {
        return None;
    }
    Some(&value[..end])
}

fn find_slice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn read_lines_forward_until(
    file: &mut File,
    start: u64,
    end_offset: Option<u64>,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    file.seek(SeekFrom::Start(start))?;
    let mut line = Vec::new();
    let mut offset = start;
    if let Some(end) = end_offset {
        let limit = end.saturating_sub(start);
        if limit == 0 {
            return Ok(());
        }
        let mut reader = BufReader::new(file.by_ref().take(limit));
        read_lines_from_buf_reader(&mut reader, &mut line, &mut offset, visit)
    } else {
        let mut reader = BufReader::new(file);
        read_lines_from_buf_reader(&mut reader, &mut line, &mut offset, visit)
    }
}

fn read_lines_from_buf_reader(
    reader: &mut impl BufRead,
    line: &mut Vec<u8>,
    offset: &mut u64,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    loop {
        line.clear();
        let read = reader.read_until(b'\n', line)?;
        if read == 0 {
            break;
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if line.len() > SESSION_LOG_LINE_MAX_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "session log line exceeds read limit",
            ));
        }
        note_tail_peak(line.len());
        if !line.is_empty() {
            visit(*offset, line)?;
        }
        *offset += read as u64;
    }
    Ok(())
}

fn line_is_turn_started(line: &[u8]) -> bool {
    let trimmed = trim_ascii(line);
    if trimmed.is_empty() {
        return false;
    }
    const MARKER: &[u8] = b"\"turn_started\"";
    trimmed.windows(MARKER.len()).any(|window| window == MARKER)
}

fn trim_ascii_start(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    &bytes[start..]
}

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    let end = bytes
        .iter()
        .rposition(|byte| !byte.is_ascii_whitespace())
        .map(|index| index + 1)
        .unwrap_or(start);
    &bytes[start..end]
}

#[cfg(test)]
#[path = "session_log_tail_tests.rs"]
mod tests;
