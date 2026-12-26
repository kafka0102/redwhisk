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

#[cfg(test)]
#[path = "transcript_tail_tests.rs"]
mod tests;
