use std::fs;
use std::io::{self, Cursor, Read, Seek, SeekFrom};

use super::{
    read_tail_lines, read_tail_lines_bounded, read_tail_lines_from_reader, read_tail_text,
    read_tail_text_bounded, read_tail_text_from_reader, TRANSCRIPT_TAIL_READ_BYTES,
    TRANSCRIPT_TAIL_READ_MAX_BYTES,
};

struct CountingReader {
    inner: Cursor<Vec<u8>>,
    read_calls: usize,
    seek_offsets: Vec<u64>,
    total_bytes_read: usize,
}

impl CountingReader {
    fn new(data: Vec<u8>) -> Self {
        Self {
            inner: Cursor::new(data),
            read_calls: 0,
            seek_offsets: Vec::new(),
            total_bytes_read: 0,
        }
    }

    fn min_seek_offset(&self) -> Option<u64> {
        self.seek_offsets.iter().copied().min()
    }
}

impl Read for CountingReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.read_calls += 1;
        let read = self.inner.read(buf)?;
        self.total_bytes_read += read;
        Ok(read)
    }
}

impl Seek for CountingReader {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let offset = self.inner.seek(pos)?;
        self.seek_offsets.push(offset);
        Ok(offset)
    }
}

#[test]
fn default_window_constants_match_contract() {
    assert_eq!(TRANSCRIPT_TAIL_READ_BYTES, 64 * 1024);
    assert_eq!(TRANSCRIPT_TAIL_READ_MAX_BYTES, 8 * 1024 * 1024);
}

#[test]
fn returns_none_for_empty_missing_and_zero_max_bytes() {
    let dir = tempfile::tempdir().expect("temp");
    let missing = dir.path().join("missing.jsonl");
    assert_eq!(read_tail_text(&missing), None);
    assert_eq!(read_tail_text_bounded(&missing, 64, 1024), None);

    let empty = dir.path().join("empty.jsonl");
    fs::write(&empty, b"").expect("write empty");
    assert_eq!(read_tail_text(&empty), None);
    assert_eq!(read_tail_text_bounded(&empty, 64, 1024), None);

    let non_empty = dir.path().join("non-empty.jsonl");
    fs::write(&non_empty, b"{\"ok\":true}").expect("write non-empty");
    assert_eq!(read_tail_text_bounded(&non_empty, 64, 0), None);
}

#[test]
fn reads_small_single_and_multiline_files_in_one_read_call() {
    let single = b"{\"step\":1}".to_vec();
    let single_len = single.len() as u64;
    let mut single_reader = CountingReader::new(single);
    assert_eq!(
        read_tail_text_from_reader(
            &mut single_reader,
            single_len,
            TRANSCRIPT_TAIL_READ_BYTES,
            TRANSCRIPT_TAIL_READ_MAX_BYTES,
        )
        .as_deref(),
        Some("{\"step\":1}")
    );
    assert_eq!(single_reader.read_calls, 1);
    assert_eq!(single_reader.seek_offsets, vec![0]);

    let multi = b"{\"step\":0}\n{\"step\":1}\n{\"step\":2}\n  \r\n\t".to_vec();
    let multi_len = multi.len() as u64;
    let mut multi_reader = CountingReader::new(multi);
    assert_eq!(
        read_tail_text_from_reader(
            &mut multi_reader,
            multi_len,
            TRANSCRIPT_TAIL_READ_BYTES,
            TRANSCRIPT_TAIL_READ_MAX_BYTES,
        )
        .as_deref(),
        Some("{\"step\":2}")
    );
    assert_eq!(multi_reader.read_calls, 1);
    assert_eq!(multi_reader.seek_offsets, vec![0]);

    let dir = tempfile::tempdir().expect("temp");
    let path = dir.path().join("small.jsonl");
    let payload = "{\"step\":0}\n{\"step\":1}\n{\"step\":2}\n";
    fs::write(&path, payload).expect("write small");
    assert_eq!(
        read_tail_text(&path),
        Some(("{\"step\":2}".to_string(), payload.len() as u64))
    );
}

