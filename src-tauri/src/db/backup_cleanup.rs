use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::connection::DATABASE_FILE_NAME;

pub const DEFAULT_MAX_SQLITE_BACKUPS: usize = 5;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct BackupCleanupReport {
    pub kept_groups: usize,
    pub removed_groups: usize,
    pub removed_files: usize,
}

struct BackupGroup {
    base_name: String,
    latest_mtime: SystemTime,
    files: Vec<PathBuf>,
}

fn backup_group_base_name(file_name: &str, prefix: &str) -> Option<String> {
    if !file_name.starts_with(prefix) || file_name.len() == prefix.len() {
        return None;
    }
    let stripped = file_name
        .strip_suffix("-wal")
        .or_else(|| file_name.strip_suffix("-shm"));
    match stripped {
        Some(base) if base.starts_with(prefix) && base.len() > prefix.len() => {
            Some(base.to_string())
        }
        Some(_) => None,
        None => Some(file_name.to_string()),
    }
}

pub fn cleanup_stale_sqlite_backups(data_dir: &Path, max_keep: usize) -> BackupCleanupReport {
    let Ok(entries) = fs::read_dir(data_dir) else {
        return BackupCleanupReport::default();
    };
    let prefix = format!("{DATABASE_FILE_NAME}.bak-");
    let mut grouped: BTreeMap<String, BackupGroup> = BTreeMap::new();

    for entry in entries.flatten() {
        // file_type() does not follow symlinks, skipping both directories and symlinks.
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let os_name = entry.file_name();
        let Some(name) = os_name.to_str() else {
            continue;
        };
        let Some(base_name) = backup_group_base_name(name, &prefix) else {
            continue;
        };
        let path = entry.path();
        let mtime = fs::symlink_metadata(&path)
            .and_then(|meta| meta.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let group = grouped
            .entry(base_name.clone())
            .or_insert_with(|| BackupGroup {
                base_name,
                latest_mtime: mtime,
                files: Vec::new(),
            });
        if mtime > group.latest_mtime {
            group.latest_mtime = mtime;
        }
        group.files.push(path);
    }

    let mut groups: Vec<BackupGroup> = grouped.into_values().collect();
    groups.sort_by(|a, b| {
        b.latest_mtime
            .cmp(&a.latest_mtime)
            .then_with(|| b.base_name.cmp(&a.base_name))
    });

    let kept_groups = groups.len().min(max_keep);
    let mut report = BackupCleanupReport {
        kept_groups,
        removed_groups: 0,
        removed_files: 0,
    };

    for group in groups.into_iter().skip(max_keep) {
        let mut removed_in_group = 0usize;
        for file_path in group.files {
            if fs::remove_file(&file_path).is_ok() {
                removed_in_group += 1;
            }
        }
        if removed_in_group > 0 {
            report.removed_groups += 1;
            report.removed_files += removed_in_group;
        }
    }

    report
}
