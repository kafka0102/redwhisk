use std::collections::{HashMap, HashSet};

use super::ParsedAntigravityModel;

const EFFORT_ORDER: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];

pub(super) fn parse_antigravity_models_output(stdout: &str) -> Vec<ParsedAntigravityModel> {
    let mut seen_raw_ids = HashSet::new();
    let mut index_by_base_id: HashMap<String, usize> = HashMap::new();
    let mut models: Vec<ParsedAntigravityModel> = Vec::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (raw_id, raw_label) = match trimmed.split_once('\t') {
            Some((id, label)) => (id.trim(), non_empty_trimmed(label)),
            None => match trimmed.split_once(char::is_whitespace) {
                Some((id, label)) => (id.trim(), non_empty_trimmed(label)),
                None => (trimmed, None),
            },
        };
        if raw_id.is_empty() || raw_id.contains(char::is_whitespace) || raw_id.ends_with(':') {
            continue;
        }
        if !seen_raw_ids.insert(raw_id.to_string()) {
            continue;
        }

        let (base_id, base_label, effort) = split_effort_variant(raw_id, raw_label);
        let idx = match index_by_base_id.get(&base_id).copied() {
            Some(existing) => existing,
            None => {
                let next = models.len();
                index_by_base_id.insert(base_id.clone(), next);
                models.push(ParsedAntigravityModel {
                    model_id: base_id,
                    display_name: None,
                    default_reasoning_effort: None,
                    supported_reasoning_efforts: Vec::new(),
                    variant_ids: Vec::new(),
                    variant_labels: Vec::new(),
                });
                next
            }
        };

        let entry = &mut models[idx];
        if entry.display_name.is_none() {
            entry.display_name = base_label;
        }
        if !entry.variant_ids.iter().any(|id| id == raw_id) {
            entry.variant_ids.push(raw_id.to_string());
        }
        if let Some(label) = raw_label {
            if !entry.variant_labels.iter().any(|item| item == label) {
                entry.variant_labels.push(label.to_string());
            }
        }
        if let Some(eff) = effort {
            if !entry
                .supported_reasoning_efforts
                .iter()
                .any(|item| item == &eff)
            {
                entry.supported_reasoning_efforts.push(eff);
            }
        }
    }

    for entry in &mut models {
        if entry.supported_reasoning_efforts.is_empty() {
            continue;
        }
        let default_effort = pick_default_effort(&entry.supported_reasoning_efforts);
        entry
            .supported_reasoning_efforts
            .sort_by_key(|effort| effort_sort_rank(effort));
        entry.default_reasoning_effort = Some(default_effort);
    }

    models
}

fn non_empty_trimmed(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then_some(trimmed)
}

fn split_effort_variant(
    raw_id: &str,
    raw_label: Option<&str>,
) -> (String, Option<String>, Option<String>) {
    if let Some(label) = raw_label {
        if let Some((id_prefix, id_effort)) = split_id_effort_suffix(raw_id, true) {
            if let Some((label_prefix, label_effort)) = split_label_effort_suffix(label) {
                if id_effort == label_effort {
                    return (
                        id_prefix.to_string(),
                        Some(label_prefix.to_string()),
                        Some(id_effort.to_string()),
                    );
                }
            }
        }
        return (raw_id.to_string(), Some(label.to_string()), None);
    }

    if let Some((id_prefix, id_effort)) = split_id_effort_suffix(raw_id, false) {
        return (id_prefix.to_string(), None, Some(id_effort.to_string()));
    }
    (raw_id.to_string(), None, None)
}

fn split_id_effort_suffix(raw_id: &str, include_extended: bool) -> Option<(&str, &'static str)> {
    let dash = raw_id.rfind('-')?;
    let prefix = raw_id.get(..dash)?.trim_end();
    if prefix.is_empty() {
        return None;
    }
    let suffix = raw_id.get(dash + 1..)?;
    let effort = match suffix.to_ascii_lowercase().as_str() {
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" => "xhigh",
        "none" if include_extended => "none",
        "max" if include_extended => "max",
        _ => return None,
    };
    Some((prefix, effort))
}

fn split_label_effort_suffix(label: &str) -> Option<(&str, &'static str)> {
    let trimmed = label.trim();
    if !trimmed.ends_with(')') {
        return None;
    }
    let open = trimmed.rfind('(')?;
    let prefix = trimmed.get(..open)?.trim_end();
    if prefix.is_empty() {
        return None;
    }
    let suffix = trimmed[open..]
        .trim_matches(|c| c == '(' || c == ')')
        .trim()
        .to_ascii_lowercase();
    let effort = match suffix.as_str() {
        "none" => "none",
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" | "extra" => "xhigh",
        "max" => "max",
        _ => return None,
    };
    Some((prefix, effort))
}

fn effort_sort_rank(effort: &str) -> usize {
    EFFORT_ORDER
        .iter()
        .position(|candidate| *candidate == effort)
        .unwrap_or(EFFORT_ORDER.len())
}

fn pick_default_effort(raw_efforts: &[String]) -> String {
    if let Some(first) = raw_efforts.first() {
        if first != "low" && first != "none" {
            return first.clone();
        }
    }
    if raw_efforts.iter().any(|effort| effort == "medium") {
        return "medium".to_string();
    }
    if raw_efforts.iter().any(|effort| effort == "high") {
        return "high".to_string();
    }
    let mut sorted = raw_efforts.to_vec();
    sorted.sort_by_key(|effort| effort_sort_rank(effort));
    sorted.into_iter().next().unwrap_or_default()
}
