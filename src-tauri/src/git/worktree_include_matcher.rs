use std::iter::Peekable;
use std::str::Chars;

use regex::Regex;

const HEAVY_IGNORED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    ".pnpm-store",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    "dist",
    "build",
    "out",
    ".gradle",
    "Pods",
    "DerivedData",
];

/// `.worktreeinclude`（`.gitignore` 语法）规则解析与路径匹配器。
#[derive(Debug, Clone, Default)]
pub struct WorktreeIncludeMatcher {
    rules: Vec<Rule>,
}

#[derive(Debug, Clone)]
struct Rule {
    negated: bool,
    dir_only: bool,
    anchored: bool,
    segments: Vec<SegmentMatcher>,
}

#[derive(Debug, Clone)]
enum SegmentMatcher {
    DoubleStar,
    Regex(Regex),
}

impl WorktreeIncludeMatcher {
    /// 解析 `.worktreeinclude` 文本为匹配器；不触发任何磁盘或子进程调用。
    pub fn parse(content: &str) -> Self {
        let rules = content.lines().filter_map(Rule::parse).collect();
        Self { rules }
    }

    /// 判断是否存在至少一条有效正向规则。
    pub fn has_positive_rules(&self) -> bool {
        self.rules.iter().any(|rule| !rule.negated)
    }

    /// 判断仓内相对路径是否被 `.worktreeinclude` 最终包含（支持父目录继承、后规则覆盖与再包含）。
    pub fn is_included(&self, rel_path: &str, is_dir: bool) -> bool {
        let segs = split_rel_segments(rel_path);
        if segs.is_empty() {
            return false;
        }
        let mut included = false;
        for rule in &self.rules {
            if rule.matches_path_or_ancestor(&segs, is_dir) {
                included = !rule.negated;
            }
        }
        included
    }

    /// 判断 `git ls-files --directory` 返回的忽略目录是否应当下钻展开。
    pub fn should_descend_ignored_dir(&self, dir_rel: &str) -> bool {
        if !self.has_positive_rules() {
            return false;
        }
        let segs = split_rel_segments(dir_rel);
        if segs.is_empty() {
            return false;
        }
        if self.is_included(dir_rel, true) {
            return true;
        }

        let last_dir_rule = self
            .rules
            .iter()
            .rposition(|rule| rule.matches_path_or_ancestor(&segs, true));

        let has_anchored_descendant_rule = self.rules.iter().enumerate().any(|(idx, rule)| {
            if let Some(prev_idx) = last_dir_rule {
                if idx <= prev_idx {
                    return false;
                }
            }
            !rule.negated
                && !matches!(rule.segments.first(), Some(SegmentMatcher::DoubleStar))
                && can_prefix_match_descendant(&rule.segments, &segs)
        });
        if has_anchored_descendant_rule {
            return true;
        }

        segs.last()
            .is_some_and(|basename| !HEAVY_IGNORED_DIRS.contains(basename))
    }
}

impl Rule {
    fn parse(raw_line: &str) -> Option<Self> {
        let line = raw_line.trim_end_matches('\r');
        if line.starts_with('#') || line.chars().all(|c| c == ' ' || c == '\t') {
            return None;
        }

        let line = strip_trailing_unescaped_spaces(line);
        if line.is_empty() {
            return None;
        }

        let (negated, rest) = match line.strip_prefix('!') {
            Some(stripped) => (true, stripped),
            None => (false, line),
        };
        if rest.is_empty() {
            return None;
        }

        let (dir_only, rest) = match rest.strip_suffix('/') {
            Some(stripped) => (true, stripped.trim_end_matches('/')),
            None => (false, rest),
        };
        if rest.is_empty() {
            return None;
        }

        let (has_leading_slash, body) = match rest.strip_prefix('/') {
            Some(stripped) => (true, stripped.trim_start_matches('/')),
            None => (false, rest),
        };
        if body.is_empty() {
            return None;
        }

        let anchored = has_leading_slash || body.contains('/');
        let segments = compile_segments(body)?;
        Some(Self {
            negated,
            dir_only,
            anchored,
            segments,
        })
    }

    fn matches_path_or_ancestor(&self, segs: &[&str], is_dir: bool) -> bool {
        if self.matches_exact(segs, is_dir) {
            return true;
        }
        (1..segs.len()).any(|depth| self.matches_exact(&segs[..depth], true))
    }

    fn matches_exact(&self, segs: &[&str], is_dir: bool) -> bool {
        if self.dir_only && !is_dir {
            return false;
        }
        if !self.anchored {
            return match self.segments.first() {
                Some(SegmentMatcher::DoubleStar) => !segs.is_empty(),
                Some(SegmentMatcher::Regex(re)) => {
                    segs.last().is_some_and(|last| re.is_match(last))
                }
                None => false,
            };
        }
        if self.segments.len() >= 2
            && matches!(self.segments.last(), Some(SegmentMatcher::DoubleStar))
        {
            let prefix = &self.segments[..self.segments.len() - 1];
            return (1..segs.len()).any(|split| segments_match(prefix, &segs[..split]));
        }
        segments_match(&self.segments, segs)
    }
}

