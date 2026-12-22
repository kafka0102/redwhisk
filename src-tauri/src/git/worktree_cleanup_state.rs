use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

static ACTIVE_WORKTREE_CLEANUPS: LazyLock<Mutex<HashMap<PathBuf, usize>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn normalize_path(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

pub struct WorktreeCleanupGuard {
    key: PathBuf,
}

impl Drop for WorktreeCleanupGuard {
    fn drop(&mut self) {
        let mut active = ACTIVE_WORKTREE_CLEANUPS
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(count) = active.get_mut(&self.key) {
            if *count <= 1 {
                active.remove(&self.key);
            } else {
                *count -= 1;
            }
        }
    }
}

pub fn begin_worktree_cleanup(path: impl AsRef<Path>) -> WorktreeCleanupGuard {
    let key = normalize_path(path.as_ref());
    let mut active = ACTIVE_WORKTREE_CLEANUPS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    *active.entry(key.clone()).or_insert(0) += 1;
    WorktreeCleanupGuard { key }
}

pub fn is_worktree_cleaning(path: impl AsRef<Path>) -> bool {
    let key = normalize_path(path.as_ref());
    let active = ACTIVE_WORKTREE_CLEANUPS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    active.contains_key(&key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn begin_and_drop_toggles_cleaning_state() {
        let temp = tempdir().expect("tempdir");
        let worktree = temp.path().join("wt-toggle");
        fs::create_dir_all(&worktree).expect("create worktree dir");

        assert!(!is_worktree_cleaning(&worktree));
        {
            let _guard = begin_worktree_cleanup(&worktree);
            assert!(is_worktree_cleaning(&worktree));
        }
        assert!(!is_worktree_cleaning(&worktree));
    }

    #[test]
    fn overlapping_guards_use_reference_count() {
        let temp = tempdir().expect("tempdir");
        let worktree = temp.path().join("wt-overlap");
        fs::create_dir_all(&worktree).expect("create worktree dir");

        let guard1 = begin_worktree_cleanup(&worktree);
        let guard2 = begin_worktree_cleanup(&worktree);
        assert!(is_worktree_cleaning(&worktree));

        drop(guard1);
        assert!(is_worktree_cleaning(&worktree));

        drop(guard2);
        assert!(!is_worktree_cleaning(&worktree));
    }

    #[test]
    fn matches_non_canonical_and_canonical_paths_and_unrelated_is_false() {
        let temp = tempdir().expect("tempdir");
        let real_dir = temp.path().join("real-wt");
        let other_dir = temp.path().join("other-wt");
        let link_dir = temp.path().join("link-wt");
        fs::create_dir_all(&real_dir).expect("create real dir");
        fs::create_dir_all(&other_dir).expect("create other dir");

        #[cfg(unix)]
        std::os::unix::fs::symlink(&real_dir, &link_dir).expect("create symlink");
        #[cfg(not(unix))]
        let link_dir = real_dir.clone();

        let canonical_real = real_dir.canonicalize().expect("canonical real");
        let guard = begin_worktree_cleanup(&link_dir);
        assert!(is_worktree_cleaning(&real_dir));
        assert!(is_worktree_cleaning(&canonical_real));
        assert!(is_worktree_cleaning(&link_dir));
        assert!(!is_worktree_cleaning(&other_dir));

        drop(guard);
        assert!(!is_worktree_cleaning(&canonical_real));
    }

    #[test]
    fn stays_matched_after_directory_removed_until_guard_dropped() {
        let temp = tempdir().expect("tempdir");
        let worktree = temp.path().join("wt-removed");
        fs::create_dir_all(&worktree).expect("create worktree dir");
        let canonical = worktree.canonicalize().expect("canonical path");

        let guard = begin_worktree_cleanup(&worktree);
        fs::remove_dir_all(&worktree).expect("remove worktree dir");
        assert!(is_worktree_cleaning(&canonical));

        drop(guard);
        assert!(!is_worktree_cleaning(&canonical));
    }
}
