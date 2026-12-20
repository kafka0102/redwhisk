use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::json;

use super::fallback_manifest::{allocate_and_register_fallback_paths, fallback_skills_rel_dir};
use super::git_excludes::write_merged_excludes_file;
use super::native_discovery::is_natively_discoverable_in_worktree;
use super::{
    session_control_dir, MaterializeSessionSkillsRequest, MaterializedSessionSkills,
    SkillDeliveryReceiptInput, SkillMaterializationSource,
};
use crate::agent_skill::managed::hash::{compute_skill_dir_sha256, sanitize_skill_dir_name};
use crate::local_data_path::user_home_from_data_dir;
use crate::types::agent_profile::AgentType;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::SkillDeliveryMode;

fn start_io_error(message: &str, err: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionStartFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
}

fn ensure_control_dir(control_dir: &Path) -> Result<(), CommandError> {
    fs::create_dir_all(control_dir)
        .map_err(|err| start_io_error("Failed to create session skill control directory.", err))
}

pub(super) fn execute_materialization(
    request: &MaterializeSessionSkillsRequest,
) -> Result<MaterializedSessionSkills, CommandError> {
    let control_dir = session_control_dir(&request.data_dir, request.session_id);

    match request.agent_type {
        AgentType::Claude => {
            ensure_control_dir(&control_dir)?;
            materialize_claude_pointer(&control_dir, &request.skills)
        }
        AgentType::Codex => {
            ensure_control_dir(&control_dir)?;
            materialize_codex_home(
                &request.data_dir,
                &control_dir,
                &request.skills,
                request.base_codex_home.as_deref(),
            )
        }
        _ => materialize_worktree_fallback(request, &control_dir),
    }
}

fn materialize_claude_pointer(
    control_dir: &Path,
    skills: &[SkillMaterializationSource],
) -> Result<MaterializedSessionSkills, CommandError> {
    let plugin_dir = control_dir.join("claude-plugin");
    let manifest_dir = plugin_dir.join(".claude-plugin");
    let skills_root = plugin_dir.join("skills");
    fs::create_dir_all(&manifest_dir)
        .and_then(|_| fs::create_dir_all(&skills_root))
        .map_err(|err| start_io_error("Failed to create Claude pointer plugin directory.", err))?;

    let plugin_manifest = json!({
        "name": "redwhisk-session-skills",
        "version": "0.1.0",
        "description": "RedWhisk session-scoped skills"
    });
    fs::write(
        manifest_dir.join("plugin.json"),
        serde_json::to_vec_pretty(&plugin_manifest).unwrap_or_default(),
    )
    .map_err(|err| start_io_error("Failed to write Claude plugin manifest.", err))?;

    let receipts = copy_skills_into_root(&skills_root, skills, SkillDeliveryMode::PointerCli)?;
    Ok(MaterializedSessionSkills {
        extra_args: vec![
            "--plugin-dir".to_string(),
            plugin_dir.to_string_lossy().to_string(),
        ],
        extra_env: Vec::new(),
        receipts,
    })
}

const CODEX_HOME_CONFIG_FILES: &[&str] = &[
    "config.toml",
    "config.shared.toml",
    "auth.json",
    "models.json",
    "models_cache.json",
    "hooks.json",
    "version.json",
    "installation_id",
    "MODEL_PROFILES.md",
];

const CODEX_HOME_CONFIG_DIRS: &[&str] = &["prompts", "rules", "agents", ".hook-trust"];

