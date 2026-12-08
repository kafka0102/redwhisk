use std::collections::HashSet;

use crate::types::agent_skill::AgentSkillRecord;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSkillMention {
    pub name: String,
    pub path: String,
    pub disable_model_invocation: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillMentionSpan {
    pub start: usize,
    pub end: usize,
    pub skill: ResolvedSkillMention,
}

/// Scans `text` for explicit `$skill` tokens and resolves them against `available_skills`.
///
/// Only ASCII `$` preceded by start-of-text or whitespace is recognized.
/// Currency-like amounts, paths (`$HOME/bin`), `user_invocable == false`, and unindexed
/// tokens are ignored without error.
pub fn extract_resolved_skill_mentions(
    text: &str,
    available_skills: &[AgentSkillRecord],
) -> (Vec<SkillMentionSpan>, Vec<ResolvedSkillMention>) {
    let spans = scan_mentions_with_lookup(text, |token| {
        available_skills
            .iter()
            .find(|skill| skill.user_invocable && skill.name.eq_ignore_ascii_case(token))
            .map(|skill| ResolvedSkillMention {
                name: skill.name.clone(),
                path: skill.path.clone(),
                disable_model_invocation: skill.disable_model_invocation,
            })
    });

    let mut seen = HashSet::new();
    let mut resolved = Vec::new();
    for span in &spans {
        if seen.insert(span.skill.name.to_ascii_lowercase()) {
            resolved.push(span.skill.clone());
        }
    }
    (spans, resolved)
}

/// Scans `text` for `$skill` spans matching pre-resolved skills (preserving order).
pub(crate) fn scan_resolved_skill_spans(
    text: &str,
    resolved_skills: &[ResolvedSkillMention],
) -> Vec<SkillMentionSpan> {
    if resolved_skills.is_empty() {
        return Vec::new();
    }
    scan_mentions_with_lookup(text, |token| {
        resolved_skills
            .iter()
            .find(|skill| skill.name.eq_ignore_ascii_case(token))
            .cloned()
    })
}

/// Appends hidden English ASCII `SKILL.md` instructions for ACP / OpenCode wire payloads.
pub fn append_skill_instructions(
    wire_text: &str,
    resolved_skills: &[ResolvedSkillMention],
) -> String {
    if resolved_skills.is_empty() {
        return wire_text.to_string();
    }
    let mut output = String::with_capacity(wire_text.len() + resolved_skills.len() * 64 + 96);
    output.push_str(wire_text);
    output.push_str(
        "\n\n[Explicitly invoked skills — read the referenced SKILL.md instructions before answering]",
    );
    for skill in resolved_skills {
        output.push_str("\n- $");
        output.push_str(&skill.name);
        output.push_str(": ");
        output.push_str(&skill.path);
    }
    output
}

fn scan_mentions_with_lookup(
    text: &str,
    lookup: impl Fn(&str) -> Option<ResolvedSkillMention>,
) -> Vec<SkillMentionSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut pos = 0;

    while pos < bytes.len() {
        if bytes[pos] != b'$' {
            pos += 1;
            continue;
        }
        let valid_left = pos == 0
            || text[..pos]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);
        if !valid_left {
            pos += 1;
            continue;
        }

        let token_start = pos + 1;
        let mut end = token_start;
        while end < bytes.len() && is_skill_token_byte(bytes[end]) {
            end += 1;
        }
        if end == token_start {
            pos += 1;
            continue;
        }
        if end < bytes.len() && matches!(bytes[end], b'/' | b'\\') {
            pos = end + 1;
            continue;
        }

        let token = &text[token_start..end];
        if !token.bytes().any(|b| b.is_ascii_alphabetic()) || is_currency_like_token(token) {
            pos = end;
            continue;
        }

        if let Some(skill) = lookup(token) {
            spans.push(SkillMentionSpan {
                start: pos,
                end,
                skill,
            });
        }
        pos = end;
    }

    spans
}

fn is_skill_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-')
}

