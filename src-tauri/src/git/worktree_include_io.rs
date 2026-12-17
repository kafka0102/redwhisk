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

fn read_scoped_include_file(root: &Path, scope: &str) -> IncludeFileLoad {
    let candidate = root.join(WORKTREE_INCLUDE_FILE);
    if let Err(err) = fs::symlink_metadata(&candidate) {
        if err.kind() == ErrorKind::NotFound {
            return IncludeFileLoad::NotFound;
        }
        log_scope_detail(
            scope,
            &candidate,
            "Failed to inspect .worktreeinclude metadata; aborting copy.",
            &err,
        );
        return IncludeFileLoad::Blocked;
    }

    let canonical_file = match fs::canonicalize(&candidate) {
        Ok(path) => path,
        Err(err) => {
            log_scope_detail(
                scope,
                &candidate,
                "Failed to resolve .worktreeinclude path; aborting copy.",
                &err,
            );
            return IncludeFileLoad::Blocked;
        }
    };

    if !canonical_file.starts_with(root) {
        log_scope_detail(
            scope,
            &candidate,
            "Blocked .worktreeinclude escaping root boundary.",
            &canonical_file.display(),
        );
        return IncludeFileLoad::Blocked;
    }

    match fs::read_to_string(&canonical_file) {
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
