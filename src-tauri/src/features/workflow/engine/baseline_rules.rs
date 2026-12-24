use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;

use crate::git::command::run_git;
use crate::types::workflow_run::WorkflowRunRecord;

use super::effects::GateBlockingItem;

const RULE_DIFF_PATHSPECS: &[&str] = &[
    "AGENTS.md",
    "CLAUDE.md",
    "docs/agents",
    "docs/standards",
    "eslint-rules",
    "scripts",
];

pub(super) const BASELINE_ISOLATION_HEADER: &str =
    "Baseline review standard (Auto Retro isolation):";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ChangedRuleFileAdditions {
    pub(super) rel_path: String,
    pub(super) added_ranges: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct BlockingRuleCitation {
    pub(super) rel_path: String,
    pub(super) line: usize,
    pub(super) field: &'static str,
}

pub(super) fn is_valid_git_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn normalize_rel_path(raw: &str) -> String {
    let slash = raw.replace('\\', "/");
    slash.strip_prefix("./").unwrap_or(&slash).to_string()
}

pub(super) fn resolve_git_head_sha(repo_path: &str) -> Option<String> {
    let trimmed = repo_path.trim();
    if !Path::new(trimmed).is_dir() {
        return None;
    }
    let sha = run_git(Path::new(trimmed), &["rev-parse", "HEAD"]).ok()?;
    let sha = sha.trim().to_string();
    is_valid_git_sha(&sha).then_some(sha)
}

pub(super) fn is_rule_asset_path(rel_path: &str) -> bool {
    let normalized = normalize_rel_path(rel_path);
    matches!(normalized.as_str(), "AGENTS.md" | "CLAUDE.md")
        || normalized.starts_with("docs/agents/")
        || normalized.starts_with("docs/standards/")
        || normalized.starts_with("eslint-rules/")
        || normalized.starts_with("scripts/check-")
}

pub(super) fn detect_changed_rule_additions(
    workspace_path: &str,
    base_sha: &str,
) -> Vec<ChangedRuleFileAdditions> {
    let trimmed_ws = workspace_path.trim();
    if !Path::new(trimmed_ws).is_dir() || !is_valid_git_sha(base_sha) {
        return Vec::new();
    }
    let range = format!("{base_sha}..HEAD");
    let mut args = Vec::with_capacity(RULE_DIFF_PATHSPECS.len() + 5);
    args.extend(["diff", "-U0", range.as_str(), "--"]);
    args.extend(RULE_DIFF_PATHSPECS);
    let Ok(diff) = run_git(Path::new(trimmed_ws), &args) else {
        return Vec::new();
    };
    parse_unified_diff_additions(&diff)
}

fn parse_unified_diff_additions(diff: &str) -> Vec<ChangedRuleFileAdditions> {
    static HUNK_RE: OnceLock<Regex> = OnceLock::new();
    let hunk_re = HUNK_RE.get_or_init(|| {
        Regex::new(r"^@@ -\d+(?:,\d+)? \+(?P<start>\d+)(?:,(?P<count>\d+))? @@")
            .expect("valid hunk regex")
    });

    let mut results: Vec<ChangedRuleFileAdditions> = Vec::new();
    let mut current_path: Option<String> = None;
    let mut current_ranges: Vec<(usize, usize)> = Vec::new();

    let flush = |results: &mut Vec<ChangedRuleFileAdditions>,
                 path: &mut Option<String>,
                 ranges: &mut Vec<(usize, usize)>| {
        if let Some(rel_path) = path.take() {
            if !ranges.is_empty() {
                ranges.sort_unstable();
                results.push(ChangedRuleFileAdditions {
                    rel_path,
                    added_ranges: std::mem::take(ranges),
                });
            }
        } else {
            ranges.clear();
        }
    };

    for line in diff.lines() {
        if line.starts_with("diff --git ") {
            flush(&mut results, &mut current_path, &mut current_ranges);
            continue;
        }
        if let Some(rest) = line.strip_prefix("+++ b/") {
            let norm = normalize_rel_path(rest.trim());
            current_path = is_rule_asset_path(&norm).then_some(norm);
            continue;
        }
        if line.starts_with("+++ ") {
            current_path = None;
            continue;
        }
        if current_path.is_none() {
            continue;
        }
        if let Some(caps) = hunk_re.captures(line) {
            let Ok(start) = caps["start"].parse::<usize>() else {
                continue;
            };
            let count = match caps.name("count") {
                Some(m) => {
                    let Ok(parsed) = m.as_str().parse::<usize>() else {
                        continue;
                    };
                    parsed
                }
                None => 1,
            };
            if count == 0 {
                continue;
            }
            let end = start.saturating_add(count - 1);
            current_ranges.push((start, end));
        }
    }
    flush(&mut results, &mut current_path, &mut current_ranges);
    results.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    results
}

pub(super) fn format_baseline_isolation_section(
    base_sha: &str,
    changes: &[ChangedRuleFileAdditions],
) -> String {
    let mut lines = vec![
        BASELINE_ISOLATION_HEADER.to_string(),
        format!("Run baseline commit SHA: {base_sha}"),
        format!("Read baseline rule versions with: git show {base_sha}:<path>"),
    ];
    if changes.is_empty() {
        lines.push(format!(
            "New or modified rule additions in {base_sha}..HEAD: none."
        ));
    } else {
        lines.push(format!(
            "Rules added/modified in this run ({base_sha}..HEAD) — exempt from blocking rework citations:"
        ));
        for file in changes {
            let formatted_ranges = file
                .added_ranges
                .iter()
                .map(|(start, end)| {
                    if start == end {
                        format!("L{start}")
                    } else {
                        format!("L{start}-L{end}")
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("- {}: {}", file.rel_path, formatted_ranges));
        }
    }
    lines.push(format!(
        "Do not cite newly added rule lines above as blocking=true rework findings; cite the baseline version at {base_sha} instead."
    ));
    lines.join("\n")
}

pub(super) fn is_downstream_agent_node(run: &WorkflowRunRecord, node_id: &str) -> bool {
    let nodes = &run.snapshot.execution.workflow.nodes;
    let Some(pos) = nodes.iter().position(|n| n.id == node_id) else {
        return false;
    };
    pos > 0 || nodes[pos].reject_to_node_id.is_some()
}

pub(super) fn build_baseline_isolation_for_node(
    run: &WorkflowRunRecord,
    node_id: &str,
    workspace_path: Option<&str>,
) -> Option<String> {
    if !is_downstream_agent_node(run, node_id) {
        return None;
    }
    let base_sha = run.snapshot.base_commit_sha.as_deref()?;
    let changes = workspace_path
        .map(|ws| detect_changed_rule_additions(ws, base_sha))
        .unwrap_or_default();
    Some(format_baseline_isolation_section(base_sha, &changes))
}

pub(super) fn find_blocking_citing_new_rule(
    workspace_path: &str,
    base_sha: &str,
    items: &[GateBlockingItem],
) -> Option<BlockingRuleCitation> {
    let additions = detect_changed_rule_additions(workspace_path, base_sha);
    if additions.is_empty() {
        return None;
    }
    find_blocking_citing_new_rule_in_additions(&additions, items)
}

pub(super) fn find_blocking_citing_new_rule_in_additions(
    additions: &[ChangedRuleFileAdditions],
    items: &[GateBlockingItem],
) -> Option<BlockingRuleCitation> {
    static CITATION_RE: OnceLock<Regex> = OnceLock::new();
    let re = CITATION_RE.get_or_init(|| {
        Regex::new(
            r"(?P<path>(?:[A-Za-z0-9_.-]+[/\\])*[A-Za-z0-9_.-]+)(?::L|#L|:)(?P<line>[1-9][0-9]*)",
        )
        .expect("valid citation regex")
    });

    for item in items.iter().filter(|i| i.blocking) {
        let fields = [
            ("location", Some(item.location.as_str())),
            ("message", Some(item.message.as_str())),
            ("fixRequirement", item.fix_requirement.as_deref()),
        ];
        for (field, maybe_text) in fields {
            let Some(text) = maybe_text else {
                continue;
            };
            for caps in re.captures_iter(text) {
                let norm_path = normalize_rel_path(&caps["path"]);
                let Ok(line) = caps["line"].parse::<usize>() else {
                    continue;
                };
                if let Some(matched) = resolve_changed_rule_file(additions, &norm_path) {
                    if matched
                        .added_ranges
                        .iter()
                        .any(|(start, end)| line >= *start && line <= *end)
                    {
                        return Some(BlockingRuleCitation {
                            rel_path: matched.rel_path.clone(),
                            line,
                            field,
                        });
                    }
                }
            }
        }
    }
    None
}

fn resolve_changed_rule_file<'a>(
    additions: &'a [ChangedRuleFileAdditions],
    norm_path: &str,
) -> Option<&'a ChangedRuleFileAdditions> {
    if let Some(exact) = additions.iter().find(|entry| entry.rel_path == norm_path) {
        return Some(exact);
    }
    if norm_path.contains('/') {
        return None;
    }
    let mut matches = additions
        .iter()
        .filter(|entry| entry.rel_path.rsplit('/').next() == Some(norm_path));
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}
