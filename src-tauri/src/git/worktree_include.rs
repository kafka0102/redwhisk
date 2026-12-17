use std::collections::HashSet;
use std::fmt::Display;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::git::worktree_include_io::{
    canonicalize_root, check_entry_safety, copy_file_fast, has_effective_include_file,
    is_safe_relative_path, load_worktree_include_content, log_scope_detail, log_skip,
    probe_repo_worktree_include, EntrySafety, IncludeFileInspection, LOG_OP,
};
use crate::git::worktree_include_matcher::WorktreeIncludeMatcher;

/// 单次 `.worktreeinclude` 自动拷贝默认字节上限（2 GiB）。
pub const DEFAULT_MAX_COPY_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 单次 `.worktreeinclude` 自动拷贝默认条目数上限（50,000）。
pub const DEFAULT_MAX_COPY_ENTRIES: usize = 50_000;

/// `.worktreeinclude` 拷贝资源上限配置（支持单测注入精确边界）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorktreeIncludeLimits {
    pub max_bytes: u64,
    pub max_entries: usize,
}

impl Default for WorktreeIncludeLimits {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_MAX_COPY_BYTES,
            max_entries: DEFAULT_MAX_COPY_ENTRIES,
        }
    }
}

/// `.worktreeinclude` 自动拷贝结果汇总（软降级语义，不向上返回错误）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WorktreeIncludeCopyReport {
    pub copied_files: usize,
    pub copied_bytes: u64,
    pub skipped_entries: usize,
    pub limit_reached: bool,
}

/// 读取 `<repo_path>/.worktreeinclude`（缺失时回退 `<worktree_path>/.worktreeinclude`），
/// 将同时被 Git 忽略且匹配规则的文件/空目录安全复制到新 worktree。
pub fn copy_worktree_includes(
    repo_path: impl AsRef<Path>,
    worktree_path: impl AsRef<Path>,
) -> WorktreeIncludeCopyReport {
    copy_worktree_includes_with_limits(repo_path, worktree_path, WorktreeIncludeLimits::default())
}

/// 只读探测主仓根目录是否存在合法可读的 `.worktreeinclude`（不写轮询噪音日志）。
pub fn has_repo_worktree_include_file(repo_path: impl AsRef<Path>) -> bool {
    matches!(
        probe_repo_worktree_include(repo_path.as_ref()),
        IncludeFileInspection::Present(_)
    )
}

/// 探测本次建盘/重建在共享安全边界下实际生效的 `.worktreeinclude` 是否存在。
///
/// 与 `load_worktree_include_content` 共享一致的阻断语义：主仓 `.worktreeinclude` 越界或不可读时
/// 直接返回 `false`，绝不回退到 worktree 侧规则。
pub fn has_effective_worktree_include_file(
    repo_path: impl AsRef<Path>,
    worktree_path: impl AsRef<Path>,
) -> bool {
    has_effective_include_file(repo_path.as_ref(), worktree_path.as_ref())
}

/// 带可配置上限的 `.worktreeinclude` 安全拷贝入口。
pub fn copy_worktree_includes_with_limits(
    repo_path: impl AsRef<Path>,
    worktree_path: impl AsRef<Path>,
    limits: WorktreeIncludeLimits,
) -> WorktreeIncludeCopyReport {
    let Ok(canonical_repo) = canonicalize_root("repo", repo_path.as_ref()) else {
        return WorktreeIncludeCopyReport::default();
    };
    let Ok(canonical_worktree) = canonicalize_root("worktree", worktree_path.as_ref()) else {
        return WorktreeIncludeCopyReport::default();
    };
    let Some(content) = load_worktree_include_content(&canonical_repo, &canonical_worktree) else {
        return WorktreeIncludeCopyReport::default();
    };

    let matcher = WorktreeIncludeMatcher::parse(&content);
    if !matcher.has_positive_rules() {
        return WorktreeIncludeCopyReport::default();
    }

    let raw_ignored = match crate::git::command::run_git_bytes(
        &canonical_repo,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ],
    ) {
        Ok(bytes) => bytes,
        Err(err) => {
            log_scope_detail(
                "repo",
                &canonical_repo,
                "Failed to list ignored files; skipping worktree include copy.",
                &err,
            );
            return WorktreeIncludeCopyReport::default();
        }
    };

    let mut ctx = CopyContext::new(&canonical_repo, &canonical_worktree, &matcher, limits);
    for entry_bytes in raw_ignored.split(|&b| b == 0) {
        if entry_bytes.is_empty() {
            continue;
        }
        if ctx.report.limit_reached {
            break;
        }
        let Ok(raw_rel) = std::str::from_utf8(entry_bytes) else {
            ctx.report.skipped_entries += 1;
            log_scope_detail(
                "repo",
                &canonical_repo,
                "Skipped non-UTF-8 ignored path.",
                &"invalid_utf8",
            );
            continue;
        };
        let rel_path = raw_rel.trim_end_matches('/');
        if !rel_path.is_empty() {
            ctx.visit_entry(rel_path, &canonical_repo.join(rel_path));
        }
    }

    ctx.log_summary();
    ctx.report
}

