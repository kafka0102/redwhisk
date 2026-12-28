//! 会话日志 gzip 压缩、原子写入与透明解压读取辅助。

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

use crate::types::agent_session_stream::AgentStreamEvent;

pub(super) use super::session_log_gzip_window::for_each_gzip_tool_call_window_until;
pub use super::session_log_gzip_window::{
    for_each_gzip_tool_call_window_with_meta_until, GzipWindowScanMeta,
};
#[cfg(test)]
pub(super) use super::session_log_gzip_window::{
    for_each_legacy_gzip_tool_call_window_with_limit, gzip_window_passes, reset_gzip_window_passes,
};
use super::session_log_line::{
    line_starts_mid_record, read_bounded_line_raw_with_limit, skip_reader_bytes,
    SESSION_LOG_LINE_MAX_BYTES,
};
use super::timeline::{
    bytes_contain, structured_events_from_log_line, EFFORT_CHANGED_MARKER, MODEL_CHANGED_MARKER,
};

const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

pub(super) struct TempFileGuard {
    path: PathBuf,
    active: bool,
}
impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, active: true }
    }
    fn defuse(&mut self) {
        self.active = false;
    }
}
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(crate) fn has_gzip_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("gz"))
}

pub(crate) fn is_gzip_log_path(path: &Path) -> bool {
    if has_gzip_extension(path) {
        return true;
    }
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    read_has_gzip_magic(&mut file).unwrap_or(false)
}

fn read_has_gzip_magic(file: &mut File) -> io::Result<bool> {
    let mut magic = [0u8; 2];
    let mut filled = 0usize;
    while filled < magic.len() {
        let Some(slice) = magic.get_mut(filled..) else {
            break;
        };
        let read = file.read(slice)?;
        if read == 0 {
            return Ok(false);
        }
        filled += read;
    }
    Ok(magic == GZIP_MAGIC)
}

fn open_session_log_file_and_kind(path: &Path) -> io::Result<(File, bool)> {
    let mut file = File::open(path)?;
    if has_gzip_extension(path) {
        return Ok((file, true));
    }
    let is_gz = read_has_gzip_magic(&mut file)?;
    file.seek(SeekFrom::Start(0))?;
    Ok((file, is_gz))
}

pub(crate) fn open_session_log_reader(path: &Path) -> io::Result<Box<dyn BufRead>> {
    let (file, is_gz) = open_session_log_file_and_kind(path)?;
    if !is_gz {
        return Ok(Box::new(BufReader::new(file)));
    }
    Ok(Box::new(BufReader::new(MultiGzDecoder::new(
        BufReader::new(file),
    ))))
}

pub(super) fn open_session_log_reader_range(
    path: &Path,
    start: u64,
    limit: Option<u64>,
) -> io::Result<Box<dyn BufRead>> {
    let (mut file, is_gz) = open_session_log_file_and_kind(path)?;
    if !is_gz {
        file.seek(SeekFrom::Start(start))?;
        return match limit {
            Some(len) => Ok(Box::new(BufReader::new(file.take(len)))),
            None => Ok(Box::new(BufReader::new(file))),
        };
    }
    let mut reader = BufReader::new(MultiGzDecoder::new(BufReader::new(file)));
    let _ = skip_reader_bytes(&mut reader, start)?;
    match limit {
        Some(len) => Ok(Box::new(reader.take(len))),
        None => Ok(Box::new(reader)),
    }
}

pub(crate) fn read_session_log_to_bytes(path: &Path) -> io::Result<Vec<u8>> {
    let mut reader = open_session_log_reader(path)?;
    let mut buf = Vec::new();
    reader.read_to_end(&mut buf)?;
    Ok(buf)
}

pub(crate) fn read_gzip_session_log_line_at(path: &Path, offset: u64) -> io::Result<String> {
    let mut reader = open_session_log_reader(path)?;
    let skipped = skip_reader_bytes(&mut reader, offset)?;
    if skipped < offset {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session log offset is past end of file",
        ));
    }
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

