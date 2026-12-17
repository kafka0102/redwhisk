use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::git_excludes::{
    register_worktree_excludes, resolve_git_common_dir, sync_git_info_exclude,
    unregister_worktree_excludes, write_bytes_atomic, write_merged_excludes_file,
};
use crate::agent_skill::managed::hash::sanitize_skill_dir_name;
use crate::types::agent_profile::AgentType;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(super) static MANIFEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMaterializationManifest {
    pub worktree_path: String,
    #[serde(default)]
    pub git_common_dir: Option<String>,
    pub entries: BTreeMap<String, Vec<i64>>,
}

#[derive(Debug, Clone)]
pub struct FallbackAllocation {
    pub chosen_rel_paths: Vec<String>,
    pub all_active_rel_paths: Vec<String>,
}

pub fn fallback_skills_rel_dir(agent_type: &AgentType) -> Option<&'static str> {
    match agent_type {
        AgentType::OpenCode => Some(".opencode/skills"),
        AgentType::Grok => Some(".grok/skills"),
        AgentType::Antigravity => Some(".agent/skills"),
        AgentType::DeepSeek => Some(".agents/skills"),
        AgentType::Claude | AgentType::Codex => None,
    }
}

pub fn worktree_manifests_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("runtime").join("worktree-materializations")
}

pub(super) fn canonical_or_raw_path(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn worktree_hash(worktree_path: &Path) -> String {
    let canonical = canonical_or_raw_path(worktree_path);
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string_lossy().as_bytes());
    hex::encode(hasher.finalize())
}

pub(super) fn worktree_manifest_path(data_dir: &Path, worktree_path: &Path) -> PathBuf {
    worktree_manifests_dir(data_dir).join(format!("{}.json", worktree_hash(worktree_path)))
}

pub(super) fn worktree_excludes_path(data_dir: &Path, worktree_path: &Path) -> PathBuf {
    worktree_manifests_dir(data_dir).join(format!("{}.excludes", worktree_hash(worktree_path)))
}

pub(super) fn read_manifest(
    path: &Path,
    worktree_path: &Path,
) -> Result<WorktreeMaterializationManifest, CommandError> {
    if !path.is_file() {
        return Ok(WorktreeMaterializationManifest {
            worktree_path: canonical_or_raw_path(worktree_path)
                .to_string_lossy()
                .to_string(),
            git_common_dir: None,
            entries: BTreeMap::new(),
        });
    }
    let raw = fs::read_to_string(path).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to read worktree skill materialization manifest.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;
    serde_json::from_str(&raw).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to parse worktree skill materialization manifest.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })
}

fn write_manifest_atomic(
    path: &Path,
    manifest: &WorktreeMaterializationManifest,
) -> Result<(), CommandError> {
    let payload = serde_json::to_vec_pretty(manifest).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to serialize worktree manifest.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;
    write_bytes_atomic(
        path,
        &payload,
        CommandErrorCode::AgentSessionStartFailed,
        "worktree manifest",
    )
}

pub(super) fn is_safe_relative_path(rel: &str) -> bool {
    let path = Path::new(rel);
    !rel.trim().is_empty()
        && !path.is_absolute()
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
}

pub(super) fn remove_dir_and_empty_parents(worktree_root: &Path, target: &Path) {
    if target.exists() {
        let _ = fs::remove_dir_all(target);
    }
    let mut cursor = target.parent();
    while let Some(parent) = cursor {
        if parent == worktree_root || !parent.starts_with(worktree_root) {
            break;
        }
        match fs::read_dir(parent) {
            Ok(mut entries) => {
                if entries.next().is_none() && fs::remove_dir(parent).is_ok() {
                    cursor = parent.parent();
                    continue;
                }
                break;
            }
            Err(_) => break,
        }
    }
}

fn effective_git_common_dir(manifest: &WorktreeMaterializationManifest) -> Option<PathBuf> {
    manifest
        .git_common_dir
        .as_deref()
        .filter(|value| !value.is_empty())
        .map(|value| canonical_or_raw_path(Path::new(value)))
        .or_else(|| resolve_git_common_dir(Path::new(&manifest.worktree_path)))
}

fn read_manifest_entries_strict(
    data_dir: &Path,
) -> Result<Vec<(PathBuf, WorktreeMaterializationManifest)>, CommandError> {
    let dir = worktree_manifests_dir(data_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&dir).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to scan worktree materialization manifests.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;
    let mut result = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<WorktreeMaterializationManifest>(&raw) else {
            continue;
        };
        result.push((path, manifest));
    }
    Ok(result)
}

fn sync_common_dir_info_exclude_locked(data_dir: &Path, common_dir: &Path) {
    let target_common_dir = canonical_or_raw_path(common_dir);
    let mut active_union = BTreeSet::new();
    if let Ok(manifests) = read_manifest_entries_strict(data_dir) {
        for (_, manifest) in manifests {
            if effective_git_common_dir(&manifest).as_ref() == Some(&target_common_dir) {
                active_union.extend(manifest.entries.keys().cloned());
            }
        }
    }
    sync_git_info_exclude(&target_common_dir, &active_union);
}

fn remove_manifest_and_excludes(json_path: &Path, data_dir: &Path, worktree_root: &Path) {
    let _ = fs::remove_file(json_path);
    let _ = fs::remove_file(json_path.with_extension("excludes"));
    let _ = fs::remove_file(worktree_excludes_path(data_dir, worktree_root));
    unregister_worktree_excludes(worktree_root);
}

