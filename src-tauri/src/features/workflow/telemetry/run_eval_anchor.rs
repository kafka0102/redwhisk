use std::collections::HashMap;
use std::sync::OnceLock;

use serde::Deserialize;

use crate::features::workflow::telemetry::run_eval::val_err;
use crate::types::errors::CommandError;
use crate::types::workflow_eval::{RunEvalAnchorOption, RunEvalRecommendationKind};

const ANCHOR_CONFIG_JSON: &str = include_str!("run_eval_anchor_config.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnchorRuleConfig {
    pub id: String,
    pub prefix: String,
    pub anchor_kind: String,
    pub section_header: String,
    pub priority: u8,
    pub is_markdown: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HeadingMarkersConfig {
    pub bracket_open: String,
    pub bracket_close: String,
    pub colon_fullwidth: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RunEvalAnchorConfig {
    pub rules: Vec<AnchorRuleConfig>,
    pub heading_markers: HeadingMarkersConfig,
    pub dedup_phrase_groups: Vec<Vec<String>>,
    pub default_instruction_suffix_zh: String,
    pub default_instruction_suffix_en: String,
}

pub(super) fn anchor_config() -> &'static RunEvalAnchorConfig {
    static CONFIG: OnceLock<RunEvalAnchorConfig> = OnceLock::new();
    CONFIG.get_or_init(|| {
        serde_json::from_str(ANCHOR_CONFIG_JSON)
            .expect("run_eval_anchor_config.json must be valid JSON")
    })
}

pub(super) const DOC_TAIL_ANCHOR_ID: &str = "doc_tail";

pub(super) fn pick_default_instruction_suffix(instruction: &str) -> &'static str {
    let cfg = anchor_config();
    if instruction.chars().any(|c| !c.is_ascii()) {
        &cfg.default_instruction_suffix_zh
    } else {
        &cfg.default_instruction_suffix_en
    }
}

struct ParsedAnchor {
    option: RunEvalAnchorOption,
    insert_idx: usize,
    priority: u8,
    rule_order: usize,
}

fn match_anchor_rule(trimmed: &str) -> Option<(usize, &'static AnchorRuleConfig)> {
    let cfg = anchor_config();
    cfg.rules.iter().enumerate().find(|(_, rule)| {
        if rule.is_markdown {
            trimmed == rule.prefix
                || trimmed.starts_with(&format!("{} ", rule.prefix))
                || trimmed.starts_with(&format!("{}:", rule.prefix))
                || trimmed.starts_with(&format!(
                    "{}{}",
                    rule.prefix, cfg.heading_markers.colon_fullwidth
                ))
        } else {
            trimmed.starts_with(&rule.prefix)
        }
    })
}

fn is_markdown_heading(trimmed: &str) -> bool {
    let hash_count = trimmed.bytes().take_while(|b| *b == b'#').count();
    (1..=6).contains(&hash_count) && trimmed.as_bytes().get(hash_count) == Some(&b' ')
}

fn is_any_section_heading(trimmed: &str) -> bool {
    let markers = &anchor_config().heading_markers;
    match_anchor_rule(trimmed).is_some()
        || (trimmed.starts_with(&markers.bracket_open) && trimmed.contains(&markers.bracket_close))
        || is_markdown_heading(trimmed)
}

fn trimmed_tail_line_count(lines: &[&str]) -> usize {
    let mut end = lines.len();
    while end > 0 && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    end
}

fn scan_anchors(instruction: &str) -> Vec<ParsedAnchor> {
    let lines: Vec<&str> = instruction.lines().collect();
    let mut parsed = Vec::new();
    let mut id_counts: HashMap<&str, usize> = HashMap::new();

    for (idx, line) in lines.iter().enumerate() {
        let Some((rule_order, rule)) = match_anchor_rule(line.trim()) else {
            continue;
        };
        let next_heading = (idx + 1..lines.len())
            .find(|&j| is_any_section_heading(lines[j].trim()))
            .unwrap_or(lines.len());
        let mut insert_idx = next_heading;
        while insert_idx > idx + 1 && lines[insert_idx - 1].trim().is_empty() {
            insert_idx -= 1;
        }
        let count = id_counts.entry(rule.id.as_str()).or_insert(0);
        *count += 1;
        let id = if *count == 1 {
            rule.id.clone()
        } else {
            format!("{}-{count}", rule.id)
        };
        parsed.push(ParsedAnchor {
            option: RunEvalAnchorOption {
                id,
                label: format!("End of {}", rule.section_header),
                desc: format!("Append at the end of {}", rule.section_header),
                insert_line: (insert_idx + 1) as i64,
                recommended: false,
                anchor_kind: rule.anchor_kind.clone(),
                section_header: Some(rule.section_header.clone()),
            },
            insert_idx,
            priority: rule.priority,
            rule_order,
        });
    }

    if let Some((best_pos, _)) = parsed
        .iter()
        .enumerate()
        .min_by_key(|(_, item)| (item.priority, item.rule_order, item.insert_idx))
    {
        parsed[best_pos].option.recommended = true;
    }

    let has_section = !parsed.is_empty();
    let tail_idx = trimmed_tail_line_count(&lines);
    parsed.push(ParsedAnchor {
        option: RunEvalAnchorOption {
            id: DOC_TAIL_ANCHOR_ID.to_string(),
            label: "Document tail".to_string(),
            desc: "Append a new line at the end of the node instruction".to_string(),
            insert_line: (tail_idx + 1) as i64,
            recommended: !has_section,
            anchor_kind: DOC_TAIL_ANCHOR_ID.to_string(),
            section_header: None,
        },
        insert_idx: tail_idx,
        priority: u8::MAX,
        rule_order: usize::MAX,
    });
    parsed
}

