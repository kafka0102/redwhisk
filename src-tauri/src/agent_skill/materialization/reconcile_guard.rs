use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::fallback_manifest::{
    is_safe_relative_path, read_manifest, release_session_from_manifests,
    remove_dir_and_empty_parents, worktree_manifest_path, MANIFEST_LOCK,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

static STAGING_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug)]
pub struct WorktreeFallbackReconcileGuard {
    data_dir: PathBuf,
    worktree_path: PathBuf,
    closing_session_ids: Vec<i64>,
    staging_dir: Option<PathBuf>,
    staged_rel_paths: Vec<String>,
    committed: bool,
}

impl WorktreeFallbackReconcileGuard {
    fn noop(data_dir: &Path, worktree_path: &Path, closing_session_ids: &[i64]) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
            worktree_path: worktree_path.to_path_buf(),
            closing_session_ids: closing_session_ids.to_vec(),
            staging_dir: None,
            staged_rel_paths: Vec::new(),
            committed: false,
        }
    }

    pub fn commit(mut self) {
        self.committed = true;
        if let Some(staging_dir) = self.staging_dir.take() {
            cleanup_staging_dir(&self.data_dir, &staging_dir);
        }
        for &sid in &self.closing_session_ids {
            let _ = release_session_from_manifests(&self.data_dir, sid);
        }
    }
}

impl Drop for WorktreeFallbackReconcileGuard {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        if let Some(staging_dir) = self.staging_dir.take() {
            if self.worktree_path.is_dir() {
                restore_staged_paths(&self.worktree_path, &staging_dir, &self.staged_rel_paths);
            }
            cleanup_staging_dir(&self.data_dir, &staging_dir);
        }
    }
}

pub fn prepare_worktree_fallback_reconcile(
    data_dir: &Path,
    worktree_path: &Path,
    closing_session_ids: &[i64],
) -> Result<WorktreeFallbackReconcileGuard, CommandError> {
    if closing_session_ids.is_empty() || !worktree_path.is_dir() {
        return Ok(WorktreeFallbackReconcileGuard::noop(
            data_dir,
            worktree_path,
            closing_session_ids,
        ));
    }

    let _lock = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let manifest_path = worktree_manifest_path(data_dir, worktree_path);
    let manifest = read_manifest(&manifest_path, worktree_path)?;
    let selected: Vec<String> = manifest
        .entries
        .iter()
        .filter(|(rel, session_ids)| {
            session_ids
                .iter()
                .all(|id| closing_session_ids.contains(id))
                && is_safe_relative_path(rel)
                && worktree_path.join(rel).exists()
        })
        .map(|(rel, _)| rel.clone())
        .collect();

    if selected.is_empty() {
        return Ok(WorktreeFallbackReconcileGuard::noop(
            data_dir,
            worktree_path,
            closing_session_ids,
        ));
    }

    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    let staging_dir = data_dir
        .join("runtime")
        .join("reconcile-staging")
        .join(format!("{}-{seq}", std::process::id()));

    let mut staged = Vec::with_capacity(selected.len());
    for rel in selected {
        let src = worktree_path.join(&rel);
        let dst = staging_dir.join(&rel);
        if let Err(err) = move_path(&src, &dst) {
            restore_staged_paths(worktree_path, &staging_dir, &staged);
            cleanup_staging_dir(data_dir, &staging_dir);
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to stage worktree skill directory before reconcile.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string())));
        }
        remove_dir_and_empty_parents(worktree_path, &src);
        staged.push(rel);
    }

    Ok(WorktreeFallbackReconcileGuard {
        data_dir: data_dir.to_path_buf(),
        worktree_path: worktree_path.to_path_buf(),
        closing_session_ids: closing_session_ids.to_vec(),
        staging_dir: Some(staging_dir),
        staged_rel_paths: staged,
        committed: false,
    })
}

fn cleanup_staging_dir(data_dir: &Path, staging_dir: &Path) {
    let _ = fs::remove_dir_all(staging_dir);
    let staging_root = data_dir.join("runtime").join("reconcile-staging");
    if let Ok(mut entries) = fs::read_dir(&staging_root) {
        if entries.next().is_none() {
            let _ = fs::remove_dir(&staging_root);
        }
    }
}

fn restore_staged_paths(worktree_path: &Path, staging_dir: &Path, staged_rel_paths: &[String]) {
    for rel in staged_rel_paths.iter().rev() {
        let staged_src = staging_dir.join(rel);
        let target_dst = worktree_path.join(rel);
        let _ = move_path(&staged_src, &target_dst);
    }
}

fn move_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    move_path_via_copy_and_remove(src, dst)
}

pub(super) fn move_path_via_copy_and_remove(src: &Path, dst: &Path) -> std::io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let meta = fs::symlink_metadata(src)?;
    if meta.file_type().is_dir() {
        copy_dir_recursive(src, dst)?;
        fs::remove_dir_all(src)
    } else {
        fs::copy(src, dst)?;
        fs::remove_file(src)
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let child_src = entry.path();
        let child_dst = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&child_src)?;
        if meta.file_type().is_dir() {
            copy_dir_recursive(&child_src, &child_dst)?;
        } else {
            fs::copy(&child_src, &child_dst)?;
        }
    }
    Ok(())
}
