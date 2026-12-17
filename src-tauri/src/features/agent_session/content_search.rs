//! 工作区内容搜索：进程内纯 Rust 遍历 + 行匹配（ADR-0019）。
//!
//! 忽略目录与文件树一致（`HIDDEN_DIRS`）；跳过符号链接、二进制与 >1MB 文件。
//! 结果有界：最多 200 个文件 / 每文件 50 条 / 共 2000 条匹配。

use std::fs::{self, DirEntry};
use std::path::{Path, PathBuf};

use regex::{escape, Regex, RegexBuilder};

use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::session_workspace::{
    WorkspaceContentSearchFileGroup, WorkspaceContentSearchInput, WorkspaceContentSearchMatch,
    WorkspaceContentSearchResponse,
};

/// 与 `workspace.rs` 的文本预览上限保持一致。
const MAX_TEXT_FILE_BYTES: u64 = 1_000_000;
/// 与 `workspace.rs` 文件树忽略目录保持一致。
const HIDDEN_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".vite",
];

const MAX_RESULT_FILES: usize = 200;
const MAX_MATCHES_PER_FILE: usize = 50;
const MAX_TOTAL_MATCHES: usize = 2000;

/// 在给定代码根上执行内容搜索（不访问 DB；由调用方先解析 workspace root）。
pub fn search_workspace_content(
    root: &Path,
    input: &WorkspaceContentSearchInput,
) -> Result<WorkspaceContentSearchResponse, CommandError> {
    let query = input.query.trim();
    if query.is_empty() {
        return Ok(WorkspaceContentSearchResponse {
            files: Vec::new(),
            file_count: 0,
            match_count: 0,
            truncated: false,
        });
    }

    let matcher = build_matcher(
        query,
        input.match_case,
        input.match_whole_word,
        input.use_regex,
    )?;
    let filters = CompiledGlobFilters::compile(&input.include, &input.exclude);
    let ctx = SearchContext {
        root,
        matcher: &matcher,
        filters: &filters,
    };
    let mut files: Vec<WorkspaceContentSearchFileGroup> = Vec::new();
    let mut total_matches: usize = 0;
    let mut truncated = false;

    walk_and_search(root, &ctx, &mut files, &mut total_matches, &mut truncated);

    files.sort_by(|left, right| left.file_path.cmp(&right.file_path));

    Ok(WorkspaceContentSearchResponse {
        file_count: files.len() as u32,
        match_count: total_matches as u32,
        files,
        truncated,
    })
}

enum Matcher {
    Literal(String),
    Regex(Regex),
}

struct SearchContext<'a> {
    root: &'a Path,
    matcher: &'a Matcher,
    filters: &'a CompiledGlobFilters,
}

enum PendingEntry {
    Dir(PathBuf),
    File { path: PathBuf, entry: DirEntry },
}

impl PendingEntry {
    fn path(&self) -> &Path {
        match self {
            Self::Dir(path) | Self::File { path, .. } => path,
        }
    }
}

fn compile_search_regex(pattern: &str, match_case: bool) -> Result<Regex, CommandError> {
    RegexBuilder::new(pattern)
        .case_insensitive(!match_case)
        .build()
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Invalid search regex.",
            )
            .with_reason("invalidSearchRegex")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })
}

fn build_matcher(
    query: &str,
    match_case: bool,
    match_whole_word: bool,
    use_regex: bool,
) -> Result<Matcher, CommandError> {
    if !use_regex && !match_whole_word && match_case {
        return Ok(Matcher::Literal(query.to_string()));
    }

    let pattern = if use_regex {
        if match_whole_word {
            format!(r"\b(?:{query})\b")
        } else {
            query.to_string()
        }
    } else if match_whole_word {
        format!(r"\b{}\b", escape(query))
    } else {
        escape(query)
    };

    compile_search_regex(&pattern, match_case).map(Matcher::Regex)
}

fn find_first_match(line: &str, matcher: &Matcher) -> Option<(usize, usize)> {
    match matcher {
        Matcher::Literal(needle) => line
            .find(needle.as_str())
            .map(|start| (start, start + needle.len())),
        Matcher::Regex(regex) => regex.find(line).map(|m| (m.start(), m.end())),
    }
}

