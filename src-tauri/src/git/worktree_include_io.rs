use std::fmt::Display;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

const WORKTREE_INCLUDE_FILE: &str = ".worktreeinclude";
pub(super) const LOG_OP: &str = "worktree_include";

enum IncludeFileLoad {
    NotFound,
    Loaded(String),
    Blocked,
}

pub(super) enum IncludeFileInspection {
    NotFound,
    Present(PathBuf),
    Blocked,
}

pub(super) enum EntrySafety {
    Safe(PathBuf, fs::Metadata),
    InsideTargetWorktree,
    Rejected,
}

pub(super) fn canonicalize_root(scope: &str, path: &Path) -> Result<PathBuf, ()> {
    fs::canonicalize(path).map_err(|err| {
        log_scope_detail(scope, path, "Failed to canonicalize root path.", &err);
    })
}

/// 优先读取 `<repo>/.worktreeinclude`；仅当返回 `NotFound` 时回退到 `<worktree>/.worktreeinclude`。
pub(super) fn load_worktree_include_content(
    canonical_repo: &Path,
    canonical_worktree: &Path,
) -> Option<String> {
    match read_scoped_include_file(canonical_repo, "repo") {
        IncludeFileLoad::Loaded(text) => Some(text),
        IncludeFileLoad::Blocked => None,
        IncludeFileLoad::NotFound => match read_scoped_include_file(canonical_worktree, "worktree")
        {
            IncludeFileLoad::Loaded(text) => Some(text),
            IncludeFileLoad::NotFound | IncludeFileLoad::Blocked => None,
        },
    }
}

pub(super) fn inspect_scoped_include_file(
    root: &Path,
    scope: &str,
    emit_logs: bool,
) -> IncludeFileInspection {
    let candidate = root.join(WORKTREE_INCLUDE_FILE);
    if let Err(err) = fs::symlink_metadata(&candidate) {
        if err.kind() == ErrorKind::NotFound {
            return IncludeFileInspection::NotFound;
        }
        if emit_logs {
            log_scope_detail(
                scope,
                &candidate,
                "Failed to inspect .worktreeinclude metadata; aborting copy.",
                &err,
            );
        }
        return IncludeFileInspection::Blocked;
    }

    let canonical_file = match fs::canonicalize(&candidate) {
        Ok(path) => path,
        Err(err) => {
            if emit_logs {
                log_scope_detail(
                    scope,
                    &candidate,
                    "Failed to resolve .worktreeinclude path; aborting copy.",
                    &err,
                );
            }
            return IncludeFileInspection::Blocked;
        }
    };

    if !canonical_file.starts_with(root) {
        if emit_logs {
            log_scope_detail(
                scope,
                &candidate,
                "Blocked .worktreeinclude escaping root boundary.",
                &canonical_file.display(),
            );
        }
        return IncludeFileInspection::Blocked;
    }

    match fs::File::open(&canonical_file).and_then(|file| file.metadata()) {
        Ok(meta) if meta.is_file() => IncludeFileInspection::Present(canonical_file),
        Ok(_) => {
            if emit_logs {
                log_scope_detail(
                    scope,
                    &canonical_file,
                    "Blocked non-file .worktreeinclude; aborting copy.",
                    &"not_regular_file",
                );
            }
            IncludeFileInspection::Blocked
        }
        Err(err) => {
            if emit_logs {
                log_scope_detail(
                    scope,
                    &canonical_file,
                    "Failed to read .worktreeinclude; aborting copy.",
                    &err,
                );
            }
            IncludeFileInspection::Blocked
        }
    }
}

pub(super) fn probe_repo_worktree_include(repo_path: &Path) -> IncludeFileInspection {
    let Ok(canonical_repo) = fs::canonicalize(repo_path) else {
        return IncludeFileInspection::Blocked;
    };
    inspect_scoped_include_file(&canonical_repo, "repo", false)
}

pub(super) fn has_effective_include_file(repo_path: &Path, worktree_path: &Path) -> bool {
    match probe_repo_worktree_include(repo_path) {
        IncludeFileInspection::Present(_) => true,
        IncludeFileInspection::Blocked => false,
        IncludeFileInspection::NotFound => {
            let Ok(canonical_worktree) = fs::canonicalize(worktree_path) else {
                return false;
            };
            matches!(
                inspect_scoped_include_file(&canonical_worktree, "worktree", false),
                IncludeFileInspection::Present(_)
            )
        }
    }
}

