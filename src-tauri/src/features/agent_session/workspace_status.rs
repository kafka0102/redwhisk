//! Git `status --porcelain=v2 --branch -z` parsing and branch sync helpers.

use crate::types::errors::CommandError;
use crate::types::session_workspace::{BranchSyncStatus, WorkspaceChangeKind};

use super::workspace::{change_kind_from_status, unparseable_status_error, StatusEntry};

pub(super) const STATUS_V2_ARGS: &[&str] = &[
    "status",
    "--porcelain=v2",
    "--branch",
    "-z",
    "--untracked-files=all",
];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct PorcelainV2BranchInfo {
    pub(super) oid: Option<String>,
    pub(super) head: Option<String>,
    pub(super) upstream: Option<String>,
    pub(super) ahead_behind: Option<(u64, u64)>,
}

impl PorcelainV2BranchInfo {
    pub(super) fn is_initial(&self) -> bool {
        self.oid.as_deref() == Some("(initial)")
    }
}

#[derive(Debug, Clone)]
pub(super) struct PorcelainV2Status {
    pub(super) branch: PorcelainV2BranchInfo,
    pub(super) entries: Vec<StatusEntry>,
}

pub(super) fn parse_porcelain_v2_status(output: &[u8]) -> Result<PorcelainV2Status, CommandError> {
    let mut branch = PorcelainV2BranchInfo::default();
    let mut entries = Vec::new();
    let mut records = output.split(|byte| *byte == b'\0');

    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if record.starts_with(b"# ") {
            parse_branch_header(record, &mut branch)?;
            continue;
        }
        if record.starts_with(b"! ") {
            continue;
        }
        if let Some(path) = record.strip_prefix(b"? ") {
            if path.is_empty() {
                return Err(unparseable_status_error());
            }
            entries.push(StatusEntry {
                status: "??".to_string(),
                path: String::from_utf8_lossy(path).to_string(),
                old_path: None,
                kind: WorkspaceChangeKind::Untracked,
            });
            continue;
        }
        if record.starts_with(b"1 ") {
            entries.push(parse_ordinary_entry(record)?);
            continue;
        }
        if record.starts_with(b"2 ") {
            let orig_path = records.next().ok_or_else(unparseable_status_error)?;
            entries.push(parse_rename_or_copy_entry(record, orig_path)?);
            continue;
        }
        if record.starts_with(b"u ") {
            entries.push(parse_unmerged_entry(record)?);
            continue;
        }
        return Err(unparseable_status_error());
    }

    Ok(PorcelainV2Status { branch, entries })
}

pub(super) fn has_tracked_changes(entries: &[StatusEntry], branch: &PorcelainV2BranchInfo) -> bool {
    !branch.is_initial()
        && entries
            .iter()
            .any(|entry| entry.kind != WorkspaceChangeKind::Untracked)
}

pub(super) fn resolve_branch_sync_from_v2_with<F>(
    branch: &PorcelainV2BranchInfo,
    count_unpushed: F,
) -> Option<BranchSyncStatus>
where
    F: FnOnce() -> Option<usize>,
{
    let head = branch.head.as_deref()?;
    if head.is_empty() || head == "(detached)" || head == "HEAD" || branch.is_initial() {
        return None;
    }
    if let (Some(upstream), Some((ahead, behind))) = (&branch.upstream, branch.ahead_behind) {
        return Some(BranchSyncStatus {
            upstream: upstream.clone(),
            ahead,
            behind,
        });
    }
    let ahead = count_unpushed()? as u64;
    if ahead == 0 {
        return None;
    }
    Some(BranchSyncStatus {
        upstream: format!("origin/{head}"),
        ahead,
        behind: 0,
    })
}

fn parse_branch_header(
    record: &[u8],
    branch: &mut PorcelainV2BranchInfo,
) -> Result<(), CommandError> {
    if let Some(value) = record.strip_prefix(b"# branch.oid ") {
        branch.oid = Some(parse_non_empty_header_value(value)?);
    } else if let Some(value) = record.strip_prefix(b"# branch.head ") {
        branch.head = Some(parse_non_empty_header_value(value)?);
    } else if let Some(value) = record.strip_prefix(b"# branch.upstream ") {
        branch.upstream = Some(parse_non_empty_header_value(value)?);
    } else if let Some(value) = record.strip_prefix(b"# branch.ab ") {
        branch.ahead_behind = Some(parse_ahead_behind(value)?);
    }
    Ok(())
}

