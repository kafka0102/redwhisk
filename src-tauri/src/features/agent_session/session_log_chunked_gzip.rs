//! 单文件分块多成员 gzip（含 `FEXTRA` `RWIDX001` 尾标块索引）读写实现。

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::ops::ControlFlow;
use std::path::Path;

use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

use super::session_log_gzip::{commit_atomic_temp_file, create_atomic_temp_file};
use super::session_log_line::{
    line_starts_mid_record, read_bounded_line_raw_with_limit, skip_reader_bytes,
    SESSION_LOG_LINE_MAX_BYTES,
};

pub const CHUNK_TARGET_UNCOMPRESSED_BYTES: usize = 256 * 1024;
pub const MAX_INDEX_CHUNKS: usize = 8_000;

const INDEX_VERSION: u8 = 1;
const INDEX_MAGIC: &[u8; 8] = b"RWIDX001";
const INDEX_HEADER: [u8; 10] = [0x1f, 0x8b, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff];
const INDEX_TRAILER: [u8; 10] = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const INDEX_MIN_PAYLOAD_LEN: usize = 17;
const INDEX_TAIL_BYTES: usize = 22;
const CHUNK_BUF_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChunkMeta {
    pub(crate) compressed_offset: u64,
    pub(crate) compressed_len: u64,
    pub(crate) uncompressed_offset: u64,
    pub(crate) uncompressed_len: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChunkIndex {
    pub(crate) chunks: Vec<ChunkMeta>,
    pub(crate) total_uncompressed_bytes: u64,
    pub(crate) total_compressed_bytes: u64,
}

impl ChunkIndex {
    pub(crate) fn find_chunk_for_offset(&self, offset: u64) -> Option<usize> {
        let idx = self
            .chunks
            .partition_point(|c| c.uncompressed_offset + c.uncompressed_len <= offset);
        (idx < self.chunks.len()).then_some(idx)
    }
}

fn invalid_data(msg: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}
fn add_u32(a: u32, b: u32) -> io::Result<u32> {
    a.checked_add(b)
        .ok_or_else(|| invalid_data("merged chunk exceeds u32"))
}
fn check_line_limit(left: usize, right: usize, limit: usize) -> io::Result<()> {
    if left.saturating_add(right) > limit {
        return Err(invalid_data("session log line exceeds read limit"));
    }
    Ok(())
}

pub struct ChunkedGzipWriter<W: Write> {
    inner: W,
    encoder: GzEncoder<Vec<u8>>,
    current_uncompressed: usize,
    target_bytes: usize,
    max_chunks: usize,
    entries: Vec<(u32, u32)>,
}

impl<W: Write> ChunkedGzipWriter<W> {
    pub fn new(inner: W) -> Self {
        Self::with_limits(inner, CHUNK_TARGET_UNCOMPRESSED_BYTES, MAX_INDEX_CHUNKS)
    }
    pub fn with_limits(inner: W, target_bytes: usize, max_chunks: usize) -> Self {
        Self {
            inner,
            encoder: GzEncoder::new(Vec::new(), Compression::default()),
            current_uncompressed: 0,
            target_bytes: target_bytes.max(1),
            max_chunks: max_chunks.clamp(1, MAX_INDEX_CHUNKS),
            entries: Vec::new(),
        }
    }
    fn flush_chunk(&mut self) -> io::Result<()> {
        if self.current_uncompressed == 0 {
            return Ok(());
        }
        let enc = std::mem::replace(
            &mut self.encoder,
            GzEncoder::new(Vec::new(), Compression::default()),
        );
        let compressed = enc.finish()?;
        let comp_len = u32::try_from(compressed.len())
            .map_err(|_| invalid_data("compressed chunk exceeds u32"))?;
        let uncomp_len = u32::try_from(self.current_uncompressed)
            .map_err(|_| invalid_data("uncompressed chunk exceeds u32"))?;
        self.inner.write_all(&compressed)?;
        self.current_uncompressed = 0;
        self.push_entry(comp_len, uncomp_len)
    }
    fn push_entry(&mut self, comp_len: u32, uncomp_len: u32) -> io::Result<()> {
        if self.entries.len() >= self.max_chunks {
            if self.max_chunks == 1 {
                if let Some((lc, lu)) = self.entries.last_mut() {
                    (*lc, *lu) = (add_u32(*lc, comp_len)?, add_u32(*lu, uncomp_len)?);
                    self.target_bytes = self.target_bytes.saturating_mul(2);
                    return Ok(());
                }
            }
            let mut merged = Vec::with_capacity(self.entries.len().div_ceil(2));
            let mut it = self.entries.iter().copied();
            while let Some((c0, u0)) = it.next() {
                merged.push(match it.next() {
                    Some((c1, u1)) => (add_u32(c0, c1)?, add_u32(u0, u1)?),
                    None => (c0, u0),
                });
            }
            self.entries = merged;
            self.target_bytes = self.target_bytes.saturating_mul(2);
        }
        self.entries.push((comp_len, uncomp_len));
        Ok(())
    }
    pub fn finish(mut self) -> io::Result<W> {
        self.flush_chunk()?;
        let payload_len = INDEX_MIN_PAYLOAD_LEN + self.entries.len() * 8;
        let xlen = u16::try_from(payload_len)
            .map_err(|_| invalid_data("chunk index exceeds XLEN limit"))?;
        let mut trailer = Vec::with_capacity(payload_len + INDEX_TAIL_BYTES);
        trailer.extend_from_slice(&INDEX_HEADER);
        trailer.extend_from_slice(&xlen.to_le_bytes());
        trailer.push(INDEX_VERSION);
        trailer.extend_from_slice(&(self.entries.len() as u32).to_le_bytes());
        for (c, u) in &self.entries {
            trailer.extend_from_slice(&c.to_le_bytes());
            trailer.extend_from_slice(&u.to_le_bytes());
        }
        trailer.extend_from_slice(&(payload_len as u32).to_le_bytes());
        trailer.extend_from_slice(INDEX_MAGIC);
        trailer.extend_from_slice(&INDEX_TRAILER);
        self.inner.write_all(&trailer)?;
        self.inner.flush()?;
        Ok(self.inner)
    }
}

impl<W: Write> Write for ChunkedGzipWriter<W> {
    fn write(&mut self, mut rest: &[u8]) -> io::Result<usize> {
        let total = rest.len();
        while !rest.is_empty() {
            let Some(pos) = rest.iter().position(|b| *b == b'\n') else {
                self.encoder.write_all(rest)?;
                self.current_uncompressed = self.current_uncompressed.saturating_add(rest.len());
                break;
            };
            self.encoder.write_all(&rest[..=pos])?;
            self.current_uncompressed = self.current_uncompressed.saturating_add(pos + 1);
            if self.current_uncompressed >= self.target_bytes {
                self.flush_chunk()?;
            }
            rest = &rest[pos + 1..];
        }
        Ok(total)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub(crate) fn read_chunk_index(file: &mut File) -> io::Result<Option<ChunkIndex>> {
    let file_len = file.metadata()?.len();
    if file_len < (INDEX_HEADER.len() + 2 + INDEX_MIN_PAYLOAD_LEN + 10) as u64 {
        return Ok(None);
    }
    file.seek(SeekFrom::End(-(INDEX_TAIL_BYTES as i64)))?;
    let mut tail = [0u8; INDEX_TAIL_BYTES];
    file.read_exact(&mut tail)?;
    if &tail[12..22] != INDEX_TRAILER.as_slice() || &tail[4..12] != INDEX_MAGIC.as_slice() {
        return Ok(None);
    }
    let payload_len = u32::from_le_bytes(tail[0..4].try_into().unwrap_or([0; 4])) as usize;
    let Some(index_start) = (INDEX_MIN_PAYLOAD_LEN..=u16::MAX as usize)
        .contains(&payload_len)
        .then(|| {
            file_len
                .checked_sub(10 + payload_len as u64)?
                .checked_sub(12)
        })
        .flatten()
    else {
        return Ok(None);
    };
    file.seek(SeekFrom::Start(index_start))?;
    let mut header = [0u8; 12];
    file.read_exact(&mut header)?;
    let xlen = u16::from_le_bytes(header[10..12].try_into().unwrap_or([0; 2])) as usize;
    if &header[0..10] != INDEX_HEADER.as_slice() || xlen != payload_len {
        return Ok(None);
    }
    let mut payload = vec![0u8; payload_len];
    file.read_exact(&mut payload)?;
    decode_chunk_index(&payload, index_start)
}

fn decode_chunk_index(payload: &[u8], index_start: u64) -> io::Result<Option<ChunkIndex>> {
    let count = u32::from_le_bytes(payload[1..5].try_into().unwrap_or([0; 4])) as usize;
    if payload[0] != INDEX_VERSION
        || count
            .checked_mul(8)
            .and_then(|n| n.checked_add(INDEX_MIN_PAYLOAD_LEN))
            != Some(payload.len())
    {
        return Ok(None);
    }
    let (mut chunks, mut comp_off, mut uncomp_off) = (Vec::with_capacity(count), 0u64, 0u64);
    for pair in payload[5..5 + count * 8].chunks_exact(8) {
        let comp_len = u32::from_le_bytes(pair[0..4].try_into().unwrap_or([0; 4])) as u64;
        let uncomp_len = u32::from_le_bytes(pair[4..8].try_into().unwrap_or([0; 4])) as u64;
        let (Some(next_comp), Some(next_uncomp)) = (
            (comp_len > 0)
                .then(|| comp_off.checked_add(comp_len))
                .flatten(),
            uncomp_off.checked_add(uncomp_len),
        ) else {
            return Ok(None);
        };
        chunks.push(ChunkMeta {
            compressed_offset: comp_off,
            compressed_len: comp_len,
            uncompressed_offset: uncomp_off,
            uncompressed_len: uncomp_len,
        });
        (comp_off, uncomp_off) = (next_comp, next_uncomp);
    }
    Ok((comp_off == index_start).then_some(ChunkIndex {
        chunks,
        total_uncompressed_bytes: uncomp_off,
        total_compressed_bytes: index_start,
    }))
}

fn open_chunk_reader<'a>(
    file: &'a mut File,
    chunk: ChunkMeta,
    skip: u64,
) -> io::Result<BufReader<MultiGzDecoder<io::Take<&'a mut File>>>> {
    file.seek(SeekFrom::Start(chunk.compressed_offset))?;
    let mut reader = BufReader::with_capacity(
        CHUNK_BUF_BYTES,
        MultiGzDecoder::new(file.take(chunk.compressed_len)),
    );
    if skip_reader_bytes(&mut reader, skip)? < skip {
        return Err(invalid_data("session log chunk ended before offset"));
    }
    Ok(reader)
}

pub(crate) fn read_chunked_gzip_line_at(
    path: &Path,
    offset: u64,
    max_line_bytes: usize,
) -> io::Result<Option<String>> {
    let mut file = File::open(path)?;
    let Some(index) = read_chunk_index(&mut file)? else {
        return Ok(None);
    };
    if offset > index.total_uncompressed_bytes {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session log offset is past end of file",
        ));
    }
    let Some(first_idx) = index.find_chunk_for_offset(offset) else {
        return Ok(Some(String::new()));
    };
    let (mut line, mut scratch) = (Vec::new(), Vec::new());
    for idx in first_idx..index.chunks.len() {
        let chunk = index.chunks[idx];
        let skip = if idx == first_idx {
            offset.saturating_sub(chunk.uncompressed_offset)
        } else {
            0
        };
        let mut reader = open_chunk_reader(&mut file, chunk, skip)?;
        let read = read_bounded_line_raw_with_limit(&mut reader, &mut scratch, max_line_bytes)?;
        if read > 0 {
            check_line_limit(line.len(), scratch.len(), max_line_bytes)?;
            line.extend_from_slice(&scratch);
            if read > scratch.len() {
                break;
            }
        }
    }
    if line_starts_mid_record(&line) {
        return Err(invalid_data("session log offset is not at a line start"));
    }
    String::from_utf8(line)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

