use std::fs;
use std::path::Path;
use std::process::Stdio;

use super::staging::StagingDirGuard;
use super::{MAX_SKILL_ARCHIVE_BYTES, MAX_SKILL_ARCHIVE_FILES};
use crate::agent::provider_spawn::build_provider_command;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedGitSkillSource {
    pub repo_url: String,
    pub branch: Option<String>,
    pub subpath: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedGitSkillSource {
    pub fallback_name: Option<String>,
}

pub fn parse_git_skill_url(raw_url: &str) -> Result<ParsedGitSkillSource, CommandError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(git_url_invalid("Invalid git repository URL."));
    }

    let (repo_part, tree_rest) = if let Some((left, right)) = trimmed.split_once("/-/tree/") {
        (left, Some(right))
    } else if let Some((left, right)) = trimmed.split_once("/tree/") {
        (left, Some(right))
    } else {
        (trimmed, None)
    };

    validate_repo_url_part(repo_part)?;

    if let Some(rest) = tree_rest {
        let rest_trimmed = rest.trim_matches('/');
        if rest_trimmed.is_empty() {
            return Err(git_url_invalid("Missing branch after /tree/ in git URL."));
        }
        let (branch, subpath) = match rest_trimmed.split_once('/') {
            Some((branch, sub)) => (branch, Some(sub)),
            None => (rest_trimmed, None),
        };
        if branch.is_empty()
            || branch.starts_with('-')
            || branch == ".."
            || branch == "."
            || branch.contains('\\')
        {
            return Err(git_url_invalid("Invalid branch name in git URL."));
        }
        let clean_subpath = match subpath {
            Some(sub) => Some(validate_git_subpath(sub)?),
            None => None,
        };
        return Ok(ParsedGitSkillSource {
            repo_url: repo_part.to_string(),
            branch: Some(branch.to_string()),
            subpath: clean_subpath,
        });
    }

    Ok(ParsedGitSkillSource {
        repo_url: repo_part.to_string(),
        branch: None,
        subpath: None,
    })
}

pub fn fetch_git_skill_to_staging(
    source_url: &str,
    staging_dir: &Path,
) -> Result<FetchedGitSkillSource, CommandError> {
    let parsed = parse_git_skill_url(source_url)?;
    let clone_temp = StagingDirGuard::create_in(&std::env::temp_dir(), "redwhisk-git-skill-")?;

    let mut args = vec!["clone".to_string(), "--depth".to_string(), "1".to_string()];
    if let Some(branch) = &parsed.branch {
        args.push("--branch".to_string());
        args.push(branch.clone());
    }
    args.push("--".to_string());
    args.push(parsed.repo_url.clone());
    args.push(clone_temp.path().to_string_lossy().to_string());

    let mut cmd = build_provider_command("git", &args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.stdin(Stdio::null());

    let output = cmd.output().map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            format!("Failed to execute git clone: {error}"),
        )
        .with_reason("skillGitFetchFailed")
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("git exited with status {}", output.status)
        } else {
            stderr
        };
        return Err(CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            format!("Failed to fetch git skill repository: {detail}"),
        )
        .with_reason("skillGitFetchFailed"));
    }

    let source_root = resolve_clone_subpath(clone_temp.path(), parsed.subpath.as_deref())?;
    let mut file_count = 0usize;
    let mut total_bytes = 0usize;
    copy_safe_tree_to_staging(&source_root, staging_dir, &mut file_count, &mut total_bytes)?;

    let fallback_name = parsed
        .subpath
        .as_deref()
        .and_then(|sub| sub.rsplit('/').next())
        .or_else(|| {
            parsed
                .repo_url
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .map(|seg| seg.trim_end_matches(".git"))
        })
        .filter(|name| !name.is_empty())
        .map(str::to_string);

    Ok(FetchedGitSkillSource { fallback_name })
}

