//! 按字节偏移只读会话日志的一行。

use std::fs::File;
use std::io::{self, BufRead, BufReader, Seek, SeekFrom};
use std::path::Path;

use super::session_log_chunked_gzip::read_chunked_gzip_line_at;
use super::session_log_gzip::{is_gzip_log_path, read_gzip_session_log_line_at};

pub(super) const SESSION_LOG_LINE_MAX_BYTES: usize = 32 * 1024 * 1024;
const PLAIN_LINE_READ_BUFFER_BYTES: usize = 16 * 1024;

/// 折叠项回读：`offset` 指向会话日志行的起始字节，只读这一行。
pub(super) fn read_session_log_line_at(path: &Path, offset: u64) -> io::Result<String> {
    if is_gzip_log_path(path) {
        if let Some(line) = read_chunked_gzip_line_at(path, offset, SESSION_LOG_LINE_MAX_BYTES)? {
            return Ok(line);
        }
        return read_gzip_session_log_line_at(path, offset);
    }
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    if offset > len {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session log offset is past end of file",
        ));
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut reader = BufReader::with_capacity(PLAIN_LINE_READ_BUFFER_BYTES, file);
    let mut line = Vec::new();
    let _ = read_bounded_line_raw_with_limit(&mut reader, &mut line, SESSION_LOG_LINE_MAX_BYTES)?;
    if line_starts_mid_record(&line) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "session log offset is not at a line start",
        ));
    }
    String::from_utf8(line).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(super) fn skip_reader_bytes(reader: &mut impl BufRead, count: u64) -> io::Result<u64> {
    let mut remaining = count;
    while remaining > 0 {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            break;
        }
        let step = (buf.len() as u64).min(remaining) as usize;
        reader.consume(step);
        remaining -= step as u64;
    }
    Ok(count - remaining)
}

pub(super) fn read_bounded_line_raw_with_limit(
    reader: &mut impl BufRead,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<usize> {
    out.clear();
    let mut total_read = 0usize;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            break;
        }
        let (chunk, found_nl) = match buf.iter().position(|byte| *byte == b'\n') {
            Some(pos) => (buf.get(..pos + 1).unwrap_or(buf), true),
            None => (buf, false),
        };
        let chunk_len = chunk.len();
        let payload = if found_nl {
            chunk.get(..chunk_len - 1).unwrap_or(&[])
        } else {
            chunk
        };
        if out.len().saturating_add(payload.len()) > max_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "session log line exceeds read limit",
            ));
        }
        out.extend_from_slice(payload);
        reader.consume(chunk_len);
        total_read = total_read.saturating_add(chunk_len);
        if found_nl {
            break;
        }
    }
    Ok(total_read)
}

pub(super) fn line_starts_mid_record(line: &[u8]) -> bool {
    let start = line
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(line.len());
    let trimmed = &line[start..];
    trimmed
        .first()
        .is_some_and(|byte| *byte != b'{' && *byte != b'[')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn line_at_offset_reads_only_that_line() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("session.jsonl");
        let first = r#"{"event":{"type":"turn_started","turnId":"t0"}}"#;
        let target = r#"{"event":{"type":"timeline","item":{"text":"正文-汉"}}}"#;
        let last = r#"{"event":{"type":"turn_started","turnId":"t2"}}"#;
        fs::write(&path, format!("{first}\n{target}\n{last}\n")).expect("write");
        let body = fs::read(&path).expect("read");
        let offset = body
            .windows(target.len())
            .position(|window| window == target.as_bytes())
            .expect("offset") as u64;
        assert_eq!(
            read_session_log_line_at(&path, offset).expect("line"),
            target
        );
        let error = read_session_log_line_at(&path, offset + 3).expect_err("mid line");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        let past = read_session_log_line_at(&path, body.len() as u64 + 1).expect_err("past end");
        assert_eq!(past.kind(), io::ErrorKind::InvalidInput);
    }
}