pub(super) fn create_atomic_temp_file<E>(
    target: &Path,
    on_io_error: &impl Fn(io::Error) -> E,
) -> Result<(File, TempFileGuard), E> {
    let parent = target.parent().filter(|d| !d.as_os_str().is_empty());
    if let Some(dir) = parent {
        fs::create_dir_all(dir).map_err(on_io_error)?;
    }
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy())
        .unwrap_or_else(|| "archive".into());
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent
        .unwrap_or_else(|| Path::new("."))
        .join(format!("{name}.{}.{seq}.tmp", std::process::id()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(on_io_error)?;
    Ok((file, TempFileGuard::new(tmp)))
}

pub(super) fn commit_atomic_temp_file<E>(
    guard: &mut TempFileGuard,
    target: &Path,
    on_io_error: &impl Fn(io::Error) -> E,
) -> Result<(), E> {
    fs::rename(&guard.path, target).map_err(on_io_error)?;
    guard.defuse();
    Ok(())
}

pub(super) fn with_atomic_gzip_writer<T, E>(
    target_path: &Path,
    on_io_error: impl Fn(io::Error) -> E,
    f: impl FnOnce(&mut GzEncoder<BufWriter<File>>) -> Result<T, E>,
) -> Result<T, E> {
    let (file, mut guard) = create_atomic_temp_file(target_path, &on_io_error)?;
    let mut encoder = GzEncoder::new(BufWriter::new(file), Compression::default());
    let value = f(&mut encoder)?;
    let mut writer = encoder.finish().map_err(&on_io_error)?;
    writer.flush().map_err(&on_io_error)?;
    drop(writer);
    commit_atomic_temp_file(&mut guard, target_path, &on_io_error)?;
    Ok(value)
}

#[cfg(test)]
pub(crate) fn write_gzip_atomic(target_path: &Path, bytes: &[u8]) -> io::Result<()> {
    with_atomic_gzip_writer(target_path, |error| error, |enc| enc.write_all(bytes))
}

pub fn compress_plain_archive_to_gzip_keep_source(
    source_path: &Path,
    target_path: &Path,
) -> io::Result<u64> {
    let (file, is_gz) = open_session_log_file_and_kind(source_path)?;
    if is_gz {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "source archive is already gzip compressed",
        ));
    }
    let mut reader = BufReader::new(file);
    with_atomic_gzip_writer(target_path, |error| error, |enc| io::copy(&mut reader, enc))?;
    Ok(fs::metadata(target_path)?.len())
}

fn scan_logical_len(path: &Path, limit: Option<u64>) -> io::Result<(u64, bool)> {
    let mut reader = open_session_log_reader(path)?;
    let mut total = 0u64;
    loop {
        let len = reader.fill_buf()?.len();
        if len == 0 {
            return Ok((total, false));
        }
        total = total.saturating_add(len as u64);
        reader.consume(len);
        if limit.is_some_and(|max| total > max) {
            return Ok((total, true));
        }
    }
}

pub(super) fn session_log_logical_len(path: &Path) -> io::Result<u64> {
    scan_logical_len(path, None).map(|(total, _)| total)
}

pub(super) fn session_log_decompressed_len_exceeds(path: &Path, limit: u64) -> io::Result<bool> {
    scan_logical_len(path, Some(limit)).map(|(_, exceeded)| exceeded)
}

pub(super) fn for_each_gzip_log_line_until(
    path: &Path,
    start_offset: u64,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let limit = end_offset.map(|end| end.saturating_sub(start_offset));
    if limit == Some(0) {
        return Ok(());
    }
    let mut reader = open_session_log_reader_range(path, start_offset, limit)?;
    let (mut line, mut offset) = (Vec::new(), start_offset);
    loop {
        let read =
            read_bounded_line_raw_with_limit(&mut reader, &mut line, SESSION_LOG_LINE_MAX_BYTES)?;
        if read == 0 {
            break;
        }
        if !line.is_empty() {
            visit(offset, &line)?;
        }
        offset = offset.saturating_add(read as u64);
    }
    Ok(())
}

