//! 归档日志安全读取：默认全量读取并设置 32 MiB 防 OOM 护栏，超限时按 UTF-8 与换行符整行对齐截尾。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const ARCHIVE_LOG_READ_MAX_BYTES: usize = 32 * 1024 * 1024;

pub fn read_archive_snapshot_with_meta(
    path: &Path,
    max_bytes: usize,
) -> Result<(String, bool), String> {
    if !path.exists() {
        return Ok((String::new(), false));
    }

    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let file_len = file.metadata().map_err(|error| error.to_string())?.len();

    if max_bytes == 0 {
        return Ok((String::new(), file_len > 0));
    }

    if file_len <= max_bytes as u64 {
        let mut buf = Vec::with_capacity(file_len as usize);
        file.read_to_end(&mut buf)
            .map_err(|error| error.to_string())?;
        return Ok((String::from_utf8_lossy(&buf).to_string(), false));
    }

    let seek_offset = file_len - max_bytes as u64;
    file.seek(SeekFrom::Start(seek_offset))
        .map_err(|error| error.to_string())?;
    let mut buf = vec![0u8; max_bytes];
    file.read_exact(&mut buf)
        .map_err(|error| error.to_string())?;

    let mut start = 0usize;
    while start < buf.len() && (buf[start] & 0b1100_0000) == 0b1000_0000 {
        start += 1;
    }

    let utf8_aligned = &buf[start..];
    let aligned = match utf8_aligned.iter().position(|byte| *byte == b'\n') {
        Some(newline_pos) if newline_pos + 1 < utf8_aligned.len() => {
            &utf8_aligned[newline_pos + 1..]
        }
        _ => utf8_aligned,
    };

    Ok((String::from_utf8_lossy(aligned).to_string(), true))
}

#[cfg(test)]
#[path = "archive_log_read_tests.rs"]
mod tests;