#[test]
fn handles_multibyte_utf8_prefix_across_initial_window_boundary() {
    let last_line = "{\"step\":9,\"content\":\"ok\"}";
    let mut payload = String::new();
    for _ in 0..20 {
        payload.push_str("填充");
    }
    payload.push('\n');
    payload.push_str(last_line);
    payload.push_str("\n  \n");
    let bytes = payload.into_bytes();
    let file_len = bytes.len() as u64;

    // Choose an initial window that lands directly inside a 3-byte UTF-8 sequence before `\n`.
    let last_nl_before_content = bytes.len() - last_line.len() - 5;
    let mut split_inside_utf8 = None;
    for offset in 1..last_nl_before_content {
        let start = bytes.len() - offset;
        if start < last_nl_before_content && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
            split_inside_utf8 = Some(offset as u64);
            break;
        }
    }
    let initial = split_inside_utf8.expect("found utf-8 continuation byte");
    let mut reader = CountingReader::new(bytes);
    assert_eq!(
        read_tail_text_from_reader(&mut reader, file_len, initial, 1024).as_deref(),
        Some(last_line)
    );
    assert_eq!(reader.read_calls, 1);
}

#[test]
fn reads_giant_single_line_over_64k_with_trailing_whitespace_and_newlines() {
    let line = format!("{{\"content\":\"{}\"}}", "y".repeat(70_000));
    let mut payload = line.clone().into_bytes();
    payload.extend_from_slice(b"\n  \r\n\t");
    let file_len = payload.len() as u64;
    let mut reader = CountingReader::new(payload);
    assert_eq!(
        read_tail_text_from_reader(
            &mut reader,
            file_len,
            TRANSCRIPT_TAIL_READ_BYTES,
            TRANSCRIPT_TAIL_READ_MAX_BYTES,
        )
        .as_deref(),
        Some(line.as_str())
    );
    assert!(reader.read_calls >= 2);
}

#[test]
fn expands_window_across_blank_tail_over_64k() {
    let line = "{\"step\":22,\"status\":\"DONE\"}";
    let mut payload = line.as_bytes().to_vec();
    for _ in 0..18_000 {
        payload.extend_from_slice(b"\n \t\r\n");
    }
    let file_len = payload.len() as u64;
    let mut reader = CountingReader::new(payload);
    assert_eq!(
        read_tail_text_from_reader(
            &mut reader,
            file_len,
            TRANSCRIPT_TAIL_READ_BYTES,
            TRANSCRIPT_TAIL_READ_MAX_BYTES,
        )
        .as_deref(),
        Some(line)
    );
    assert!(reader.read_calls >= 2);
}

#[test]
fn enforces_max_bytes_cap_without_reading_entire_file() {
    let max_bytes = 1024_u64;
    let mut no_nl = b"prefix\n".to_vec();
    no_nl.resize(no_nl.len() + 4096, b'z');
    let no_nl_len = no_nl.len() as u64;
    let mut no_nl_reader = CountingReader::new(no_nl);
    assert_eq!(
        read_tail_text_from_reader(&mut no_nl_reader, no_nl_len, 256, max_bytes),
        None
    );
    assert!(
        no_nl_reader
            .min_seek_offset()
            .is_some_and(|offset| offset >= no_nl_len - max_bytes),
        "seek offsets: {:?}",
        no_nl_reader.seek_offsets
    );

    let mut with_nl = b"prefix\n".to_vec();
    with_nl.resize(with_nl.len() + 4096, b'z');
    with_nl.extend_from_slice(b"\n  \n");
    let with_nl_len = with_nl.len() as u64;
    let mut with_nl_reader = CountingReader::new(with_nl);
    assert_eq!(
        read_tail_text_from_reader(&mut with_nl_reader, with_nl_len, 256, max_bytes),
        None
    );
    assert!(
        with_nl_reader
            .min_seek_offset()
            .is_some_and(|offset| offset >= with_nl_len - max_bytes),
        "seek offsets: {:?}",
        with_nl_reader.seek_offsets
    );

    let mut blank_tail = b"ok\n".to_vec();
    for _ in 0..2048 {
        blank_tail.extend_from_slice(b" \n");
    }
    let blank_len = blank_tail.len() as u64;
    let mut blank_reader = CountingReader::new(blank_tail);
    assert_eq!(
        read_tail_text_from_reader(&mut blank_reader, blank_len, 256, max_bytes),
        None
    );
    assert!(
        blank_reader
            .min_seek_offset()
            .is_some_and(|offset| offset >= blank_len - max_bytes),
        "seek offsets: {:?}",
        blank_reader.seek_offsets
    );
}

