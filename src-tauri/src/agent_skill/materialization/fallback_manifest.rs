use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::agent_skill::managed::hash::sanitize_skill_dir_name;
use crate::types::agent_profile::AgentType;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

static MANIFEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMaterializationManifest {
    pub worktree_path: String,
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

fn canonical_or_raw_path(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn worktree_manifest_path(data_dir: &Path, worktree_path: &Path) -> PathBuf {
    let canonical = canonical_or_raw_path(worktree_path);
    let mut hasher = Sha256::new();
    hasher.update(canonical.to_string_lossy().as_bytes());
    let hash = hex::encode(hasher.finalize());
    worktree_manifests_dir(data_dir).join(format!("{hash}.json"))
}

fn read_manifest(
    path: &Path,
    worktree_path: &Path,
) -> Result<WorktreeMaterializationManifest, CommandError> {
    if !path.is_file() {
        return Ok(WorktreeMaterializationManifest {
            worktree_path: canonical_or_raw_path(worktree_path)
                .to_string_lossy()
                .to_string(),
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
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            CommandError::new(
                CommandErrorCode::AgentSessionStartFailed,
                "Failed to create worktree manifest directory.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
        })?;
    }
    let payload = serde_json::to_vec_pretty(manifest).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to serialize worktree manifest.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;
    let tmp = path.with_extension(format!("json.tmp-{}", std::process::id()));
    {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|err| {
                CommandError::new(
                    CommandErrorCode::AgentSessionStartFailed,
                    "Failed to create temporary worktree manifest.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
            })?;
        file.write_all(&payload)
            .and_then(|_| file.sync_all())
            .map_err(|err| {
                CommandError::new(
                    CommandErrorCode::AgentSessionStartFailed,
                    "Failed to write temporary worktree manifest.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
            })?;
    }
    fs::rename(&tmp, path).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        CommandError::new(
            CommandErrorCode::AgentSessionStartFailed,
            "Failed to commit worktree manifest.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })
}

fn is_safe_relative_path(rel: &str) -> bool {
    let path = Path::new(rel);
    !rel.trim().is_empty()
        && !path.is_absolute()
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
}

fn remove_dir_and_empty_parents(worktree_root: &Path, target: &Path) {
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
    let all_active_rel_paths = manifest.entries.keys().cloned().collect();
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
    let dir = worktree_manifests_dir(data_dir);
    if !dir.is_dir() {
        return Ok(());
    }
    let entries = fs::read_dir(&dir).map_err(|err| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to scan worktree materialization manifests.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    })?;

    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(mut manifest) = serde_json::from_str::<WorktreeMaterializationManifest>(&raw) else {
            continue;
        };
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
        let worktree_root = PathBuf::from(&manifest.worktree_path);
        for rel_path in unreferenced {
            manifest.entries.remove(&rel_path);
            if is_safe_relative_path(&rel_path) {
                let target = worktree_root.join(&rel_path);
                remove_dir_and_empty_parents(&worktree_root, &target);
            }
        }
        if manifest.entries.is_empty() {
            let _ = fs::remove_file(&path);
        } else {
            write_manifest_atomic(&path, &manifest)?;
        }
    }
    Ok(())
}
