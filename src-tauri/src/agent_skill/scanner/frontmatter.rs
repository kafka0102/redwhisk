#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSkillFrontmatter {
    pub name: String,
    pub description: Option<String>,
    pub user_invocable: bool,
    pub disable_model_invocation: bool,
}

pub fn parse_skill_frontmatter(contents: &str, fallback_name: &str) -> ParsedSkillFrontmatter {
    let mut result = ParsedSkillFrontmatter {
        name: fallback_name.to_string(),
        description: None,
        user_invocable: true,
        disable_model_invocation: false,
    };

    let Some(fm_lines) = extract_frontmatter_lines(contents) else {
        return result;
    };

    let mut idx = 0;
    while idx < fm_lines.len() {
        let line = fm_lines[idx];
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            idx += 1;
            continue;
        }
        // Ignore nested indented keys (for example under `metadata:`) so they
        // cannot overwrite top-level `name` or `description`.
        if line.starts_with(' ') || line.starts_with('\t') {
            idx += 1;
            continue;
        }
        let Some((raw_key, raw_rest)) = line.split_once(':') else {
            idx += 1;
            continue;
        };

        match raw_key.trim() {
            "name" => {
                let candidate = unquote_scalar(raw_rest);
                if !candidate.is_empty() {
                    result.name = candidate.to_string();
                }
                idx += 1;
            }
            "description" => {
                if is_yaml_block_scalar(raw_rest) {
                    let (description, next_idx) = collect_block_scalar(&fm_lines, idx + 1);
                    result.description = description;
                    idx = next_idx;
                } else {
                    result.description = normalize_summary(unquote_scalar(raw_rest));
                    idx += 1;
                }
            }
            "user-invocable" => {
                let value = unquote_scalar(raw_rest);
                if value.eq_ignore_ascii_case("false") {
                    result.user_invocable = false;
                } else if value.eq_ignore_ascii_case("true") {
                    result.user_invocable = true;
                }
                idx += 1;
            }
            "disable-model-invocation" => {
                let value = unquote_scalar(raw_rest);
                if value.eq_ignore_ascii_case("true") {
                    result.disable_model_invocation = true;
                } else if value.eq_ignore_ascii_case("false") {
                    result.disable_model_invocation = false;
                }
                idx += 1;
            }
            _ => {
                idx += 1;
            }
        }
    }

    result
}

fn extract_frontmatter_lines(contents: &str) -> Option<Vec<&str>> {
    let mut lines = contents.lines();
    let first = lines.next()?.trim_start_matches('\u{feff}').trim();
    if first != "---" {
        return None;
    }

    let mut fm_lines = Vec::new();
    for line in lines {
        if line.trim() == "---" {
            return Some(fm_lines);
        }
        fm_lines.push(line);
    }

    None
}

fn is_yaml_block_scalar(raw_rest: &str) -> bool {
    let trimmed = raw_rest.trim();
    let Some(first) = trimmed.chars().next() else {
        return false;
    };
    if first != '|' && first != '>' {
        return false;
    }

    let after_indicator = trimmed[first.len_utf8()..]
        .split('#')
        .next()
        .unwrap_or_default()
        .trim();
    after_indicator
        .chars()
        .all(|ch| ch == '-' || ch == '+' || ch.is_ascii_digit())
}

fn collect_block_scalar(fm_lines: &[&str], start_idx: usize) -> (Option<String>, usize) {
    let mut words = Vec::new();
    let mut idx = start_idx;
    while idx < fm_lines.len() {
        let line = fm_lines[idx];
        if line.trim().is_empty() {
            idx += 1;
            continue;
        }
        if !line.starts_with(' ') && !line.starts_with('\t') {
            break;
        }
        words.extend(line.split_whitespace());
        idx += 1;
    }

    if words.is_empty() {
        (None, idx)
    } else {
        (Some(words.join(" ")), idx)
    }
}

fn normalize_summary(raw: &str) -> Option<String> {
    let joined = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

fn unquote_scalar(value: &str) -> &str {
    let trimmed = value.trim();
    if trimmed.len() >= 2 {
        let bytes = trimmed.as_bytes();
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'\'' && last == b'\'') || (first == b'"' && last == b'"') {
            return trimmed[1..trimmed.len() - 1].trim();
        }
    }
    trimmed
}