/// 仅复制隔离 `CODEX_HOME` 所需的配置/认证/定制项，排除运行态历史与缓存大目录。
pub(crate) fn copy_codex_home_config(
    source: &Path,
    dest: &Path,
    preserve_existing: bool,
) -> io::Result<()> {
    for file_name in CODEX_HOME_CONFIG_FILES {
        let src_path = source.join(file_name);
        let meta = match fs::symlink_metadata(&src_path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let dst_path = dest.join(file_name);
        if preserve_existing && dst_path.exists() {
            continue;
        }
        fs::copy(&src_path, &dst_path)?;
    }

    for dir_name in CODEX_HOME_CONFIG_DIRS {
        let src_path = source.join(dir_name);
        let meta = match fs::symlink_metadata(&src_path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        if !meta.file_type().is_dir() {
            continue;
        }
        let dst_path = dest.join(dir_name);
        fs::create_dir_all(&dst_path)?;
        copy_codex_config_dir(&src_path, &dst_path, preserve_existing)?;
    }

    Ok(())
}

fn copy_codex_config_dir(source: &Path, dest: &Path, preserve_existing: bool) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let dst_path = dest.join(&name);
        if meta.file_type().is_dir() {
            fs::create_dir_all(&dst_path)?;
            copy_codex_config_dir(&src_path, &dst_path, preserve_existing)?;
        } else if meta.file_type().is_file() && !(preserve_existing && dst_path.exists()) {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

fn materialize_codex_home(
    data_dir: &Path,
    control_dir: &Path,
    skills: &[SkillMaterializationSource],
    base_codex_home_override: Option<&Path>,
) -> Result<MaterializedSessionSkills, CommandError> {
    let codex_home = control_dir.join("codex-home");
    fs::create_dir_all(&codex_home)
        .map_err(|err| start_io_error("Failed to create session CODEX_HOME directory.", err))?;

    let resolved_base = match base_codex_home_override {
        Some(path) => Some(path.to_path_buf()),
        None => std::env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| user_home_from_data_dir(data_dir).map(|home| home.join(".codex"))),
    };

    if let Some(base_dir) = resolved_base.as_deref().filter(|dir| dir.is_dir()) {
        copy_codex_home_config(base_dir, &codex_home, false)
            .map_err(|err| start_io_error("Failed to copy base CODEX_HOME config.", err))?;
    }

    let skills_root = codex_home.join("skills");
    fs::create_dir_all(&skills_root).map_err(|err| {
        start_io_error("Failed to create session CODEX_HOME skills directory.", err)
    })?;

    let receipts = copy_skills_into_root(&skills_root, skills, SkillDeliveryMode::CodexHome)?;
    Ok(MaterializedSessionSkills {
        extra_args: Vec::new(),
        extra_env: vec![(
            "CODEX_HOME".to_string(),
            codex_home.to_string_lossy().to_string(),
        )],
        receipts,
    })
}

fn materialize_worktree_fallback(
    request: &MaterializeSessionSkillsRequest,
    control_dir: &Path,
) -> Result<MaterializedSessionSkills, CommandError> {
    let worktree_path = request.worktree_path.as_deref().ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Worktree path is required for fallback skill materialization.",
        )
    })?;
    let rel_dir = fallback_skills_rel_dir(&request.agent_type).ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Agent type does not use worktree fallback materialization.",
        )
    })?;

    let pending_skills: Vec<&SkillMaterializationSource> = request
        .skills
        .iter()
        .filter(|skill| {
            !is_natively_discoverable_in_worktree(
                &request.data_dir,
                worktree_path,
                &request.agent_type,
                skill,
            )
        })
        .collect();
    if pending_skills.is_empty() {
        return Ok(MaterializedSessionSkills::default());
    }
    ensure_control_dir(control_dir)?;

    let skill_names: Vec<String> = pending_skills
        .iter()
        .map(|s| s.skill_name.clone())
        .collect();
    let allocation = allocate_and_register_fallback_paths(
        &request.data_dir,
        worktree_path,
        request.session_id,
        rel_dir,
        &skill_names,
    )?;

    let mut receipts = Vec::with_capacity(pending_skills.len());
    for (skill, rel_path) in pending_skills
        .iter()
        .zip(allocation.chosen_rel_paths.iter())
    {
        let dest_dir = worktree_path.join(rel_path);
        fs::create_dir_all(&dest_dir).map_err(|err| {
            start_io_error("Failed to create worktree skill target directory.", err)
        })?;
        copy_tree_excluding_root_dirs(&skill.source_dir, &dest_dir, &[], true)?;
        receipts.push(verify_and_build_receipt(
            skill,
            &dest_dir,
            SkillDeliveryMode::WorktreeNativeFallback,
        )?);
    }

    let excludes_path = control_dir.join("git-excludes");
    write_merged_excludes_file(
        &excludes_path,
        &request.data_dir,
        &allocation.all_active_rel_paths,
    )?;

    Ok(MaterializedSessionSkills {
        extra_args: Vec::new(),
        extra_env: vec![
            ("GIT_CONFIG_COUNT".to_string(), "1".to_string()),
            (
                "GIT_CONFIG_KEY_0".to_string(),
                "core.excludesFile".to_string(),
            ),
            (
                "GIT_CONFIG_VALUE_0".to_string(),
                excludes_path.to_string_lossy().to_string(),
            ),
        ],
        receipts,
    })
}