pub(super) fn parse_instruction_anchors(instruction: &str) -> Vec<RunEvalAnchorOption> {
    scan_anchors(instruction)
        .into_iter()
        .map(|item| item.option)
        .collect()
}

pub(super) fn resolve_anchor_option<'a>(
    options: &'a [RunEvalAnchorOption],
    anchor_id: Option<&str>,
) -> Result<&'a RunEvalAnchorOption, CommandError> {
    match anchor_id {
        None => options
            .iter()
            .find(|opt| opt.recommended)
            .or_else(|| options.iter().find(|opt| opt.id == DOC_TAIL_ANCHOR_ID))
            .ok_or_else(|| val_err("runEvalInvalidAnchor", "No valid anchor option available.")),
        Some(requested) => options
            .iter()
            .find(|opt| opt.id == requested)
            .ok_or_else(|| {
                val_err(
                    "runEvalInvalidAnchor",
                    format!("Anchor '{requested}' is not valid for this node instruction."),
                )
            }),
    }
}

pub(super) fn insert_snippet_at_anchor(
    instruction: &str,
    snippet: &str,
    anchor_id: &str,
) -> Result<(String, bool), CommandError> {
    let trimmed_snippet = snippet.trim();
    if trimmed_snippet.is_empty() || instruction.contains(trimmed_snippet) {
        return Ok((instruction.to_string(), false));
    }
    if instruction.trim().is_empty() {
        return Ok((trimmed_snippet.to_string(), true));
    }
    if anchor_id == DOC_TAIL_ANCHOR_ID {
        return Ok((
            format!("{}\n{trimmed_snippet}", instruction.trim_end()),
            true,
        ));
    }
    let anchors = scan_anchors(instruction);
    let target = anchors
        .iter()
        .find(|item| item.option.id == anchor_id)
        .ok_or_else(|| {
            val_err(
                "runEvalInvalidAnchor",
                format!("Anchor '{anchor_id}' is not valid for this node instruction."),
            )
        })?;
    let lines: Vec<&str> = instruction.lines().collect();
    let mut out = Vec::with_capacity(lines.len() + trimmed_snippet.lines().count());
    out.extend_from_slice(&lines[..target.insert_idx]);
    out.extend(trimmed_snippet.lines());
    out.extend_from_slice(&lines[target.insert_idx..]);
    Ok((out.join("\n"), true))
}

pub(super) fn default_instruction_already_satisfied(
    instruction: &str,
    default_suffix: &str,
) -> bool {
    let trimmed_suffix = default_suffix.trim();
    if !trimmed_suffix.is_empty() && instruction.contains(trimmed_suffix) {
        return true;
    }
    let lower = instruction.to_lowercase();
    anchor_config().dedup_phrase_groups.iter().any(|group| {
        !group.is_empty()
            && group
                .iter()
                .all(|phrase| lower.contains(&phrase.to_lowercase()))
    })
}

pub(super) fn build_anchor_position_info(anchor: &RunEvalAnchorOption) -> (&'static str, String) {
    if anchor.id == DOC_TAIL_ANCHOR_ID {
        (
            "doc_tail",
            format!("Append at document tail (line {})", anchor.insert_line),
        )
    } else {
        let header = anchor
            .section_header
            .as_deref()
            .unwrap_or(anchor.label.as_str());
        if anchor.recommended {
            (
                "anchor_recommended",
                format!(
                    "Recommended anchor at {header} (line {})",
                    anchor.insert_line
                ),
            )
        } else {
            (
                "anchor_selected",
                format!("Selected anchor at {header} (line {})", anchor.insert_line),
            )
        }
    }
}

pub(super) fn field_key_for_kind(kind: RunEvalRecommendationKind) -> &'static str {
    match kind {
        RunEvalRecommendationKind::IncreaseMaxReworks => "max_reworks",
        RunEvalRecommendationKind::EnableRequireConfirmAfter => "require_confirm_after",
        RunEvalRecommendationKind::AppendNodeInstruction => "instruction",
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => "max_dispatch_rounds",
    }
}

pub(super) fn field_label_for_kind(kind: RunEvalRecommendationKind) -> &'static str {
    match kind {
        RunEvalRecommendationKind::IncreaseMaxReworks => "Max reworks (maxReworks)",
        RunEvalRecommendationKind::EnableRequireConfirmAfter => {
            "Confirm after completion (requireConfirmAfter)"
        }
        RunEvalRecommendationKind::AppendNodeInstruction => "Node instruction (instruction)",
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => {
            "Max dispatch rounds (maxDispatchRounds)"
        }
    }
}

pub(super) fn impact_info_for_kind(
    kind: RunEvalRecommendationKind,
) -> (&'static str, &'static str) {
    match kind {
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => (
            "team_template",
            "Updates only the global team template maxDispatchRounds for future runs; historical Run snapshots are never modified.",
        ),
        _ => (
            "workflow_template",
            "Updates only the global workflow template field for future runs; historical Run snapshots are never modified.",
        ),
    }
}

pub(super) fn default_trigger_reason_for_kind(kind: RunEvalRecommendationKind) -> &'static str {
    match kind {
        RunEvalRecommendationKind::IncreaseMaxReworks => {
            "Node triggered rework with low maxReworks limit"
        }
        RunEvalRecommendationKind::EnableRequireConfirmAfter => {
            "Node experienced high friction or failure signals"
        }
        RunEvalRecommendationKind::AppendNodeInstruction => {
            "Node experienced tool failures or rework signals"
        }
        RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds => {
            "Directive ping-pong circuit breaker tripped"
        }
    }
}
