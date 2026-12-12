use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;

use flate2::read::DeflateDecoder;

use super::MAX_SKILL_ARCHIVE_BYTES;
use crate::types::errors::{CommandError, CommandErrorCode};

const EOCD_SIG: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];

pub(super) fn read_bounded_zip(zip_path: &Path) -> Result<Vec<u8>, CommandError> {
    let meta = fs::metadata(zip_path)
        .map_err(|error| invalid_archive(format!("Could not inspect ZIP file: {error}")))?;
    if meta.len() > MAX_SKILL_ARCHIVE_BYTES as u64 {
        return Err(too_large_archive("ZIP archive exceeds 20 MiB limit."));
    }
    let file = fs::File::open(zip_path)
        .map_err(|error| invalid_archive(format!("Could not open ZIP file: {error}")))?;
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_SKILL_ARCHIVE_BYTES as u64) as usize);
    file.take((MAX_SKILL_ARCHIVE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| invalid_archive(format!("Could not read ZIP file: {error}")))?;
    if bytes.len() > MAX_SKILL_ARCHIVE_BYTES {
        return Err(too_large_archive("ZIP archive exceeds 20 MiB limit."));
    }
    Ok(bytes)
}

pub(super) fn find_eocd(bytes: &[u8]) -> Result<usize, CommandError> {
    if bytes.len() < 22 {
        return Err(invalid_archive("File is too small to be a ZIP archive."));
    }
    let min_pos = bytes.len().saturating_sub(65_557);
    let mut pos = bytes.len() - 22;
    loop {
        if bytes[pos..pos + 4] == EOCD_SIG {
            let comment_len = read_u16(bytes, pos + 20)? as usize;
            if pos + 22 + comment_len == bytes.len() {
                return Ok(pos);
            }
        }
        if pos == min_pos {
            break;
        }
        pos -= 1;
    }
    Err(invalid_archive(
        "Could not locate ZIP End of Central Directory.",
    ))
}

pub(super) fn decompress_entry(
    compressed: &[u8],
    method: u16,
    remaining_budget: u64,
) -> Result<Vec<u8>, CommandError> {
    let mut out = Vec::new();
    match method {
        0 => {
            if compressed.len() as u64 > remaining_budget {
                return Err(too_large_archive(
                    "Extracted archive content exceeds 20 MiB limit.",
                ));
            }
            Cursor::new(compressed)
                .take(remaining_budget + 1)
                .read_to_end(&mut out)
                .map_err(|error| invalid_archive(format!("ZIP read error: {error}")))?;
        }
        8 => {
            DeflateDecoder::new(compressed)
                .take(remaining_budget + 1)
                .read_to_end(&mut out)
                .map_err(|error| invalid_archive(format!("ZIP deflate error: {error}")))?;
        }
        _ => return Err(invalid_archive("Unsupported ZIP compression method.")),
    }
    if out.len() as u64 > remaining_budget {
        return Err(too_large_archive(
            "Extracted archive content exceeds 20 MiB limit.",
        ));
    }
    Ok(out)
}

pub(super) fn read_u16(bytes: &[u8], offset: usize) -> Result<u16, CommandError> {
    bytes
        .get(offset..offset + 2)
        .and_then(|s| s.try_into().ok())
        .map(u16::from_le_bytes)
        .ok_or_else(|| invalid_archive("Unexpected EOF reading ZIP u16."))
}

pub(super) fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, CommandError> {
    bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(u32::from_le_bytes)
        .ok_or_else(|| invalid_archive("Unexpected EOF reading ZIP u32."))
}

pub(super) fn archive_err(reason: &str, message: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message).with_reason(reason)
}

pub(super) fn invalid_archive(message: impl Into<String>) -> CommandError {
    archive_err("skillArchiveInvalid", message)
}

pub(super) fn path_traversal_error(entry: &str) -> CommandError {
    archive_err(
        "skillArchivePathTraversal",
        format!("Unsafe archive entry path rejected: {entry}"),
    )
}

pub(super) fn too_large_archive(message: impl Into<String>) -> CommandError {
    archive_err("skillArchiveTooLarge", message)
}
