use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::agent_skill::scanner::frontmatter::parse_skill_frontmatter;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedSkillMetadata {
    pub name: String,
    pub summary: String,
    pub raw_content: String,
}

pub fn managed_skills_root(data_dir: &Path) -> PathBuf {
    data_dir.join("skills")
}

pub fn sanitize_skill_dir_name(raw: &str) -> String {
    let mut sanitized = String::with_capacity(raw.len());
    let mut prev_dash = false;

    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            sanitized.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !sanitized.is_empty() {
            sanitized.push('-');
            prev_dash = true;
        }
    }

    while sanitized.ends_with('-') {
        sanitized.pop();
    }

    if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        "skill".to_string()
    } else {
        sanitized
    }
}

pub fn validate_skill_root(dir: &Path) -> Result<ValidatedSkillMetadata, CommandError> {
    let fallback = dir
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.starts_with(".staging"))
        .unwrap_or("skill");
    validate_skill_root_with_fallback(dir, fallback)
}

pub fn validate_skill_root_with_fallback(
    dir: &Path,
    fallback_name: &str,
) -> Result<ValidatedSkillMetadata, CommandError> {
    let skill_md = dir.join("SKILL.md");
    let metadata = match fs::symlink_metadata(&skill_md) {
        Ok(meta) if meta.file_type().is_file() => meta,
        _ => {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Skill archive is missing SKILL.md at root.",
            )
            .with_reason("skillArchiveMissingSkillMd"));
        }
    };
    let _ = metadata;

    let raw_content = fs::read_to_string(&skill_md).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to read SKILL.md content.",
        )
        .with_reason("skillContentReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    let fallback = if fallback_name.trim().is_empty() {
        "skill"
    } else {
        fallback_name.trim()
    };
    let parsed = parse_skill_frontmatter(&raw_content, fallback);
    let name = if parsed.name.trim().is_empty() {
        fallback.to_string()
    } else {
        parsed.name.trim().to_string()
    };
    let summary = parsed.description.unwrap_or_default();

    Ok(ValidatedSkillMetadata {
        name,
        summary,
        raw_content,
    })
}

pub fn compute_skill_dir_sha256(dir: &Path) -> Result<String, CommandError> {
    let mut files = Vec::new();
    collect_regular_files(dir, dir, &mut files)?;
    files.sort_by(|left, right| left.0.cmp(&right.0));

    let mut hasher = Sha256::new();
    for (rel_path, full_path) in files {
        let bytes = fs::read(&full_path).map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to read managed skill file for hashing.",
            )
            .with_reason("skillContentReadFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        hasher.update(rel_path.as_bytes());
        hasher.update([0u8]);
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(&bytes);
    }

    Ok(hex::encode(hasher.finalize()))
}

pub fn is_path_strictly_inside_root(target: &Path, root: &Path) -> bool {
    let Ok(canon_root) = root.canonicalize() else {
        return false;
    };
    let Ok(canon_target) = target.canonicalize() else {
        return false;
    };
    canon_target.starts_with(&canon_root) && canon_target != canon_root
}

fn collect_regular_files(
    root: &Path,
    current: &Path,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), CommandError> {
    let entries = fs::read_dir(current).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to inspect skill directory.",
        )
        .with_reason("skillContentReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    for entry in entries {
        let entry = entry.map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to read skill directory entry.",
            )
            .with_reason("skillContentReadFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        let file_name = entry.file_name();
        if file_name == ".git" {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to inspect skill file metadata.",
            )
            .with_reason("skillContentReadFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        if meta.file_type().is_symlink() {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Symlinks are not allowed inside managed skills.",
            )
            .with_reason("skillArchiveSymlinkNotAllowed"));
        }
        if meta.file_type().is_dir() {
            collect_regular_files(root, &path, out)?;
        } else if meta.file_type().is_file() {
            let rel = path.strip_prefix(root).map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to compute relative skill file path.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })?;
            let rel_posix = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push((rel_posix, path));
        }
    }

    Ok(())
}