struct CopyContext<'a> {
    canonical_repo: &'a Path,
    canonical_worktree: &'a Path,
    matcher: &'a WorktreeIncludeMatcher,
    limits: WorktreeIncludeLimits,
    visited_dirs: HashSet<PathBuf>,
    copied_entries: usize,
    report: WorktreeIncludeCopyReport,
}

impl<'a> CopyContext<'a> {
    fn new(
        canonical_repo: &'a Path,
        canonical_worktree: &'a Path,
        matcher: &'a WorktreeIncludeMatcher,
        limits: WorktreeIncludeLimits,
    ) -> Self {
        let mut visited_dirs = HashSet::new();
        visited_dirs.insert(canonical_repo.to_path_buf());
        Self {
            canonical_repo,
            canonical_worktree,
            matcher,
            limits,
            visited_dirs,
            copied_entries: 0,
            report: WorktreeIncludeCopyReport::default(),
        }
    }

    fn visit_entry(&mut self, rel_path: &str, src_path: &Path) {
        if self.report.limit_reached {
            return;
        }
        if !is_safe_relative_path(rel_path) {
            return self.skip_entry("Skipped unsafe relative path.", rel_path, &"unsafe_path");
        }

        let src_meta = match fs::symlink_metadata(src_path) {
            Ok(meta) => meta,
            Err(err) => {
                return self.skip_entry("Failed to inspect entry metadata.", rel_path, &err)
            }
        };

        if src_meta.is_dir() {
            if !self.matcher.should_descend_ignored_dir(rel_path) {
                return;
            }
            let included = self.matcher.is_included(rel_path, true);
            match check_entry_safety(
                self.canonical_repo,
                self.canonical_worktree,
                rel_path,
                src_path,
            ) {
                EntrySafety::Safe(dir, _) => self.visit_directory(rel_path, &dir, included),
                EntrySafety::InsideTargetWorktree if !included => {}
                EntrySafety::InsideTargetWorktree | EntrySafety::Rejected => {
                    self.report.skipped_entries += 1;
                }
            }
        } else if src_meta.file_type().is_symlink() {
            self.visit_symlink(rel_path, src_path);
        } else if src_meta.is_file() {
            if !self.matcher.is_included(rel_path, false) {
                return;
            }
            match check_entry_safety(
                self.canonical_repo,
                self.canonical_worktree,
                rel_path,
                src_path,
            ) {
                EntrySafety::Safe(file, meta) if meta.is_file() => {
                    self.copy_regular_file(rel_path, &file, meta.len());
                }
                EntrySafety::Safe(_, _) => {
                    self.skip_entry("Skipped non-regular target.", rel_path, &"non_regular");
                }
                EntrySafety::InsideTargetWorktree | EntrySafety::Rejected => {
                    self.report.skipped_entries += 1;
                }
            }
        } else if self.matcher.is_included(rel_path, false) {
            self.skip_entry("Skipped unsupported entry type.", rel_path, &"unsupported");
        }
    }

    fn visit_symlink(&mut self, rel_path: &str, src_path: &Path) {
        let matched_file = self.matcher.is_included(rel_path, false);
        let matched_dir = self.matcher.is_included(rel_path, true);
        let descend_dir = self.matcher.should_descend_ignored_dir(rel_path)
            && fs::metadata(src_path).is_ok_and(|meta| meta.is_dir());
        if !matched_file && !matched_dir && !descend_dir {
            return;
        }

        let (canonical_entry, target_meta) = match check_entry_safety(
            self.canonical_repo,
            self.canonical_worktree,
            rel_path,
            src_path,
        ) {
            EntrySafety::Safe(entry, meta) => (entry, meta),
            EntrySafety::InsideTargetWorktree | EntrySafety::Rejected => {
                self.report.skipped_entries += 1;
                return;
            }
        };

        if target_meta.is_dir() {
            if descend_dir {
                self.visit_directory(rel_path, &canonical_entry, matched_dir);
            }
        } else if target_meta.is_file() {
            if matched_file {
                self.copy_regular_file(rel_path, &canonical_entry, target_meta.len());
            }
        } else if matched_file {
            self.skip_entry(
                "Skipped symlink to non-regular entry.",
                rel_path,
                &"unsupported",
            );
        }
    }