fn read_scoped_include_file(root: &Path, scope: &str) -> IncludeFileLoad {
    match inspect_scoped_include_file(root, scope, true) {
        IncludeFileInspection::NotFound => IncludeFileLoad::NotFound,
        IncludeFileInspection::Blocked => IncludeFileLoad::Blocked,
        IncludeFileInspection::Present(canonical_file) => match fs::read_to_string(&canonical_file)
        {
            Ok(content) => IncludeFileLoad::Loaded(content),
            Err(err) => {
                log_scope_detail(
                    scope,
                    &canonical_file,
                    "Failed to read .worktreeinclude; aborting copy.",
                    &err,
                );
                IncludeFileLoad::Blocked
            }
        },
    }
}

pub(super) fn is_safe_relative_path(rel_path: &str) -> bool {
    !rel_path.is_empty()
        && Path::new(rel_path)
            .components()
            .all(|component| matches!(component, Component::Normal(segment) if segment != ".git"))
}

pub(super) fn check_entry_safety(
    canonical_repo: &Path,
    canonical_worktree: &Path,
    rel_path: &str,
    src_path: &Path,
) -> EntrySafety {
    let canonical_entry = match fs::canonicalize(src_path) {
        Ok(path) => path,
        Err(err) => {
            log_skip("Skipped broken or unreadable entry.", rel_path, &err);
            return EntrySafety::Rejected;
        }
    };

    let Ok(rel_canonical) = canonical_entry.strip_prefix(canonical_repo) else {
        log_skip(
            "Skipped entry escaping repository root.",
            rel_path,
            &"escaped_repo",
        );
        return EntrySafety::Rejected;
    };

    if rel_canonical
        .components()
        .any(|c| matches!(c, Component::Normal(s) if s == ".git"))
    {
        log_skip(
            "Skipped entry targeting .git directory.",
            rel_path,
            &"dot_git",
        );
        return EntrySafety::Rejected;
    }

    if canonical_entry.starts_with(canonical_worktree) {
        log_skip(
            "Skipped entry inside target worktree.",
            rel_path,
            &"inside_worktree",
        );
        return EntrySafety::InsideTargetWorktree;
    }

    match fs::metadata(&canonical_entry) {
        Ok(meta) => EntrySafety::Safe(canonical_entry, meta),
        Err(err) => {
            log_skip("Failed to inspect resolved metadata.", rel_path, &err);
            EntrySafety::Rejected
        }
    }
}

pub(super) fn log_scope_detail(scope: &str, path: &Path, message: &str, detail: &dyn Display) {
    let detail_text = detail.to_string();
    crate::logging::info_kv(
        LOG_OP,
        message,
        &[
            ("scope", scope),
            ("path", &path.to_string_lossy()),
            ("detail", &detail_text),
        ],
    );
}

pub(super) fn log_skip(message: &str, rel_path: &str, reason: &dyn Display) {
    let reason_text = reason.to_string();
    crate::logging::info_kv(
        LOG_OP,
        message,
        &[("path", rel_path), ("reason", &reason_text)],
    );
}

#[cfg(target_os = "macos")]
pub(super) fn copy_file_fast(src: &Path, dst: &Path) -> std::io::Result<()> {
    copy_file_with_cloner(src, dst, try_clonefile)
}

#[cfg(target_os = "macos")]
pub(super) fn copy_file_with_cloner(
    src: &Path,
    dst: &Path,
    clone_fn: impl FnOnce(&Path, &Path) -> bool,
) -> std::io::Result<()> {
    if clone_fn(src, dst) {
        return Ok(());
    }
    std::fs::copy(src, dst).map(|_| ())
}

#[cfg(target_os = "macos")]
pub(super) fn try_clonefile(src: &Path, dst: &Path) -> bool {
    use std::ffi::CString;
    use std::os::raw::{c_char, c_int};
    use std::os::unix::ffi::OsStrExt;

    extern "C" {
        fn clonefile(src: *const c_char, dst: *const c_char, flags: u32) -> c_int;
    }

    let Ok(c_src) = CString::new(src.as_os_str().as_bytes()) else {
        return false;
    };
    let Ok(c_dst) = CString::new(dst.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `c_src` and `c_dst` are valid NUL-terminated C strings alive for the duration of the syscall.
    unsafe { clonefile(c_src.as_ptr(), c_dst.as_ptr(), 0) == 0 }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn copy_file_fast(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::copy(src, dst).map(|_| ())
}
