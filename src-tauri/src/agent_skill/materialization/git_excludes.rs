use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{OnceLock, RwLock};

use super::fallback_manifest::{canonical_or_raw_path, hydrate_worktree_manifests};
use crate::local_data_path::user_home_from_data_dir;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

const INFO_EXCLUDE_START: &str = "# >>> redwhisk-skill-materialization >>>";
const INFO_EXCLUDE_END: &str = "# <<< redwhisk-skill-materialization <<<";
const SESSION_EXCLUDES_HEADER: &str = "# redwhisk-session-skill-excludes";

static ACTIVE_WORKTREE_EXCLUDES: OnceLock<RwLock<HashMap<PathBuf, PathBuf>>> = OnceLock::new();
static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(0);

fn active_excludes_map() -> &'static RwLock<HashMap<PathBuf, PathBuf>> {
    ACTIVE_WORKTREE_EXCLUDES.get_or_init(|| RwLock::new(HashMap::new()))
}

pub(super) fn write_bytes_atomic(
    path: &Path,
    payload: &[u8],
    error_code: CommandErrorCode,
    context: &str,
) -> Result<(), CommandError> {
    let io_err = |action: &str, err: std::io::Error| {
        CommandError::new(error_code.clone(), format!("Failed to {action} {context}."))
            .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string()))
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| io_err("create directory for", err))?;
    }
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let tmp = path.with_file_name(format!(".{file_name}.tmp-{}-{seq}", std::process::id()));
    {
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|err| io_err("create temporary", err))?;
        file.write_all(payload)
            .and_then(|_| file.sync_all())
            .map_err(|err| io_err("write temporary", err))?;
    }
    fs::rename(&tmp, path).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        io_err("commit", err)
    })
}

/// 解析 worktree 共享的 `$GIT_COMMON_DIR`；必须绕过 `crate::git::command::run_git` 防锁重入。
pub(super) fn resolve_git_common_dir(worktree_path: &Path) -> Option<PathBuf> {
    if !worktree_path.is_dir() {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .current_dir(worktree_path);
    crate::git::command::apply_interactive_path(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8(output.stdout).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(canonical_or_raw_path(Path::new(trimmed)))
    }
}

fn strip_managed_info_exclude_block(content: &str) -> (String, bool) {
    let mut kept = String::with_capacity(content.len());
    let mut in_block = false;
    let mut had_block = false;
    for line in content.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == INFO_EXCLUDE_START {
            in_block = true;
            had_block = true;
            continue;
        }
        if trimmed == INFO_EXCLUDE_END && in_block {
            in_block = false;
            continue;
        }
        if !in_block {
            kept.push_str(line);
        }
    }
    (kept, had_block)
}

/// 维护 `<git_common_dir>/info/exclude` 托管块；I/O 失败仅写日志降级，不阻断启动或回滚。
pub(super) fn sync_git_info_exclude(git_common_dir: &Path, active_rel_paths: &BTreeSet<String>) {
    let exclude_path = git_common_dir.join("info").join("exclude");
    let (existed, existing) = match fs::read_to_string(&exclude_path) {
        Ok(text) => (true, text),
        Err(err) if err.kind() == ErrorKind::NotFound => (false, String::new()),
        Err(err) => {
            crate::logging::info_kv(
                "sync_git_info_exclude",
                "Failed to read git info/exclude; degrading gracefully.",
                &[
                    ("path", &exclude_path.to_string_lossy()),
                    ("error", &err.to_string()),
                ],
            );
            return;
        }
    };

    let (stripped, had_block) = strip_managed_info_exclude_block(&existing);
    let next = if active_rel_paths.is_empty() {
        if !existed || !had_block {
            return;
        }
        stripped
    } else {
        let mut out = stripped;
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(INFO_EXCLUDE_START);
        out.push('\n');
        for rel in active_rel_paths {
            let clean = rel.trim_start_matches('/');
            if !clean.is_empty() {
                out.push('/');
                out.push_str(clean);
                out.push('\n');
            }
        }
        out.push_str(INFO_EXCLUDE_END);
        out.push('\n');
        if out == existing {
            return;
        }
        out
    };

    if let Err(err) = write_bytes_atomic(
        &exclude_path,
        next.as_bytes(),
        CommandErrorCode::AgentSessionPersistenceFailed,
        "git info/exclude",
    ) {
        crate::logging::info_kv(
            "sync_git_info_exclude",
            "Failed to write git info/exclude; degrading gracefully.",
            &[
                ("path", &exclude_path.to_string_lossy()),
                ("error", &err.message),
            ],
        );
    }
}