#[test]
fn handles_exact_max_bytes_single_line_and_rejects_one_byte_over() {
    let dir = tempfile::tempdir().expect("temp");
    let path = dir.path().join("exact.jsonl");
    let line = "{\"step\":24,\"content\":\"exact\"}";
    fs::write(&path, line).expect("write exact");
    let exact_len = line.len() as u64;

    assert_eq!(
        read_tail_text_bounded(&path, 8, exact_len),
        Some((line.to_string(), exact_len))
    );
    assert_eq!(read_tail_text_bounded(&path, 8, exact_len - 1), None);
    assert_eq!(read_tail_text_bounded(&path, 8, 0), None);
}

#[test]
fn stops_after_single_read_for_small_all_blank_file() {
    let payload = b"  \n\t\r\n".to_vec();
    let file_len = payload.len() as u64;
    let mut reader = CountingReader::new(payload);
    assert_eq!(
        read_tail_text_from_reader(&mut reader, file_len, 64, 1024),
        None
    );
    assert_eq!(reader.read_calls, 1);
    assert_eq!(reader.seek_offsets, vec![0]);
}

#[test]
fn clamps_zero_initial_bytes_to_one_and_expands() {
    let payload = b"first\nsecond".to_vec();
    let file_len = payload.len() as u64;
    let mut reader = CountingReader::new(payload);
    assert_eq!(
        read_tail_text_from_reader(&mut reader, file_len, 0, 1024).as_deref(),
        Some("second")
    );
    assert_eq!(reader.seek_offsets.first().copied(), Some(file_len - 1));
    assert!(reader.read_calls >= 2);
}

#[test]
fn does_not_backtrack_past_corrupt_partial_line_or_invalid_utf8() {
    let partial = r#"{"type":"PLANNER_RESPONSE""#;
    let corrupt_no_nl = format!("{{\"ok\":true}}\n{{\"step\":2}}\n{partial}").into_bytes();
    let mut reader = CountingReader::new(corrupt_no_nl);
    let len = reader.inner.get_ref().len() as u64;
    assert_eq!(
        read_tail_text_from_reader(&mut reader, len, 64, 1024).as_deref(),
        Some(partial)
    );

    let corrupt_with_nl = format!("{{\"ok\":true}}\n{{\"step\":2}}\n{partial}\n  \n").into_bytes();
    let mut reader = CountingReader::new(corrupt_with_nl);
    let len = reader.inner.get_ref().len() as u64;
    assert_eq!(
        read_tail_text_from_reader(&mut reader, len, 64, 1024).as_deref(),
        Some(partial)
    );

    let mut invalid_no_nl = b"{\"ok\":true}\n".to_vec();
    invalid_no_nl.extend_from_slice(&[0xff, 0xfe]);
    let mut reader = CountingReader::new(invalid_no_nl);
    let len = reader.inner.get_ref().len() as u64;
    assert_eq!(read_tail_text_from_reader(&mut reader, len, 64, 1024), None);

    let mut invalid_with_nl = b"{\"ok\":true}\n".to_vec();
    invalid_with_nl.extend_from_slice(&[0xff, 0xfe, b'\n', b' ', b'\n']);
    let mut reader = CountingReader::new(invalid_with_nl);
    let len = reader.inner.get_ref().len() as u64;
    assert_eq!(read_tail_text_from_reader(&mut reader, len, 64, 1024), None);
}

