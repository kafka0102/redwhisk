use std::fs;
use std::path::Path;

use super::staging::persist_err;
use super::zip_io::{
    archive_err, decompress_entry, find_eocd, invalid_archive, path_traversal_error,
    read_bounded_zip, read_u16, read_u32, too_large_archive,
};
use super::{MAX_SKILL_ARCHIVE_BYTES, MAX_SKILL_ARCHIVE_FILES};
use crate::types::errors::CommandError;

const CD_SIG: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
const LFH_SIG: [u8; 4] = [0x50, 0x4b, 0x03, 0x04];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedSkillArchive {
    pub fallback_name: Option<String>,
}

struct CdEntry {
    rel_path: String,
    is_dir: bool,
    method: u16,
    comp_size: u32,
    local_header_offset: u32,
}

pub fn extract_zip_to_staging(
    zip_path: &Path,
    staging_dir: &Path,
) -> Result<ExtractedSkillArchive, CommandError> {
    let bytes = read_bounded_zip(zip_path)?;
    let eocd_pos = find_eocd(&bytes)?;

    let disk_num = read_u16(&bytes, eocd_pos + 4)?;
    let cd_disk = read_u16(&bytes, eocd_pos + 6)?;
    let entries_disk = read_u16(&bytes, eocd_pos + 8)?;
    let total_entries = read_u16(&bytes, eocd_pos + 10)?;
    if disk_num != 0 || cd_disk != 0 || entries_disk != total_entries {
        return Err(invalid_archive(
            "Multi-disk ZIP archives are not supported.",
        ));
    }

    let cd_size = read_u32(&bytes, eocd_pos + 12)? as usize;
    let cd_offset = read_u32(&bytes, eocd_pos + 16)? as usize;
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| invalid_archive("ZIP central directory size overflow."))?;
    if cd_end > eocd_pos {
        return Err(invalid_archive(
            "ZIP central directory exceeds archive bounds.",
        ));
    }

    let entries = parse_central_directory(&bytes, cd_offset, cd_end, total_entries as usize)?;
    let mut files: Vec<CdEntry> = entries
        .into_iter()
        .filter(|entry| !entry.is_dir && !is_ignored_macos_entry(&entry.rel_path))
        .collect();

    if files.len() > MAX_SKILL_ARCHIVE_FILES {
        return Err(too_large_archive(format!(
            "Archive contains more than {MAX_SKILL_ARCHIVE_FILES} files."
        )));
    }

    let fallback_name = strip_single_wrapper_if_present(&mut files);
    if !files.iter().any(|entry| entry.rel_path == "SKILL.md") {
        return Err(archive_err(
            "skillArchiveMissingSkillMd",
            "Skill archive is missing SKILL.md at root.",
        ));
    }

    let mut total_uncompressed: usize = 0;
    for entry in &files {
        let compressed = slice_local_file_payload(&bytes, entry, cd_offset)?;
        let remaining = (MAX_SKILL_ARCHIVE_BYTES - total_uncompressed) as u64;
        let payload = decompress_entry(compressed, entry.method, remaining)?;
        total_uncompressed += payload.len();

        let target_path = staging_dir.join(&entry.rel_path);
        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| persist_err("Failed to create skill staging directory.", err))?;
        }
        fs::write(&target_path, &payload)
            .map_err(|err| persist_err("Failed to write extracted skill file.", err))?;
    }

    Ok(ExtractedSkillArchive { fallback_name })
}

fn parse_central_directory(
    bytes: &[u8],
    cd_offset: usize,
    cd_end: usize,
    total_entries: usize,
) -> Result<Vec<CdEntry>, CommandError> {
    let mut cursor = cd_offset;
    let mut entries = Vec::with_capacity(total_entries.min(MAX_SKILL_ARCHIVE_FILES + 32));

    for _ in 0..total_entries {
        if cursor + 46 > cd_end || bytes[cursor..cursor + 4] != CD_SIG {
            return Err(invalid_archive("Invalid ZIP central directory header."));
        }
        let flags = read_u16(bytes, cursor + 8)?;
        if (flags & 0x0001) != 0 {
            return Err(invalid_archive("Encrypted ZIP archives are not supported."));
        }
        let method = read_u16(bytes, cursor + 10)?;
        if method != 0 && method != 8 {
            return Err(invalid_archive(format!(
                "Unsupported ZIP compression method: {method}."
            )));
        }
        let comp_size = read_u32(bytes, cursor + 20)?;
        let name_len = read_u16(bytes, cursor + 28)? as usize;
        let extra_len = read_u16(bytes, cursor + 30)? as usize;
        let comment_len = read_u16(bytes, cursor + 32)? as usize;
        let external_attr = read_u32(bytes, cursor + 38)?;
        let local_header_offset = read_u32(bytes, cursor + 42)?;

        let name_start = cursor + 46;
        let next_cursor = name_start
            .checked_add(name_len)
            .and_then(|v| v.checked_add(extra_len))
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(|| invalid_archive("ZIP entry header length overflow."))?;
        if next_cursor > cd_end {
            return Err(invalid_archive(
                "ZIP entry exceeds central directory bounds.",
            ));
        }

        let raw_name = std::str::from_utf8(&bytes[name_start..name_start + name_len])
            .map_err(|_| invalid_archive("ZIP entry filename is not valid UTF-8."))?;
        let rel_path = validate_zip_entry_path(raw_name)?;
        validate_unix_file_type(external_attr)?;
        let unix_mode = (external_attr >> 16) & 0o170000;
        let is_dir = raw_name.ends_with('/') || unix_mode == 0o040000;

        entries.push(CdEntry {
            rel_path,
            is_dir,
            method,
            comp_size,
            local_header_offset,
        });
        cursor = next_cursor;
    }

    Ok(entries)
}