fn walk_and_search(
    dir: &Path,
    ctx: &SearchContext<'_>,
    files: &mut Vec<WorkspaceContentSearchFileGroup>,
    total_matches: &mut usize,
    truncated: &mut bool,
) {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    let mut items: Vec<PendingEntry> = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            let name = entry.file_name();
            if name
                .to_str()
                .is_some_and(|dir_name| HIDDEN_DIRS.contains(&dir_name))
            {
                continue;
            }
            items.push(PendingEntry::Dir(entry.path()));
        } else if file_type.is_file() {
            items.push(PendingEntry::File {
                path: entry.path(),
                entry,
            });
        }
    }
    items.sort_by(|left, right| left.path().cmp(right.path()));

    let matcher = ctx.matcher;
    for item in items {
        if *truncated || files.len() >= MAX_RESULT_FILES || *total_matches >= MAX_TOTAL_MATCHES {
            *truncated = true;
            break;
        }

        let (path, entry) = match item {
            PendingEntry::Dir(path) => {
                walk_and_search(&path, ctx, files, total_matches, truncated);
                continue;
            }
            PendingEntry::File { path, entry } => (path, entry),
        };

        let relative_path = path
            .strip_prefix(ctx.root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");

        if !ctx.filters.matches(&relative_path) {
            continue;
        }

        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() > MAX_TEXT_FILE_BYTES {
            continue;
        }

        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if is_binary_bytes(&bytes) {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes) else {
            continue;
        };

        let mut matches: Vec<WorkspaceContentSearchMatch> = Vec::new();
        let mut file_match_count: u32 = 0;
        for (index, line) in content.lines().enumerate() {
            if *total_matches >= MAX_TOTAL_MATCHES {
                *truncated = true;
                break;
            }
            if matches.len() >= MAX_MATCHES_PER_FILE {
                *truncated = true;
                break;
            }
            if let Some((start, end)) = find_first_match(line, matcher) {
                file_match_count += 1;
                *total_matches += 1;
                matches.push(WorkspaceContentSearchMatch {
                    line_number: (index + 1) as u32,
                    line_text: line.to_string(),
                    match_start: Some(start as u32),
                    match_end: Some(end as u32),
                });
            }
        }

        if !matches.is_empty() {
            if files.len() >= MAX_RESULT_FILES {
                *truncated = true;
                // 回退本文件已计入的 total_matches
                *total_matches -= matches.len();
                break;
            }
            let file_name = Path::new(&relative_path)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| relative_path.clone());
            files.push(WorkspaceContentSearchFileGroup {
                file_path: relative_path,
                file_name,
                match_count: file_match_count,
                matches,
            });
        }
    }
}

/// 预编译 `include` / `exclude` glob 过滤规则。
///
/// `include` 空 = 全过；`include` 非空但全为空白/无效规则 = 拒绝全部文件；
/// `exclude` 命中则拒绝；`include` 非空时须命中至少一条。
struct CompiledGlobFilters {
    has_include: bool,
    include: Vec<Regex>,
    exclude: Vec<Regex>,
}

impl CompiledGlobFilters {
    fn compile(include: &[String], exclude: &[String]) -> Self {
        Self {
            has_include: !include.is_empty(),
            include: include
                .iter()
                .filter_map(|pattern| compile_glob_regex(pattern))
                .collect(),
            exclude: exclude
                .iter()
                .filter_map(|pattern| compile_glob_regex(pattern))
                .collect(),
        }
    }

    fn matches(&self, path: &str) -> bool {
        if self.exclude.iter().any(|regex| regex.is_match(path)) {
            return false;
        }
        if !self.has_include {
            return true;
        }
        self.include.iter().any(|regex| regex.is_match(path))
    }
}

/// v1 极简 glob 转正则：`*` 匹配单段内任意字符，`**` 匹配跨段，其余元字符字面转义。
fn compile_glob_regex(pattern: &str) -> Option<Regex> {
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return None;
    }
    let mut regex_source = String::from("^");
    let chars: Vec<char> = pattern.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '*' {
            if index + 1 < chars.len() && chars[index + 1] == '*' {
                regex_source.push_str(".*");
                index += 2;
                if index < chars.len() && chars[index] == '/' {
                    index += 1;
                }
            } else {
                regex_source.push_str("[^/]*");
                index += 1;
            }
            continue;
        }
        let ch = chars[index];
        if r".+?()[]{}^$|\".contains(ch) {
            regex_source.push('\\');
        }
        regex_source.push(ch);
        index += 1;
    }
    regex_source.push('$');
    Regex::new(&regex_source).ok()
}

fn is_binary_bytes(bytes: &[u8]) -> bool {
    bytes.contains(&0)
}

#[cfg(test)]
#[path = "content_search_test.rs"]
mod tests;