#[test]
fn read_tail_lines_handles_bounds_blank_lines_expansion_and_corrupt_entries() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    let missing = root.join("missing.jsonl");
    assert_eq!(read_tail_lines(&missing, 4), None);

    let empty = root.join("empty.jsonl");
    fs::write(&empty, b"").expect("write empty");
    assert_eq!(read_tail_lines(&empty, 4), None);

    let multi = root.join("multi.jsonl");
    let payload = "{\"s\":1}\n\n{\"s\":2}\n  \n{\"s\":3}\n{\"s\":4}\n";
    fs::write(&multi, payload).expect("write multi");
    assert_eq!(read_tail_lines_bounded(&multi, 0, 64, 1024), None);
    assert_eq!(read_tail_lines_bounded(&multi, 4, 64, 0), None);
    assert_eq!(
        read_tail_lines(&multi, 3),
        Some(vec![
            "{\"s\":2}".to_string(),
            "{\"s\":3}".to_string(),
            "{\"s\":4}".to_string()
        ])
    );

    // Expands window when an earlier requested line crosses the initial boundary.
    let expand_bytes = b"{\"s\":1}\n{\"s\":2,\"pad\":\"aaaaaaaaaaaa\"}\n{\"s\":3}\n".to_vec();
    let expand_len = expand_bytes.len() as u64;
    let mut expand_reader = CountingReader::new(expand_bytes);
    assert_eq!(
        read_tail_lines_from_reader(&mut expand_reader, expand_len, 3, 24, 1024),
        Some(vec![
            "{\"s\":1}".to_string(),
            "{\"s\":2,\"pad\":\"aaaaaaaaaaaa\"}".to_string(),
            "{\"s\":3}".to_string()
        ])
    );
    assert!(expand_reader.read_calls >= 2);

    // Drops incomplete head line when capped at max_bytes while keeping complete tail lines.
    let capped_bytes = b"{\"s\":1,\"pad\":\"bbbbbbbbbbbbbbbb\"}\n{\"s\":2}\n{\"s\":3}\n".to_vec();
    let capped_len = capped_bytes.len() as u64;
    let mut capped_reader = CountingReader::new(capped_bytes);
    assert_eq!(
        read_tail_lines_from_reader(&mut capped_reader, capped_len, 3, 24, 24),
        Some(vec!["{\"s\":2}".to_string(), "{\"s\":3}".to_string()])
    );

    // Rejects invalid UTF-8 tail line, and stops cleanly before invalid UTF-8 in an earlier line.
    let mut bad_tail = b"{\"s\":1}\n".to_vec();
    bad_tail.extend_from_slice(&[0xff, 0xfe]);
    let bad_tail_len = bad_tail.len() as u64;
    let mut bad_tail_reader = CountingReader::new(bad_tail);
    assert_eq!(
        read_tail_lines_from_reader(&mut bad_tail_reader, bad_tail_len, 3, 64, 1024),
        None
    );

    let mut bad_prev = b"{\"s\":0}\n".to_vec();
    bad_prev.extend_from_slice(&[0xff, 0xfe]);
    bad_prev.extend_from_slice(b"\n{\"s\":2}\n");
    let bad_prev_len = bad_prev.len() as u64;
    let mut bad_prev_reader = CountingReader::new(bad_prev);
    assert_eq!(
        read_tail_lines_from_reader(&mut bad_prev_reader, bad_prev_len, 3, 64, 1024),
        Some(vec!["{\"s\":2}".to_string()])
    );

    // Rejects unterminated single line exceeding max_bytes.
    let over = b"prefix\n"
        .iter()
        .copied()
        .chain(std::iter::repeat_n(b'z', 100))
        .collect::<Vec<_>>();
    let over_len = over.len() as u64;
    let mut over_reader = CountingReader::new(over);
    assert_eq!(
        read_tail_lines_from_reader(&mut over_reader, over_len, 2, 16, 32),
        None
    );

    // Single-line file without trailing newline succeeds in one read when start == 0.
    let single = b"{\"s\":1}".to_vec();
    let single_len = single.len() as u64;
    let mut single_reader = CountingReader::new(single);
    assert_eq!(
        read_tail_lines_from_reader(&mut single_reader, single_len, 4, 64, 1024),
        Some(vec!["{\"s\":1}".to_string()])
    );
    assert_eq!(single_reader.read_calls, 1);
}
