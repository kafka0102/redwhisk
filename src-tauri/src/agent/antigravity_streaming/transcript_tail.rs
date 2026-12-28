//! Bounded reverse-expanding tail reader shared by Antigravity transcript consumers.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub(crate) const TRANSCRIPT_TAIL_READ_BYTES: u64 = 64 * 1024;
pub(crate) const TRANSCRIPT_TAIL_READ_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Read the last non-empty transcript line using the default `64 KiB` -> `8 MiB` cap.
pub(crate) fn read_tail_text(path: &Path) -> Option<(String, u64)> {
    read_tail_text_bounded(
        path,
        TRANSCRIPT_TAIL_READ_BYTES,
        TRANSCRIPT_TAIL_READ_MAX_BYTES,
    )
}

/// Reuse one file handle and expand backward from `initial_bytes` up to `max_bytes`.
pub(crate) fn read_tail_text_bounded(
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
    let text = read_tail_text_from_reader(&mut file, file_len, initial_bytes, max_bytes)?;
    Some((text, file_len))
}

fn read_tail_text_from_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    initial_bytes: u64,
    max_bytes: u64,
) -> Option<String> {
    let mut window = initial_bytes.max(1).min(max_bytes);
    loop {
        let start = file_len.saturating_sub(window);
        let read_len = usize::try_from(file_len.saturating_sub(start)).ok()?;
        reader.seek(SeekFrom::Start(start)).ok()?;
        let mut buf = vec![0u8; read_len];
        reader.read_exact(&mut buf).ok()?;
        // Strip trailing ASCII whitespace/newlines first so a >64 KiB single line ending in `\n` is not cut empty.
        let trimmed_end = buf
            .iter()
            .rposition(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            .map_or(0, |idx| idx + 1);
        if trimmed_end > 0 {
            let trimmed = &buf[..trimmed_end];
            if let Some(newline_pos) = trimmed.iter().rposition(|&byte| byte == b'\n') {
                return std::str::from_utf8(&trimmed[newline_pos + 1..])
                    .ok()
                    .map(str::to_string);
            }
            if start == 0 {
                return std::str::from_utf8(trimmed).ok().map(str::to_string);
            }
        }
        if start == 0 || window >= max_bytes {
            return None;
        }
        window = window.saturating_mul(2).min(max_bytes);
    }
}

/// Read up to `max_lines` non-empty trailing transcript lines using the default `64 KiB` -> `8 MiB` cap.
pub(crate) fn read_tail_lines(path: &Path, max_lines: usize) -> Option<Vec<String>> {
    read_tail_lines_bounded(
        path,
        max_lines,
        TRANSCRIPT_TAIL_READ_BYTES,
        TRANSCRIPT_TAIL_READ_MAX_BYTES,
    )
}

/// Reuse one file handle and expand backward from `initial_bytes` up to `max_bytes`
/// to collect up to `max_lines` complete non-empty lines (oldest to newest).
pub(crate) fn read_tail_lines_bounded(
    path: &Path,
    max_lines: usize,
    initial_bytes: u64,
    max_bytes: u64,
) -> Option<Vec<String>> {
    if max_lines == 0 {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len == 0 {
        return None;
    }
    read_tail_lines_from_reader(&mut file, file_len, max_lines, initial_bytes, max_bytes)
}

fn build_tail_windows(initial_bytes: u64, max_bytes: u64) -> Vec<u64> {
    let mut windows = Vec::new();
    let mut window = initial_bytes.max(1).min(max_bytes);
    loop {
        windows.push(window);
        if window >= max_bytes {
            break;
        }
        window = window.saturating_mul(2).min(max_bytes);
    }
    windows
}

fn read_tail_lines_from_reader<R: Read + Seek>(
    reader: &mut R,
    file_len: u64,
    max_lines: usize,
    initial_bytes: u64,
    max_bytes: u64,
) -> Option<Vec<String>> {
    let windows = build_tail_windows(initial_bytes, max_bytes);
    let last_idx = windows.len().saturating_sub(1);
    for (idx, &window) in windows.iter().enumerate() {
        let start = file_len.saturating_sub(window);
        let read_len = usize::try_from(file_len.saturating_sub(start)).ok()?;
        reader.seek(SeekFrom::Start(start)).ok()?;
        let mut buf = vec![0u8; read_len];
        reader.read_exact(&mut buf).ok()?;
        // Strip trailing ASCII whitespace/newlines first so a >64 KiB single line ending in `\n` is not cut empty.
        let trimmed_end = buf
            .iter()
            .rposition(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            .map_or(0, |i| i + 1);
        if trimmed_end > 0 {
            let trimmed = &buf[..trimmed_end];
            let last_nl = trimmed.iter().rposition(|&byte| byte == b'\n');
            if last_nl.is_some() || start == 0 {
                let last_slice = last_nl.map_or(trimmed, |pos| &trimmed[pos + 1..]);
                let last_str = std::str::from_utf8(last_slice).ok()?;
                let mut lines_rev = vec![last_str.to_string()];
                let mut cursor = last_nl;
                let mut hit_window_boundary = false;
                while lines_rev.len() < max_lines {
                    let Some(end) = cursor else {
                        break;
                    };
                    let Some(prefix) = trimmed.get(..end) else {
                        break;
                    };
                    let seg_end = prefix
                        .iter()
                        .rposition(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
                        .map_or(0, |i| i + 1);
                    if seg_end == 0 {
                        break;
                    }
                    let Some(seg) = prefix.get(..seg_end) else {
                        break;
                    };
                    let prev_nl = seg.iter().rposition(|&byte| byte == b'\n');
                    if prev_nl.is_none() && start > 0 {
                        hit_window_boundary = true;
                        break;
                    }
                    let slice = prev_nl.map_or(seg, |pos| &seg[pos + 1..]);
                    match std::str::from_utf8(slice) {
                        Ok(text) => {
                            lines_rev.push(text.to_string());
                            cursor = prev_nl;
                        }
                        Err(_) => break,
                    }
                }
                if hit_window_boundary && idx < last_idx {
                    continue;
                }
                lines_rev.reverse();
                return Some(lines_rev);
            }
        }
        if start == 0 {
            return None;
        }
    }
    None
}

#[cfg(test)]
#[path = "transcript_tail_tests.rs"]
mod tests;