pub(crate) fn for_each_chunked_gzip_line_reverse(
    path: &Path,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<Option<()>> {
    let mut file = File::open(path)?;
    let Some(index) = read_chunk_index(&mut file)? else {
        return Ok(None);
    };
    let end = end_offset
        .unwrap_or(index.total_uncompressed_bytes)
        .min(index.total_uncompressed_bytes);
    let Some(last_idx) = end
        .checked_sub(1)
        .and_then(|o| index.find_chunk_for_offset(o))
    else {
        return Ok(Some(()));
    };
    let mut carry = Vec::<u8>::new();
    for idx in (0..=last_idx).rev() {
        let chunk = index.chunks[idx];
        file.seek(SeekFrom::Start(chunk.compressed_offset))?;
        let mut decoder = MultiGzDecoder::new((&mut file).take(chunk.compressed_len));
        let mut data = Vec::new();
        if chunk.uncompressed_offset + chunk.uncompressed_len > end {
            (&mut decoder)
                .take(end - chunk.uncompressed_offset)
                .read_to_end(&mut data)?;
        } else {
            decoder.read_to_end(&mut data)?;
        }
        if emit_reverse_chunk(idx, chunk.uncompressed_offset, data, &mut carry, &mut visit)? {
            return Ok(Some(()));
        }
    }
    Ok(Some(()))
}

fn emit_reverse_chunk(
    idx: usize,
    chunk_off: u64,
    data: Vec<u8>,
    carry: &mut Vec<u8>,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<bool> {
    let mut cursor = data.len();
    if !carry.is_empty() {
        if let Some(nl) = data[..cursor].iter().rposition(|b| *b == b'\n') {
            check_line_limit(cursor - nl - 1, carry.len(), SESSION_LOG_LINE_MAX_BYTES)?;
            let merged = [&data[nl + 1..cursor], carry.as_slice()].concat();
            carry.clear();
            let stop = matches!(
                visit(chunk_off + nl as u64 + 1, &merged)?,
                ControlFlow::Break(())
            );
            if stop {
                return Ok(true);
            }
            cursor = nl;
        } else {
            check_line_limit(data.len(), carry.len(), SESSION_LOG_LINE_MAX_BYTES)?;
            *carry = [data.as_slice(), carry.as_slice()].concat();
            if idx == 0 {
                let _ = visit(0, carry)?;
            }
            return Ok(false);
        }
    }
    while let Some(nl) = data[..cursor].iter().rposition(|b| *b == b'\n') {
        let line = &data[nl + 1..cursor];
        if !line.is_empty()
            && matches!(
                visit(chunk_off + nl as u64 + 1, line)?,
                ControlFlow::Break(())
            )
        {
            return Ok(true);
        }
        cursor = nl;
    }
    if idx == 0 && cursor > 0 {
        let _ = visit(0, &data[..cursor])?;
    } else if cursor > 0 {
        carry.extend_from_slice(&data[..cursor]);
    }
    Ok(false)
}

pub fn for_each_chunked_gzip_line_forward(
    path: &Path,
    start_offset: u64,
    visit: impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<Option<()>> {
    for_each_chunked_gzip_line_range(path, start_offset, None, visit)
}

pub(crate) fn for_each_chunked_gzip_line_range(
    path: &Path,
    start_offset: u64,
    end_offset: Option<u64>,
    mut visit: impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>>,
) -> io::Result<Option<()>> {
    let mut file = File::open(path)?;
    let Some(index) = read_chunk_index(&mut file)? else {
        return Ok(None);
    };
    let end = end_offset
        .unwrap_or(index.total_uncompressed_bytes)
        .min(index.total_uncompressed_bytes);
    let Some(first_idx) = (start_offset < end)
        .then(|| index.find_chunk_for_offset(start_offset))
        .flatten()
    else {
        return Ok(Some(()));
    };
    let (mut line, mut scratch) = (Vec::new(), Vec::new());
    let (mut line_off, mut cur_off) = (start_offset, start_offset);
    for idx in first_idx..index.chunks.len() {
        let chunk = index.chunks[idx];
        if chunk.uncompressed_offset >= end {
            break;
        }
        let skip = if idx == first_idx {
            start_offset.saturating_sub(chunk.uncompressed_offset)
        } else {
            0
        };
        let mut limited =
            open_chunk_reader(&mut file, chunk, skip)?.take(end.saturating_sub(cur_off));
        loop {
            let read = read_bounded_line_raw_with_limit(
                &mut limited,
                &mut scratch,
                SESSION_LOG_LINE_MAX_BYTES,
            )?;
            if read == 0 {
                break;
            }
            check_line_limit(line.len(), scratch.len(), SESSION_LOG_LINE_MAX_BYTES)?;
            line.extend_from_slice(&scratch);
            cur_off = cur_off.saturating_add(read as u64);
            if read > scratch.len() {
                if !line.is_empty() && matches!(visit(line_off, &line)?, ControlFlow::Break(())) {
                    return Ok(Some(()));
                }
                line.clear();
                line_off = cur_off;
            }
        }
    }
    if !line.is_empty() {
        let _ = visit(line_off, &line)?;
    }
    Ok(Some(()))
}

pub fn with_atomic_chunked_gzip_writer<T, E>(
    target_path: &Path,
    on_io_error: impl Fn(io::Error) -> E,
    f: impl FnOnce(&mut ChunkedGzipWriter<BufWriter<File>>) -> Result<T, E>,
) -> Result<T, E> {
    let (file, mut guard) = create_atomic_temp_file(target_path, &on_io_error)?;
    let mut writer = ChunkedGzipWriter::new(BufWriter::new(file));
    let value = f(&mut writer)?;
    let mut buf_writer = writer.finish().map_err(&on_io_error)?;
    buf_writer.flush().map_err(&on_io_error)?;
    drop(buf_writer);
    commit_atomic_temp_file(&mut guard, target_path, &on_io_error)?;
    Ok(value)
}