pub fn allocate_and_register_fallback_paths(
    data_dir: &Path,
    worktree_path: &Path,
    session_id: i64,
    rel_dir: &str,
    skill_names: &[String],
) -> Result<FallbackAllocation, CommandError> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let manifest_path = worktree_manifest_path(data_dir, worktree_path);
    let mut manifest = read_manifest(&manifest_path, worktree_path)?;
    if manifest.git_common_dir.is_none() {
        manifest.git_common_dir =
            resolve_git_common_dir(worktree_path).map(|p| p.to_string_lossy().to_string());
    }
    let mut claimed_here = HashSet::new();
    let mut chosen_rel_paths = Vec::with_capacity(skill_names.len());

    for raw_name in skill_names {
        let base_name = sanitize_skill_dir_name(raw_name);
        let default_rel = format!("{rel_dir}/{base_name}");
        let mut candidate = default_rel.clone();
        let needs_rename = claimed_here.contains(&candidate)
            || (!manifest.entries.contains_key(&candidate)
                && worktree_path.join(&candidate).exists());
        if needs_rename {
            let mut counter = 1usize;
            loop {
                let suffix = if counter == 1 {
                    format!("{base_name}-rw-{session_id}")
                } else {
                    format!("{base_name}-rw-{session_id}-{counter}")
                };
                let next = format!("{rel_dir}/{suffix}");
                let collision = claimed_here.contains(&next)
                    || (!manifest.entries.contains_key(&next)
                        && worktree_path.join(&next).exists());
                if !collision {
                    candidate = next;
                    break;
                }
                counter += 1;
            }
        }
        claimed_here.insert(candidate.clone());
        let sessions = manifest.entries.entry(candidate.clone()).or_default();
        if !sessions.contains(&session_id) {
            sessions.push(session_id);
        }
        chosen_rel_paths.push(candidate);
    }

    write_manifest_atomic(&manifest_path, &manifest)?;
    let all_active_rel_paths: Vec<String> = manifest.entries.keys().cloned().collect();
    let excludes_path = worktree_excludes_path(data_dir, worktree_path);
    write_merged_excludes_file(&excludes_path, data_dir, &all_active_rel_paths)?;
    register_worktree_excludes(worktree_path, &excludes_path);
    if let Some(common_dir) = effective_git_common_dir(&manifest) {
        sync_common_dir_info_exclude_locked(data_dir, &common_dir);
    }

    Ok(FallbackAllocation {
        chosen_rel_paths,
        all_active_rel_paths,
    })
}

pub fn release_session_from_manifests(
    data_dir: &Path,
    session_id: i64,
) -> Result<(), CommandError> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let manifests = read_manifest_entries_strict(data_dir)?;
    let mut affected_common_dirs = BTreeSet::new();

    for (path, mut manifest) in manifests {
        let mut changed = false;
        let mut unreferenced = Vec::new();
        for (rel_path, session_ids) in &mut manifest.entries {
            let before = session_ids.len();
            session_ids.retain(|&id| id != session_id);
            if session_ids.len() != before {
                changed = true;
            }
            if session_ids.is_empty() {
                unreferenced.push(rel_path.clone());
            }
        }
        if !changed {
            continue;
        }
        if let Some(common_dir) = effective_git_common_dir(&manifest) {
            affected_common_dirs.insert(common_dir);
        }
        let worktree_root = PathBuf::from(&manifest.worktree_path);
        for rel_path in unreferenced {
            manifest.entries.remove(&rel_path);
            if is_safe_relative_path(&rel_path) {
                let target = worktree_root.join(&rel_path);
                remove_dir_and_empty_parents(&worktree_root, &target);
            }
        }
        if manifest.entries.is_empty() {
            remove_manifest_and_excludes(&path, data_dir, &worktree_root);
        } else {
            write_manifest_atomic(&path, &manifest)?;
            let remaining: Vec<String> = manifest.entries.keys().cloned().collect();
            let excludes_path = worktree_excludes_path(data_dir, &worktree_root);
            write_merged_excludes_file(&excludes_path, data_dir, &remaining)?;
            register_worktree_excludes(&worktree_root, &excludes_path);
        }
    }

    for common_dir in affected_common_dirs {
        sync_common_dir_info_exclude_locked(data_dir, &common_dir);
    }
    Ok(())
}

pub(super) fn hydrate_worktree_manifests(data_dir: &Path) {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(manifests) = read_manifest_entries_strict(data_dir) else {
        return;
    };
    let mut affected_common_dirs = BTreeSet::new();

    for (json_path, mut manifest) in manifests {
        let wt_path = PathBuf::from(&manifest.worktree_path);
        let common_dir = effective_git_common_dir(&manifest);
        if let Some(ref cd) = common_dir {
            affected_common_dirs.insert(cd.clone());
        }

        if !wt_path.is_dir() || manifest.entries.is_empty() {
            remove_manifest_and_excludes(&json_path, data_dir, &wt_path);
            continue;
        }

        if manifest.git_common_dir.is_none() {
            if let Some(ref cd) = common_dir {
                manifest.git_common_dir = Some(cd.to_string_lossy().to_string());
                let _ = write_manifest_atomic(&json_path, &manifest);
            }
        }

        let active_rel_paths: Vec<String> = manifest.entries.keys().cloned().collect();
        let excludes_path = worktree_excludes_path(data_dir, &wt_path);
        match write_merged_excludes_file(&excludes_path, data_dir, &active_rel_paths) {
            Ok(()) => register_worktree_excludes(&wt_path, &excludes_path),
            Err(err) => {
                crate::logging::info_kv(
                    "hydrate_worktree_manifests",
                    "Failed to rebuild worktree excludes; degrading gracefully.",
                    &[
                        ("path", &excludes_path.to_string_lossy()),
                        ("error", &err.message),
                    ],
                );
            }
        }
    }

    for common_dir in affected_common_dirs {
        sync_common_dir_info_exclude_locked(data_dir, &common_dir);
    }
}