fn validate_zip_entry_path(raw_name: &str) -> Result<String, CommandError> {
    if raw_name.is_empty()
        || raw_name.contains('\0')
        || raw_name.contains('\\')
        || raw_name.starts_with('/')
    {
        return Err(path_traversal_error(raw_name));
    }

    let bytes = raw_name.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(path_traversal_error(raw_name));
    }

    let trimmed = raw_name.trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(path_traversal_error(raw_name));
    }

    let mut clean_parts = Vec::new();
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == ".." {
            return Err(path_traversal_error(raw_name));
        }
        if segment != "." {
            clean_parts.push(segment);
        }
    }
    if clean_parts.is_empty() {
        return Err(path_traversal_error(raw_name));
    }
    Ok(clean_parts.join("/"))
}

fn validate_unix_file_type(external_attr: u32) -> Result<(), CommandError> {
    let unix_mode = (external_attr >> 16) & 0o170000;
    if unix_mode != 0 && unix_mode != 0o100000 && unix_mode != 0o040000 {
        return Err(archive_err(
            "skillArchiveSymlinkNotAllowed",
            "Symlinks and special device entries are not allowed in skill archives.",
        ));
    }
    Ok(())
}

fn is_ignored_macos_entry(rel_path: &str) -> bool {
    rel_path == "__MACOSX"
        || rel_path.starts_with("__MACOSX/")
        || rel_path.split('/').any(|seg| seg == ".DS_Store")
}

fn strip_single_wrapper_if_present(files: &mut [CdEntry]) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let first_wrapper = files[0].rel_path.split('/').next()?.to_string();
    let all_nested_under_same_wrapper = files.iter().all(|entry| {
        entry
            .rel_path
            .split_once('/')
            .is_some_and(|(top, rest)| top == first_wrapper && !rest.is_empty())
    });
    if !all_nested_under_same_wrapper {
        return None;
    }

    let expected_skill_md = format!("{first_wrapper}/SKILL.md");
    if !files
        .iter()
        .any(|entry| entry.rel_path == expected_skill_md)
    {
        return None;
    }

    let prefix = format!("{first_wrapper}/");
    for entry in files.iter_mut() {
        if let Some(stripped) = entry.rel_path.strip_prefix(&prefix) {
            entry.rel_path = stripped.to_string();
        }
    }
    Some(first_wrapper)
}

fn slice_local_file_payload<'a>(
    bytes: &'a [u8],
    entry: &CdEntry,
    cd_offset: usize,
) -> Result<&'a [u8], CommandError> {
    let offset = entry.local_header_offset as usize;
    if offset + 30 > cd_offset || bytes[offset..offset + 4] != LFH_SIG {
        return Err(invalid_archive("Invalid ZIP local file header."));
    }
    let name_len = read_u16(bytes, offset + 26)? as usize;
    let extra_len = read_u16(bytes, offset + 28)? as usize;
    let data_start = offset
        .checked_add(30)
        .and_then(|v| v.checked_add(name_len))
        .and_then(|v| v.checked_add(extra_len))
        .ok_or_else(|| invalid_archive("ZIP local header offset overflow."))?;
    let data_end = data_start
        .checked_add(entry.comp_size as usize)
        .ok_or_else(|| invalid_archive("ZIP compressed payload overflow."))?;
    if data_end > cd_offset {
        return Err(invalid_archive("ZIP payload exceeds archive bounds."));
    }
    Ok(&bytes[data_start..data_end])
}