fn home_matches_process_env(home_dir: &Path) -> bool {
    let Some(env_home) = std::env::var_os("HOME").filter(|value| !value.is_empty()) else {
        return false;
    };
    canonical_or_raw_path(home_dir) == canonical_or_raw_path(Path::new(&env_home))
}

fn query_git_global_excludes_file() -> Option<PathBuf> {
    let mut cmd = Command::new("git");
    cmd.args(["config", "--global", "--path", "--get", "core.excludesFile"]);
    crate::git::command::apply_interactive_path(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8(output.stdout).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

fn collect_global_ignore_paths(data_dir: &Path) -> Vec<PathBuf> {
    let Some(home) = user_home_from_data_dir(data_dir).filter(|p| !p.as_os_str().is_empty()) else {
        return Vec::new();
    };
    let mut candidates = Vec::new();
    if home_matches_process_env(&home) {
        if let Some(configured) = query_git_global_excludes_file() {
            candidates.push(configured);
        }
        let xdg_base = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        candidates.push(xdg_base.join("git").join("ignore"));
    } else {
        candidates.push(home.join(".config").join("git").join("ignore"));
    }

    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter(|path| path.is_file() && seen.insert(canonical_or_raw_path(path)))
        .collect()
}

pub(super) fn write_merged_excludes_file(
    dest_path: &Path,
    data_dir: &Path,
    active_rel_paths: &[String],
) -> Result<(), CommandError> {
    let dest_canonical = canonical_or_raw_path(dest_path);
    let mut body = String::new();
    for ignore_path in collect_global_ignore_paths(data_dir) {
        if canonical_or_raw_path(&ignore_path) == dest_canonical {
            continue;
        }
        if let Ok(chunk) = fs::read_to_string(&ignore_path) {
            if !chunk.trim().is_empty() {
                body.push_str(&chunk);
                if !body.ends_with('\n') {
                    body.push('\n');
                }
            }
        }
    }
    body.push_str(SESSION_EXCLUDES_HEADER);
    body.push('\n');
    for rel in active_rel_paths {
        let clean = rel.trim_start_matches('/');
        if !clean.is_empty() {
            body.push('/');
            body.push_str(clean);
            body.push('\n');
        }
    }
    write_bytes_atomic(
        dest_path,
        body.as_bytes(),
        CommandErrorCode::AgentSessionStartFailed,
        "git excludes file",
    )
}

pub(crate) fn lookup_active_worktree_excludes(repo_path: &Path) -> Option<PathBuf> {
    let map = active_excludes_map()
        .read()
        .unwrap_or_else(|err| err.into_inner());
    if map.is_empty() {
        return None;
    }
    map.get(repo_path)
        .or_else(|| {
            let canonical = repo_path.canonicalize().ok()?;
            map.get(&canonical)
        })
        .filter(|path| path.is_file())
        .cloned()
}

pub(super) fn register_worktree_excludes(worktree_path: &Path, excludes_path: &Path) {
    let key = canonical_or_raw_path(worktree_path);
    let abs_excludes = if excludes_path.is_absolute() {
        excludes_path.to_path_buf()
    } else {
        canonical_or_raw_path(excludes_path)
    };
    let mut map = active_excludes_map()
        .write()
        .unwrap_or_else(|err| err.into_inner());
    map.insert(key, abs_excludes);
}

pub(super) fn unregister_worktree_excludes(worktree_path: &Path) {
    let mut map = active_excludes_map()
        .write()
        .unwrap_or_else(|err| err.into_inner());
    map.remove(worktree_path);
    if let Ok(canonical) = worktree_path.canonicalize() {
        map.remove(&canonical);
    }
}

#[cfg(test)]
pub(crate) fn clear_active_worktree_excludes_for_test() {
    let mut map = active_excludes_map()
        .write()
        .unwrap_or_else(|err| err.into_inner());
    map.clear();
}

pub fn hydrate_active_worktree_materializations(data_dir: &Path) {
    hydrate_worktree_manifests(data_dir);
}