pub(super) fn for_each_gzip_turn_window(
    path: &Path,
    turn_limit: usize,
    mut is_turn_started: impl FnMut(&[u8]) -> bool,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<u64> {
    let mut offsets = VecDeque::with_capacity(turn_limit);
    for_each_gzip_log_line_until(path, 0, None, |offset, line| {
        if is_turn_started(line) {
            if offsets.len() == turn_limit {
                offsets.pop_front();
            }
            offsets.push_back(offset);
        }
        Ok(())
    })?;
    let start = if offsets.len() < turn_limit {
        0
    } else {
        offsets.front().copied().unwrap_or(0)
    };
    for_each_gzip_log_line_until(path, start, None, |off, line| visit(off, line))?;
    Ok(start)
}

pub(super) fn has_matching_gzip_line_before(
    path: &Path,
    end_offset: u64,
    mut predicate: impl FnMut(&[u8]) -> bool,
) -> io::Result<bool> {
    if end_offset == 0 {
        return Ok(false);
    }
    let mut reader = open_session_log_reader_range(path, 0, Some(end_offset))?;
    let mut line = Vec::new();
    loop {
        let read =
            read_bounded_line_raw_with_limit(&mut reader, &mut line, SESSION_LOG_LINE_MAX_BYTES)?;
        if read == 0 {
            return Ok(false);
        }
        if !line.iter().all(u8::is_ascii_whitespace) && predicate(&line) {
            return Ok(true);
        }
    }
}

pub(super) fn update_latest_effort_and_model(
    line: &[u8],
    effort: &mut Option<String>,
    model: &mut Option<String>,
) {
    let hit =
        bytes_contain(line, EFFORT_CHANGED_MARKER) || bytes_contain(line, MODEL_CHANGED_MARKER);
    let Some(events) = hit
        .then(|| std::str::from_utf8(line).ok())
        .flatten()
        .and_then(|text| structured_events_from_log_line(text.trim()))
    else {
        return;
    };
    for event in events {
        match event {
            AgentStreamEvent::EffortChanged { effort: next } => *effort = next,
            AgentStreamEvent::ModelChanged { model_id } => *model = Some(model_id),
            _ => {}
        }
    }
}

pub(super) fn scan_gzip_latest_effort_and_model(
    path: &Path,
) -> io::Result<(Option<String>, Option<String>)> {
    let (mut effort, mut model) = (None, None);
    for_each_gzip_log_line_until(path, 0, None, |_, line| {
        update_latest_effort_and_model(line, &mut effort, &mut model);
        Ok(())
    })?;
    Ok((effort, model))
}

pub(super) fn scan_gzip_latest_output(
    path: &Path,
    mut inspect: impl FnMut(&[u8], &mut bool) -> Option<String>,
) -> io::Result<(Option<String>, bool)> {
    let (mut latest_output, mut saw_structured) = (None, false);
    for_each_gzip_log_line_until(path, 0, None, |_, line| {
        if let Some(output) = inspect(line, &mut saw_structured) {
            latest_output = Some(output);
        }
        Ok(())
    })?;
    Ok((latest_output, saw_structured))
}

pub(super) fn read_terminal_snapshot_compat(
    path: &Path,
    max_bytes: usize,
) -> Result<String, String> {
    if !is_gzip_log_path(path) {
        return crate::agent::pty_session_manager::read_terminal_snapshot(path, max_bytes);
    }
    let mut reader = open_session_log_reader(path).map_err(|error| error.to_string())?;
    let (mut tail, mut chunk) = (VecDeque::new(), [0u8; 8192]);
    loop {
        let n = reader.read(&mut chunk).map_err(|error| error.to_string())?;
        if n == 0 {
            break;
        }
        if max_bytes == 0 {
            continue;
        }
        tail.extend(&chunk[..n]);
        if tail.len() > max_bytes {
            tail.drain(..tail.len() - max_bytes);
        }
    }
    let bytes: Vec<u8> = tail.into_iter().collect();
    let start = bytes
        .iter()
        .position(|byte| (*byte & 0b1100_0000) != 0b1000_0000)
        .unwrap_or(0);
    Ok(String::from_utf8_lossy(bytes.get(start..).unwrap_or(&bytes)).into_owned())
}