fn split_rel_segments(rel_path: &str) -> Vec<&str> {
    rel_path
        .trim_matches('/')
        .split('/')
        .filter(|seg| !seg.is_empty())
        .collect()
}

fn strip_trailing_unescaped_spaces(mut line: &str) -> &str {
    while let Some(before_space) = line.strip_suffix(' ') {
        let backslashes = before_space
            .bytes()
            .rev()
            .take_while(|&b| b == b'\\')
            .count();
        if backslashes % 2 == 1 {
            break;
        }
        line = before_space;
    }
    line
}

fn compile_segments(body: &str) -> Option<Vec<SegmentMatcher>> {
    let mut segments = Vec::new();
    for raw_seg in body.split('/') {
        if raw_seg.is_empty() {
            continue;
        }
        let seg = compile_segment(raw_seg)?;
        if matches!(seg, SegmentMatcher::DoubleStar)
            && matches!(segments.last(), Some(SegmentMatcher::DoubleStar))
        {
            continue;
        }
        segments.push(seg);
    }
    if segments.is_empty() {
        return None;
    }
    Some(segments)
}

fn compile_segment(raw_seg: &str) -> Option<SegmentMatcher> {
    if raw_seg == "**" {
        return Some(SegmentMatcher::DoubleStar);
    }

    let mut regex_body = String::with_capacity(raw_seg.len() * 2);
    let mut chars = raw_seg.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                let escaped = chars.next()?;
                push_regex_escaped(&mut regex_body, escaped);
            }
            '*' => {
                while chars.peek() == Some(&'*') {
                    chars.next();
                }
                regex_body.push_str(".*");
            }
            '?' => regex_body.push('.'),
            '[' => append_char_class(&mut chars, &mut regex_body)?,
            other => push_regex_escaped(&mut regex_body, other),
        }
    }

    Regex::new(&format!("^(?s:{regex_body})$"))
        .ok()
        .map(SegmentMatcher::Regex)
}

fn append_char_class(chars: &mut Peekable<Chars<'_>>, out: &mut String) -> Option<()> {
    out.push('[');
    if matches!(chars.peek(), Some('!' | '^')) {
        chars.next();
        out.push('^');
    }
    let mut first = true;
    let mut prev_was_dash = false;
    while let Some(c) = chars.next() {
        if c == ']' && !first {
            out.push(']');
            return Some(());
        }
        first = false;
        match c {
            '\\' => {
                let escaped = chars.next()?;
                push_char_class_escaped(out, escaped);
                prev_was_dash = false;
            }
            ']' => {
                out.push_str("\\]");
                prev_was_dash = false;
            }
            '-' => {
                if prev_was_dash {
                    out.push_str("\\-");
                } else {
                    out.push('-');
                }
                prev_was_dash = true;
            }
            '[' | '&' | '~' | '|' | '^' => {
                out.push('\\');
                out.push(c);
                prev_was_dash = false;
            }
            other => {
                out.push(other);
                prev_was_dash = false;
            }
        }
    }
    None
}

fn push_char_class_escaped(out: &mut String, ch: char) {
    if matches!(ch, '\\' | '[' | ']' | '^' | '-' | '&' | '~' | '|') {
        out.push('\\');
    }
    out.push(ch);
}

fn push_regex_escaped(out: &mut String, ch: char) {
    if matches!(
        ch,
        '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$'
    ) {
        out.push('\\');
    }
    out.push(ch);
}

fn segments_match(pattern: &[SegmentMatcher], path: &[&str]) -> bool {
    let (mut pi, mut si) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_si = 0usize;

    while si < path.len() {
        if pi < pattern.len() {
            match &pattern[pi] {
                SegmentMatcher::DoubleStar => {
                    star_pi = Some(pi);
                    star_si = si;
                    pi += 1;
                    continue;
                }
                SegmentMatcher::Regex(re) if re.is_match(path[si]) => {
                    pi += 1;
                    si += 1;
                    continue;
                }
                _ => {}
            }
        }
        if let Some(sp) = star_pi {
            pi = sp + 1;
            star_si += 1;
            si = star_si;
        } else {
            return false;
        }
    }

    while pi < pattern.len() && matches!(pattern[pi], SegmentMatcher::DoubleStar) {
        pi += 1;
    }
    pi == pattern.len()
}

fn can_prefix_match_descendant(pattern: &[SegmentMatcher], dir_segs: &[&str]) -> bool {
    let m = pattern.len();
    let mut reachable = vec![false; m + 1];
    reachable[0] = true;

    for seg in dir_segs {
        for pi in 0..m {
            if reachable[pi] && matches!(pattern[pi], SegmentMatcher::DoubleStar) {
                reachable[pi + 1] = true;
            }
        }
        let mut next = vec![false; m + 1];
        for pi in 0..m {
            if !reachable[pi] {
                continue;
            }
            match &pattern[pi] {
                SegmentMatcher::DoubleStar => {
                    next[pi] = true;
                }
                SegmentMatcher::Regex(re) if re.is_match(seg) => {
                    next[pi + 1] = true;
                }
                SegmentMatcher::Regex(_) => {}
            }
        }
        reachable = next;
    }

    (0..m).any(|pi| reachable[pi])
}

#[cfg(test)]
#[path = "worktree_include_matcher_tests.rs"]
mod tests;