    fn visit_directory(&mut self, rel_dir: &str, canonical_dir: &Path, dir_included: bool) {
        if !self.visited_dirs.insert(canonical_dir.to_path_buf()) {
            log_skip("Skipped cyclic directory symlink.", rel_dir, &"dir_cycle");
            return;
        }

        let read_dir = match fs::read_dir(canonical_dir) {
            Ok(rd) => rd,
            Err(err) => return self.skip_entry("Failed to read ignored directory.", rel_dir, &err),
        };

        let mut had_raw_entries = false;
        let mut children = Vec::new();
        for entry_result in read_dir {
            had_raw_entries = true;
            let entry = match entry_result {
                Ok(item) => item,
                Err(err) => {
                    self.skip_entry("Failed to read directory entry.", rel_dir, &err);
                    continue;
                }
            };
            let Ok(name) = entry.file_name().into_string() else {
                self.skip_entry("Skipped non-UTF-8 child entry.", rel_dir, &"non_utf8");
                continue;
            };
            children.push((name, entry.path()));
        }

        if !had_raw_entries {
            if dir_included {
                self.create_empty_dir(rel_dir);
            }
            self.visited_dirs.remove(canonical_dir);
            return;
        }

        children.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, child_path) in children {
            if self.report.limit_reached {
                break;
            }
            self.visit_entry(&format!("{rel_dir}/{name}"), &child_path);
        }
        self.visited_dirs.remove(canonical_dir);
    }

    fn create_empty_dir(&mut self, rel_dir: &str) {
        let dst_path = self.canonical_worktree.join(rel_dir);
        if !self.destination_is_free(rel_dir, &dst_path) {
            return;
        }
        if self.copied_entries >= self.limits.max_entries {
            return self.mark_limit_reached("max_entries", rel_dir);
        }
        if let Err(err) = fs::create_dir_all(&dst_path) {
            return self.skip_entry("Failed to create empty directory.", rel_dir, &err);
        }
        self.copied_entries += 1;
    }

    fn copy_regular_file(&mut self, rel_path: &str, canonical_src: &Path, file_size: u64) {
        let dst_path = self.canonical_worktree.join(rel_path);
        if !self.destination_is_free(rel_path, &dst_path) {
            return;
        }
        if self.copied_entries >= self.limits.max_entries {
            return self.mark_limit_reached("max_entries", rel_path);
        }
        if self
            .report
            .copied_bytes
            .checked_add(file_size)
            .is_none_or(|total| total > self.limits.max_bytes)
        {
            return self.mark_limit_reached("max_bytes", rel_path);
        }

        if let Some(parent) = dst_path.parent() {
            if let Err(err) = fs::create_dir_all(parent) {
                return self.skip_entry("Failed to create destination parent dir.", rel_path, &err);
            }
        }

        if let Err(err) = copy_file_fast(canonical_src, &dst_path) {
            return self.skip_entry("Failed to copy ignored file.", rel_path, &err);
        }

        self.copied_entries += 1;
        self.report.copied_files += 1;
        self.report.copied_bytes = self.report.copied_bytes.saturating_add(file_size);
    }

    fn destination_is_free(&mut self, rel_path: &str, dst_path: &Path) -> bool {
        match fs::symlink_metadata(dst_path) {
            Ok(_) => false,
            Err(err) if err.kind() == ErrorKind::NotFound => true,
            Err(err) => {
                self.skip_entry("Failed to inspect destination path.", rel_path, &err);
                false
            }
        }
    }

    fn skip_entry(&mut self, message: &str, rel_path: &str, reason: &dyn Display) {
        self.report.skipped_entries += 1;
        log_skip(message, rel_path, reason);
    }

    fn mark_limit_reached(&mut self, limit_kind: &str, rel_path: &str) {
        self.report.limit_reached = true;
        crate::logging::info_kv(
            LOG_OP,
            "Stopped worktree include copy after reaching configured limit.",
            &[("limit", limit_kind), ("path", rel_path)],
        );
    }

    fn log_summary(&self) {
        if self.report == WorktreeIncludeCopyReport::default() {
            return;
        }
        let copied_files = self.report.copied_files.to_string();
        let copied_bytes = self.report.copied_bytes.to_string();
        let skipped_entries = self.report.skipped_entries.to_string();
        let limit_reached = self.report.limit_reached.to_string();
        crate::logging::info_kv(
            LOG_OP,
            "Completed worktree include copy.",
            &[
                ("repo", &self.canonical_repo.to_string_lossy()),
                ("worktree", &self.canonical_worktree.to_string_lossy()),
                ("copied_files", &copied_files),
                ("copied_bytes", &copied_bytes),
                ("skipped_entries", &skipped_entries),
                ("limit_reached", &limit_reached),
            ],
        );
    }
}

#[cfg(test)]
#[path = "worktree_include_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "worktree_include_guardrails_tests.rs"]
mod guardrails_tests;
