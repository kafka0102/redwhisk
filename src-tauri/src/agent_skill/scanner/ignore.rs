use std::fs;
use std::path::Path;

use crate::git::worktree_include_matcher::WorktreeIncludeMatcher;

/// Maximum directory depth scanned under `project_root` (`project_root` has depth 0).
pub(super) const MAX_PROJECT_SCAN_DEPTH: usize = 6;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".worktrees",
    ".venv",
    "venv",
    "vendor",
    ".gradle",
    "Pods",
    "DerivedData",
    ".cache",
    "coverage",
    "__pycache__",
    ".next",
    ".nuxt",
    ".turbo",
    ".vite",
    ".pnpm-store",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
];

const SKILL_CONVENTION_DIRS: &[&str] = &[
    ".agents",
    ".claude",
    ".codex",
    ".opencode",
    ".grok",
    ".gemini",
    ".agent",
];

#[derive(Debug, PartialEq, Eq)]
pub(super) enum DirDecision {
    /// Enter directory; `true` marks directories traversed only for `!` descendant lookahead.
    Enter(bool),
    Skip,
}

#[derive(Default)]
pub(super) struct GitignoreStack {
    layers: Vec<GitignoreLayer>,
}

struct GitignoreLayer {
    base_rel: String,
    matcher: WorktreeIncludeMatcher,
    // 按 1-based 段数索引锚定 `!` 规则祖先前缀（如 `ignored/` + `!ignored/keep/`）；
    // 未锚定或前导 `**` 否定规则不盲目展开其它已忽略父目录。
    negated_prefix_by_depth: Vec<Option<WorktreeIncludeMatcher>>,
    negated_doublestar_prefix: Option<WorktreeIncludeMatcher>,
}

impl GitignoreStack {
    pub(super) fn push_if_present(&mut self, dir: &Path, base_rel: &str) -> bool {
        let Ok(content) = fs::read_to_string(dir.join(".gitignore")) else {
            return false;
        };
        let Some(layer) = GitignoreLayer::parse(base_rel, &content) else {
            return false;
        };
        self.layers.push(layer);
        true
    }

    pub(super) fn pop(&mut self) {
        self.layers.pop();
    }

    pub(super) fn decide_dir(
        &self,
        dir_name: &str,
        child_rel: &str,
        parent_ignored: bool,
    ) -> DirDecision {
        if IGNORED_DIRS.contains(&dir_name) {
            return DirDecision::Skip;
        }
        if !parent_ignored && SKILL_CONVENTION_DIRS.contains(&dir_name) {
            return DirDecision::Enter(false);
        }

        let mut any_ignored = false;
        for layer in &self.layers {
            let Some(rel) = layer.relative_subpath(child_rel) else {
                continue;
            };
            if layer.matcher.is_included(rel, true) {
                if !layer.is_negated_ancestor(rel) {
                    return DirDecision::Skip;
                }
                any_ignored = true;
            }
        }
        DirDecision::Enter(any_ignored)
    }

    pub(super) fn is_skill_root_ignored(&self, child_rel: &str) -> bool {
        self.layers.iter().any(|layer| {
            layer
                .relative_subpath(child_rel)
                .is_some_and(|rel| layer.matcher.is_included(rel, true))
        })
    }
}

impl GitignoreLayer {
    fn parse(base_rel: &str, content: &str) -> Option<Self> {
        let matcher = WorktreeIncludeMatcher::parse(content);
        if !matcher.has_positive_rules() {
            return None;
        }
        let mut by_depth: Vec<Vec<String>> = Vec::new();
        let mut doublestar_patterns = Vec::new();

        for raw_line in content.lines() {
            let Some(rest) = trim_gitignore_line(raw_line).strip_prefix('!') else {
                continue;
            };
            let segs: Vec<&str> = rest
                .trim_matches('/')
                .split('/')
                .filter(|s| !s.is_empty())
                .collect();
            if segs.first() == Some(&"**") {
                continue;
            }
            for prefix_len in 1..segs.len() {
                let prefix = format!("/{}/", segs[..prefix_len].join("/"));
                if segs[prefix_len - 1] == "**" {
                    doublestar_patterns.push(prefix);
                    break;
                }
                if by_depth.len() <= prefix_len {
                    by_depth.resize_with(prefix_len + 1, Vec::new);
                }
                by_depth[prefix_len].push(prefix);
            }
        }

        Some(Self {
            base_rel: base_rel.to_string(),
            matcher,
            negated_prefix_by_depth: by_depth
                .into_iter()
                .map(|p| (!p.is_empty()).then(|| WorktreeIncludeMatcher::parse(&p.join("\n"))))
                .collect(),
            negated_doublestar_prefix: (!doublestar_patterns.is_empty())
                .then(|| WorktreeIncludeMatcher::parse(&doublestar_patterns.join("\n"))),
        })
    }

    fn relative_subpath<'a>(&self, full_rel: &'a str) -> Option<&'a str> {
        if self.base_rel.is_empty() {
            Some(full_rel)
        } else {
            full_rel
                .strip_prefix(&self.base_rel)
                .and_then(|rest| rest.strip_prefix('/'))
        }
    }

    fn is_negated_ancestor(&self, rel: &str) -> bool {
        let depth = rel.split('/').filter(|seg| !seg.is_empty()).count();
        self.negated_prefix_by_depth
            .get(depth)
            .and_then(Option::as_ref)
            .is_some_and(|m| m.is_included(rel, true))
            || self
                .negated_doublestar_prefix
                .as_ref()
                .is_some_and(|m| m.is_included(rel, true))
    }
}

fn trim_gitignore_line(raw: &str) -> &str {
    let mut s = raw.trim_end_matches('\r');
    while let Some(prev) = s.strip_suffix(' ') {
        if prev.bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 1 {
            break;
        }
        s = prev;
    }
    s
}
