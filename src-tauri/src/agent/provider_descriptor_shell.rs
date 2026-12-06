//! Shell 参数转义与保留引号分词辅助（供 TUI snapshot / resume 命令构造使用）。

pub(crate) fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

pub(super) fn shell_quote_arg_if_needed(value: &str) -> String {
    let is_safe_bare = !value.is_empty()
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'-' | b'_' | b'.' | b'/' | b':' | b'@' | b'+' | b'=')
        });
    if is_safe_bare {
        value.to_string()
    } else {
        shell_single_quote(value)
    }
}

pub(super) fn split_shell_tokens_preserving_quotes(command: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut chars = command.chars().peekable();
    let mut in_single = false;
    let mut in_double = false;

    while let Some(ch) = chars.next() {
        if in_single {
            current.push(ch);
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }

        if in_double {
            current.push(ch);
            if ch == '\\' {
                if let Some(escaped) = chars.next() {
                    current.push(escaped);
                }
            } else if ch == '"' {
                in_double = false;
            }
            continue;
        }

        if ch.is_ascii_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            continue;
        }

        current.push(ch);
        match ch {
            '\'' => in_single = true,
            '"' => in_double = true,
            '\\' => {
                if let Some(escaped) = chars.next() {
                    current.push(escaped);
                }
            }
            _ => {}
        }
    }

    if !current.is_empty() {
        tokens.push(current);
    }

    tokens
}

pub(super) fn command_has_arg(command: &str, arg: &str) -> bool {
    split_shell_tokens_preserving_quotes(command)
        .iter()
        .any(|part| part == arg)
}

pub(super) fn command_has_arg_or_equals(command: &str, arg: &str) -> bool {
    split_shell_tokens_preserving_quotes(command)
        .iter()
        .any(|part| {
            part == arg
                || part
                    .strip_prefix(arg)
                    .is_some_and(|suffix| suffix.starts_with('='))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_quote_arg_if_needed_preserves_safe_names_and_quotes_special_chars() {
        assert_eq!(shell_quote_arg_if_needed("gpt-5.5"), "gpt-5.5");
        assert_eq!(shell_quote_arg_if_needed("sonnet"), "sonnet");
        assert_eq!(shell_quote_arg_if_needed("grok-4"), "grok-4");
        assert_eq!(
            shell_quote_arg_if_needed("opencode/glm-5-free"),
            "opencode/glm-5-free"
        );
        assert_eq!(
            shell_quote_arg_if_needed("Orchestrator (Neon)"),
            "'Orchestrator (Neon)'"
        );
        assert_eq!(
            shell_quote_arg_if_needed("it's (test) $HOME"),
            "'it'\"'\"'s (test) $HOME'"
        );
    }

    #[test]
    fn split_shell_tokens_preserving_quotes_handles_spaces_nested_quotes_and_keywords() {
        assert_eq!(
            split_shell_tokens_preserving_quotes(
                "  agy   --dangerously-skip-permissions  --model  'Orchestrator (Neon)'  "
            ),
            vec![
                "agy",
                "--dangerously-skip-permissions",
                "--model",
                "'Orchestrator (Neon)'",
            ]
        );
        assert_eq!(
            split_shell_tokens_preserving_quotes("agy --model 'it'\"'\"'s' --mode plan"),
            vec!["agy", "--model", "'it'\"'\"'s'", "--mode", "plan"]
        );
        assert_eq!(
            split_shell_tokens_preserving_quotes("agy --model 'Model acp (Beta)' acp"),
            vec!["agy", "--model", "'Model acp (Beta)'", "acp"]
        );
        assert_eq!(
            split_shell_tokens_preserving_quotes("agy --model \"Model \\\"v2\\\" acp\""),
            vec!["agy", "--model", "\"Model \\\"v2\\\" acp\""]
        );
    }
}