fn copy_skills_into_root(
    skills_root: &Path,
    skills: &[SkillMaterializationSource],
    delivery_mode: SkillDeliveryMode,
) -> Result<Vec<SkillDeliveryReceiptInput>, CommandError> {
    let mut used = HashSet::new();
    let mut receipts = Vec::with_capacity(skills.len());
    for skill in skills {
        let base = sanitize_skill_dir_name(&skill.skill_name);
        let mut dir_name = base.clone();
        let mut idx = 2usize;
        while used.contains(&dir_name) || skills_root.join(&dir_name).exists() {
            dir_name = format!("{base}-{idx}");
            idx += 1;
        }
        used.insert(dir_name.clone());
        let dest_dir = skills_root.join(&dir_name);
        fs::create_dir_all(&dest_dir)
            .map_err(|err| start_io_error("Failed to create target skill directory.", err))?;
        copy_tree_excluding_root_dirs(&skill.source_dir, &dest_dir, &[], true)?;
        receipts.push(verify_and_build_receipt(skill, &dest_dir, delivery_mode)?);
    }
    Ok(receipts)
}

fn copy_tree_excluding_root_dirs(
    source: &Path,
    dest: &Path,
    skip_root_names: &[&str],
    reject_symlinks: bool,
) -> Result<(), CommandError> {
    let entries = fs::read_dir(source).map_err(|err| {
        start_io_error(
            "Failed to read source directory during skill materialization.",
            err,
        )
    })?;

    for entry in entries {
        let entry = entry.map_err(|err| {
            start_io_error(
                "Failed to iterate source directory during skill materialization.",
                err,
            )
        })?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name == ".git"
            || skip_root_names
                .iter()
                .any(|skip| *skip == name_str.as_ref())
        {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path).map_err(|err| {
            start_io_error(
                "Failed to inspect source entry during skill materialization.",
                err,
            )
        })?;
        if meta.file_type().is_symlink() {
            if reject_symlinks {
                return Err(CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Symlinks are not allowed inside materialized skills.",
                )
                .with_reason("skillArchiveSymlinkNotAllowed"));
            }
            continue;
        }
        let dst_path = dest.join(&name);
        if meta.file_type().is_dir() {
            fs::create_dir_all(&dst_path).map_err(|err| {
                start_io_error(
                    "Failed to create subdirectory during skill materialization.",
                    err,
                )
            })?;
            copy_tree_excluding_root_dirs(&src_path, &dst_path, &[], reject_symlinks)?;
        } else if meta.file_type().is_file() {
            fs::copy(&src_path, &dst_path).map_err(|err| {
                start_io_error("Failed to copy file during skill materialization.", err)
            })?;
        }
    }
    Ok(())
}

fn verify_and_build_receipt(
    skill: &SkillMaterializationSource,
    dest_dir: &Path,
    delivery_mode: SkillDeliveryMode,
) -> Result<SkillDeliveryReceiptInput, CommandError> {
    let skill_md = dest_dir.join("SKILL.md");
    let meta = fs::symlink_metadata(&skill_md).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Materialized SKILL.md is missing.",
        )
        .with_reason("skillContentReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;
    if !meta.file_type().is_file() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Materialized SKILL.md is not a regular file.",
        )
        .with_reason("skillContentReadFailed"));
    }
    let _ = fs::read(&skill_md).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Materialized SKILL.md is not readable.",
        )
        .with_reason("skillContentReadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;

    let byte_size = compute_dir_byte_size(dest_dir)?;
    let content_sha256 = compute_skill_dir_sha256(dest_dir)?;
    Ok(SkillDeliveryReceiptInput {
        skill_id: skill.skill_id,
        source_kind: skill.source_kind,
        skill_name: skill.skill_name.clone(),
        delivery_mode,
        materialized_path: Some(dest_dir.to_string_lossy().to_string()),
        byte_size,
        content_sha256,
        verified: true,
    })
}

fn compute_dir_byte_size(dir: &Path) -> Result<i64, CommandError> {
    let mut total: u64 = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = fs::read_dir(&current)
            .map_err(|err| start_io_error("Failed to measure materialized skill size.", err))?;
        for entry in entries {
            let entry = entry
                .map_err(|err| start_io_error("Failed to read materialized skill entry.", err))?;
            let meta = fs::symlink_metadata(entry.path())
                .map_err(|err| start_io_error("Failed to stat materialized skill entry.", err))?;
            if meta.file_type().is_dir() {
                stack.push(entry.path());
            } else if meta.file_type().is_file() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    Ok(i64::try_from(total).unwrap_or(i64::MAX))
}