fn parse_non_empty_header_value(value: &[u8]) -> Result<String, CommandError> {
    let text = String::from_utf8_lossy(value).trim().to_string();
    if text.is_empty() {
        return Err(unparseable_status_error());
    }
    Ok(text)
}

fn parse_ahead_behind(value: &[u8]) -> Result<(u64, u64), CommandError> {
    let text = std::str::from_utf8(value).map_err(|_| unparseable_status_error())?;
    let mut parts = text.split_whitespace();
    let ahead = parts
        .next()
        .and_then(|part| part.strip_prefix('+'))
        .and_then(|part| part.parse::<u64>().ok())
        .ok_or_else(unparseable_status_error)?;
    let behind = parts
        .next()
        .and_then(|part| part.strip_prefix('-'))
        .and_then(|part| part.parse::<u64>().ok())
        .ok_or_else(unparseable_status_error)?;
    if parts.next().is_some() {
        return Err(unparseable_status_error());
    }
    Ok((ahead, behind))
}

fn parse_ordinary_entry(record: &[u8]) -> Result<StatusEntry, CommandError> {
    let fields = split_n_fields(record, 9).ok_or_else(unparseable_status_error)?;
    let status = normalize_porcelain_v2_xy(fields[1]).ok_or_else(unparseable_status_error)?;
    let path_bytes = fields[8];
    if path_bytes.is_empty() {
        return Err(unparseable_status_error());
    }
    let kind = change_kind_from_status(&status);
    Ok(StatusEntry {
        status,
        path: String::from_utf8_lossy(path_bytes).to_string(),
        old_path: None,
        kind,
    })
}

fn parse_rename_or_copy_entry(
    record: &[u8],
    orig_path: &[u8],
) -> Result<StatusEntry, CommandError> {
    let fields = split_n_fields(record, 10).ok_or_else(unparseable_status_error)?;
    let status = normalize_porcelain_v2_xy(fields[1]).ok_or_else(unparseable_status_error)?;
    let path_bytes = fields[9];
    if path_bytes.is_empty() || orig_path.is_empty() {
        return Err(unparseable_status_error());
    }
    let kind = change_kind_from_status(&status);
    Ok(StatusEntry {
        status,
        path: String::from_utf8_lossy(path_bytes).to_string(),
        old_path: Some(String::from_utf8_lossy(orig_path).to_string()),
        kind,
    })
}

fn parse_unmerged_entry(record: &[u8]) -> Result<StatusEntry, CommandError> {
    let fields = split_n_fields(record, 11).ok_or_else(unparseable_status_error)?;
    let status = normalize_porcelain_v2_xy(fields[1]).ok_or_else(unparseable_status_error)?;
    let path_bytes = fields[10];
    if path_bytes.is_empty() {
        return Err(unparseable_status_error());
    }
    let kind = change_kind_from_status(&status);
    Ok(StatusEntry {
        status,
        path: String::from_utf8_lossy(path_bytes).to_string(),
        old_path: None,
        kind,
    })
}

fn split_n_fields(record: &[u8], expected: usize) -> Option<Vec<&[u8]>> {
    let mut fields = Vec::with_capacity(expected);
    let mut rest = record;
    for _ in 0..expected.saturating_sub(1) {
        let pos = rest.iter().position(|byte| *byte == b' ')?;
        fields.push(&rest[..pos]);
        rest = &rest[pos + 1..];
    }
    fields.push(rest);
    Some(fields)
}

fn normalize_porcelain_v2_xy(raw: &[u8]) -> Option<String> {
    if raw.len() != 2 {
        return None;
    }
    let x = if raw[0] == b'.' { b' ' } else { raw[0] };
    let y = if raw[1] == b'.' { b' ' } else { raw[1] };
    Some(String::from_utf8_lossy(&[x, y]).to_string())
}