fn validate_repo_url_part(repo_part: &str) -> Result<(), CommandError> {
    if repo_part.is_empty() || repo_part.starts_with('-') {
        return Err(git_url_invalid("Invalid git repository URL."));
    }
    if let Some((scheme, rest)) = repo_part.split_once("://") {
        let lower = scheme.to_ascii_lowercase();
        if !matches!(lower.as_str(), "https" | "http" | "ssh" | "file") || rest.is_empty() {
            return Err(git_url_invalid("Unsupported git URL scheme."));
        }
        return Ok(());
    }
    if let Some((prefix, _)) = repo_part.split_once(':') {
        // Reject git remote helpers like `ext::...` or Windows drive paths unless SCP `user@host:path`
        if !prefix.contains('@') || prefix.contains('/') || repo_part.contains("::") {
            return Err(git_url_invalid("Invalid git repository address."));
        }
    }
    Ok(())
}

fn validate_git_subpath(subpath: &str) -> Result<String, CommandError> {
    if subpath.starts_with('/') || subpath.contains('\\') || subpath.contains('\0') {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Unsafe subpath in git skill URL.",
        )
        .with_reason("skillArchivePathTraversal"));
    }
    let mut parts = Vec::new();
    for segment in subpath.trim_end_matches('/').split('/') {
        if segment.is_empty() || segment == ".." || segment == "." {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Unsafe subpath segment in git skill URL.",
            )
            .with_reason("skillArchivePathTraversal"));
        }
        parts.push(segment);
    }
    if parts.is_empty() {
        return Err(git_url_invalid("Empty subpath in git skill URL."));
    }
    Ok(parts.join("/"))
}

fn resolve_clone_subpath(
    clone_root: &Path,
    subpath: Option<&str>,
) -> Result<std::path::PathBuf, CommandError> {
    let Some(sub) = subpath else {
        return Ok(clone_root.to_path_buf());
    };
    let mut current = clone_root.to_path_buf();
    for segment in sub.split('/') {
        current = current.join(segment);
        let meta = fs::symlink_metadata(&current).map_err(|_| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                format!("Subpath '{sub}' was not found in git repository."),
            )
            .with_reason("skillGitFetchFailed")
        })?;
        if meta.file_type().is_symlink() {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Symlinks are not allowed in skill repositories.",
            )
            .with_reason("skillArchiveSymlinkNotAllowed"));
        }
        if !meta.file_type().is_dir() {
            return Err(CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                format!("Subpath '{sub}' is not a directory."),
            )
            .with_reason("skillGitFetchFailed"));
        }
    }
    Ok(current)
}

fn copy_safe_tree_to_staging(
    source_dir: &Path,
    dest_dir: &Path,
    file_count: &mut usize,
    total_bytes: &mut usize,
) -> Result<(), CommandError> {
    let entries = fs::read_dir(source_dir).map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to inspect cloned skill directory.",
        )
        .with_reason("skillGitFetchFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    for entry in entries {
        let entry = entry.map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to read cloned skill entry.",
            )
            .with_reason("skillGitFetchFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path).map_err(|error| {
            CommandError::new(
                CommandErrorCode::SettingsPersistenceFailed,
                "Failed to read cloned entry metadata.",
            )
            .with_reason("skillGitFetchFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
        if meta.file_type().is_symlink() {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Symlinks are not allowed in skill repositories.",
            )
            .with_reason("skillArchiveSymlinkNotAllowed"));
        }

        let dst_path = dest_dir.join(&name);
        if meta.file_type().is_dir() {
            fs::create_dir_all(&dst_path).map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to create skill staging subdirectory.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })?;
            copy_safe_tree_to_staging(&src_path, &dst_path, file_count, total_bytes)?;
        } else if meta.file_type().is_file() {
            *file_count += 1;
            if *file_count > MAX_SKILL_ARCHIVE_FILES {
                return Err(CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    format!("Repository skill exceeds {MAX_SKILL_ARCHIVE_FILES} file limit."),
                )
                .with_reason("skillArchiveTooLarge"));
            }
            let size = usize::try_from(meta.len()).unwrap_or(usize::MAX);
            *total_bytes = total_bytes.saturating_add(size);
            if *total_bytes > MAX_SKILL_ARCHIVE_BYTES {
                return Err(CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Repository skill exceeds 20 MiB size limit.",
                )
                .with_reason("skillArchiveTooLarge"));
            }
            fs::copy(&src_path, &dst_path).map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to copy skill file into staging.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })?;
        }
    }
    Ok(())
}

fn git_url_invalid(message: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::AgentProfileValidationFailed, message)
        .with_reason("skillGitUrlInvalid")
}