fn is_currency_like_token(token: &str) -> bool {
    let stripped = token.trim_end_matches(|c| matches!(c, '.' | ':'));
    let core = stripped.strip_prefix('.').unwrap_or(stripped);
    let bytes = core.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_digit() {
        return false;
    }
    let mut idx = 0;
    while idx < bytes.len() && (bytes[idx].is_ascii_digit() || matches!(bytes[idx], b'.' | b'_')) {
        idx += 1;
    }
    if idx == bytes.len() {
        return true;
    }
    match &bytes[idx..] {
        [b'k' | b'K' | b'm' | b'M' | b'b' | b'B' | b't' | b'T'] => true,
        [b'e' | b'E', rest @ ..] if !rest.is_empty() && rest.iter().all(u8::is_ascii_digit) => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_skill::AgentSkillScope;

    fn sample_skill(
        name: &str,
        path: &str,
        user_invocable: bool,
        disable_model_invocation: bool,
    ) -> AgentSkillRecord {
        AgentSkillRecord {
            name: name.to_string(),
            path: path.to_string(),
            agent_type: AgentType::Codex,
            scope: AgentSkillScope::Project,
            project_id: Some(1),
            source_root: "/repo/.agents/skills".to_string(),
            description: None,
            user_invocable,
            disable_model_invocation,
            overrides_global: false,
        }
    }

    #[test]
    fn extracts_valid_skill_mentions_and_ignores_currency_paths_and_embedded_dollars() {
        let skills = vec![sample_skill(
            "tdd",
            "/repo/.agents/skills/tdd/SKILL.md",
            true,
            false,
        )];
        let text = "$tdd check $50 $10k. ($5) $HOME/bin foo$tdd ¥tdd and   $TDD";

        let (spans, resolved) = extract_resolved_skill_mentions(text, &skills);
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[0].start, 0);
        assert_eq!(spans[0].end, 4);
        assert_eq!(spans[1].skill.name, "tdd");
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].name, "tdd");
        assert_eq!(resolved[0].path, "/repo/.agents/skills/tdd/SKILL.md");
    }

    #[test]
    fn currency_filter_excludes_amounts_but_allows_digit_prefixed_skill_names() {
        let skills = vec![
            sample_skill("10k", "/repo/.agents/skills/10k/SKILL.md", true, false),
            sample_skill("2fa", "/repo/.agents/skills/2fa/SKILL.md", true, false),
            sample_skill("5e3", "/repo/.agents/skills/5e3/SKILL.md", true, false),
        ];
        let text = "Budget $10k. $.99 $1.5M $5e3 vs $2fa";

        let (spans, resolved) = extract_resolved_skill_mentions(text, &skills);
        assert_eq!(spans.len(), 1);
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].name, "2fa");
    }

    #[test]
    fn skips_skills_with_user_invocable_false() {
        let skills = vec![sample_skill(
            "internal-only",
            "/repo/.agents/skills/internal-only/SKILL.md",
            false,
            false,
        )];

        let (spans, resolved) = extract_resolved_skill_mentions("$internal-only run", &skills);
        assert!(spans.is_empty());
        assert!(resolved.is_empty());
    }

    #[test]
    fn matches_case_insensitively_and_deduplicates_preserving_first_order() {
        let skills = vec![
            sample_skill("Beta", "/repo/.agents/skills/beta/SKILL.md", true, false),
            sample_skill("tdd", "/repo/.agents/skills/tdd/SKILL.md", true, true),
        ];

        let (spans, resolved) =
            extract_resolved_skill_mentions("$beta then $tdd then $BETA", &skills);
        assert_eq!(spans.len(), 3);
        let names: Vec<&str> = resolved.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["Beta", "tdd"]);
        assert!(resolved[1].disable_model_invocation);
    }

    #[test]
    fn ignores_unindexed_tokens_and_slash_suffix_paths_without_error() {
        let skills = vec![
            sample_skill("tdd", "/repo/.agents/skills/tdd/SKILL.md", true, false),
            sample_skill("HOME", "/repo/.agents/skills/home/SKILL.md", true, false),
        ];
        let (spans, resolved) = extract_resolved_skill_mentions(
            "$PATH $unknown_skill $HOME/bin $HOME\\win stay literal",
            &skills,
        );
        assert!(spans.is_empty());
        assert!(resolved.is_empty());
    }

    #[test]
    fn append_skill_instructions_returns_original_when_empty_and_appends_english_block_when_non_empty(
    ) {
        assert_eq!(append_skill_instructions("hello world", &[]), "hello world");

        let resolved = vec![
            ResolvedSkillMention {
                name: "tdd".to_string(),
                path: "/repo/.agents/skills/tdd/SKILL.md".to_string(),
                disable_model_invocation: false,
            },
            ResolvedSkillMention {
                name: "review".to_string(),
                path: "/repo/.agents/skills/review/SKILL.md".to_string(),
                disable_model_invocation: true,
            },
        ];

        let output = append_skill_instructions("run $tdd and $review", &resolved);
        assert_eq!(
            output,
            "run $tdd and $review\n\n[Explicitly invoked skills — read the referenced SKILL.md instructions before answering]\n- $tdd: /repo/.agents/skills/tdd/SKILL.md\n- $review: /repo/.agents/skills/review/SKILL.md"
        );
    }
}
