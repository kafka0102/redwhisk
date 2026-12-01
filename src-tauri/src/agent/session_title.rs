const MAX_OSC_TITLE_BYTES: usize = 512;
const MAX_OSC_CODE_BYTES: usize = 8;
const MAX_AUTO_SESSION_TITLE_CHARS: usize = 80;
const MAX_PROMPT_SESSION_TITLE_CHARS: usize = 40;

const SPINNER_SYMBOLS: &[char] = &['✳', '●', '◐', '◓', '◑', '◒', '•'];

#[derive(Debug, Clone, PartialEq, Eq)]
enum OscScannerState {
    Ground,
    Esc,
    OscCode {
        buf: [u8; MAX_OSC_CODE_BYTES],
        len: usize,
    },
    OscTitle {
        buf: Vec<u8>,
        esc_pending: bool,
    },
}

/// Pure byte-stream scanner for OSC 0/2 terminal window title sequences across chunks.
/// Supports BEL (`\x07`) and ST (`\x1b\\`), ignores non-title OSC codes (e.g. 7/8/10/11/12),
/// and drops oversized (>512B) frames safely without blocking subsequent frames.
#[derive(Debug, Clone)]
pub struct OscTitleScanner {
    state: OscScannerState,
}

impl Default for OscTitleScanner {
    fn default() -> Self {
        Self::new()
    }
}

impl OscTitleScanner {
    pub fn new() -> Self {
        Self {
            state: OscScannerState::Ground,
        }
    }

    pub fn feed(&mut self, chunk: &[u8]) -> Option<String> {
        self.feed_titles(chunk).pop()
    }

    pub fn feed_titles(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut titles = Vec::new();
        for &byte in chunk {
            let state = std::mem::replace(&mut self.state, OscScannerState::Ground);
            self.state = match state {
                OscScannerState::Ground => {
                    if byte == 0x1b {
                        OscScannerState::Esc
                    } else {
                        OscScannerState::Ground
                    }
                }
                OscScannerState::Esc => match byte {
                    b']' => OscScannerState::OscCode {
                        buf: [0; MAX_OSC_CODE_BYTES],
                        len: 0,
                    },
                    0x1b => OscScannerState::Esc,
                    _ => OscScannerState::Ground,
                },
                OscScannerState::OscCode { mut buf, len } => match byte {
                    b'0'..=b'9' => {
                        if len < MAX_OSC_CODE_BYTES {
                            buf[len] = byte;
                            OscScannerState::OscCode { buf, len: len + 1 }
                        } else {
                            OscScannerState::Ground
                        }
                    }
                    b';' => match &buf[..len] {
                        b"0" | b"2" => OscScannerState::OscTitle {
                            buf: Vec::new(),
                            esc_pending: false,
                        },
                        _ => OscScannerState::Ground,
                    },
                    0x1b => OscScannerState::Esc,
                    _ => OscScannerState::Ground,
                },
                OscScannerState::OscTitle {
                    mut buf,
                    esc_pending,
                } => {
                    if esc_pending {
                        match byte {
                            b'\\' => {
                                titles.push(String::from_utf8_lossy(&buf).into_owned());
                                OscScannerState::Ground
                            }
                            b']' => OscScannerState::OscCode {
                                buf: [0; MAX_OSC_CODE_BYTES],
                                len: 0,
                            },
                            0x1b => OscScannerState::OscTitle {
                                buf,
                                esc_pending: true,
                            },
                            _ => OscScannerState::Ground,
                        }
                    } else {
                        match byte {
                            0x07 => {
                                titles.push(String::from_utf8_lossy(&buf).into_owned());
                                OscScannerState::Ground
                            }
                            0x1b => OscScannerState::OscTitle {
                                buf,
                                esc_pending: true,
                            },
                            other => {
                                if buf.len() >= MAX_OSC_TITLE_BYTES {
                                    OscScannerState::Ground
                                } else {
                                    buf.push(other);
                                    OscScannerState::OscTitle {
                                        buf,
                                        esc_pending: false,
                                    }
                                }
                            }
                        }
                    }
                }
            };
        }
        titles
    }
}

fn is_leading_spinner_or_space(ch: char) -> bool {
    ch.is_whitespace() || ('\u{2800}'..='\u{28FF}').contains(&ch) || SPINNER_SYMBOLS.contains(&ch)
}

fn strip_controls_and_collapse_whitespace(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\n' | '\r' | '\t') {
            cleaned.push(' ');
        } else if !ch.is_control() {
            cleaned.push(ch);
        }
    }
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_bare_cli_name(lower: &str) -> bool {
    matches!(
        lower,
        "codex" | "claude" | "claude code" | "grok" | "opencode" | "agy" | "antigravity"
    )
}

fn is_status_noise(lower: &str) -> bool {
    let trimmed = lower.trim_end_matches(['.', '…']).trim();
    matches!(trimmed, "working" | "thinking" | "idle" | "loading")
}

fn is_bare_path(text: &str) -> bool {
    if text.starts_with('/') || text.starts_with("~/") {
        return true;
    }
    let bytes = text.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

/// Sanitizes an automatically captured title from OSC or JSON protocol events.
/// Strips control characters and leading spinner/Braille symbols, collapses whitespace,
/// rejects bare CLI names, status words, and bare paths, and truncates to <= 80 chars.
pub fn sanitize_auto_session_title(raw: &str) -> Option<String> {
    let collapsed = strip_controls_and_collapse_whitespace(raw);
    let stripped = collapsed.trim_start_matches(is_leading_spinner_or_space);
    let normalized = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return None;
    }
    let lower = normalized.to_ascii_lowercase();
    if is_bare_cli_name(&lower) || is_status_noise(&lower) || is_bare_path(&normalized) {
        return None;
    }
    let truncated = normalized
        .chars()
        .take(MAX_AUTO_SESSION_TITLE_CHARS)
        .collect::<String>()
        .trim_end()
        .to_string();
    (!truncated.is_empty()).then_some(truncated)
}

/// Summarizes the first non-empty line of a user's first prompt into a session title
/// (collapsed whitespace, <= 40 chars with trailing `…` when truncated).
pub fn summarize_first_prompt_title(prompt: &str) -> Option<String> {
    let first_line = prompt
        .lines()
        .map(strip_controls_and_collapse_whitespace)
        .find(|line| !line.is_empty())?;
    let char_count = first_line.chars().count();
    if char_count <= MAX_PROMPT_SESSION_TITLE_CHARS {
        return Some(first_line);
    }
    let prefix = first_line
        .chars()
        .take(MAX_PROMPT_SESSION_TITLE_CHARS - 1)
        .collect::<String>()
        .trim_end()
        .to_string();
    if prefix.is_empty() {
        None
    } else {
        Some(format!("{prefix}…"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn osc_title_scanner_handles_split_chunks_and_noise() {
        let mut scanner = OscTitleScanner::new();
        assert_eq!(scanner.feed(b"\x1b]0;Fix auth"), None);
        assert_eq!(
            scanner.feed(b" token\x07"),
            Some("Fix auth token".to_string())
        );

        assert_eq!(
            scanner.feed(b"\x1b]2;Refactor parser\x1b\\"),
            Some("Refactor parser".to_string())
        );
        // Split ST terminator across chunks
        assert_eq!(scanner.feed(b"\x1b]2;Split ST\x1b"), None);
        assert_eq!(scanner.feed(b"\\"), Some("Split ST".to_string()));

        // Ignore OSC 10/11/12/7/8
        assert_eq!(scanner.feed(b"\x1b]10;rgb:ffff/ffff/ffff\x07"), None);
        assert_eq!(scanner.feed(b"\x1b]11;rgb:0000/0000/0000\x07"), None);
        assert_eq!(scanner.feed(b"\x1b]12;rgb:aaaa/aaaa/aaaa\x1b\\"), None);
        assert_eq!(scanner.feed(b"\x1b]7;file://host/tmp\x07"), None);
        assert_eq!(scanner.feed(b"\x1b]8;;https://example.com\x07"), None);

        // Oversized (>512B) frame dropped without blocking later valid frames
        let oversized = format!("\x1b]0;{}\x07", "a".repeat(600));
        assert_eq!(scanner.feed(oversized.as_bytes()), None);
        assert_eq!(
            scanner.feed(b"\x1b]0;Recovered title\x07"),
            Some("Recovered title".to_string())
        );

        // Exactly 512B frame succeeds
        let exact = format!("\x1b]0;{}\x07", "b".repeat(512));
        assert_eq!(scanner.feed(exact.as_bytes()), Some("b".repeat(512)));
    }

    #[test]
    fn sanitize_auto_session_title_filters_spinners_and_noise() {
        assert_eq!(sanitize_auto_session_title(""), None);
        assert_eq!(sanitize_auto_session_title("   \t\n  "), None);
        assert_eq!(sanitize_auto_session_title("⠋ Working..."), None);
        assert_eq!(sanitize_auto_session_title("✳ thinking…"), None);
        assert_eq!(sanitize_auto_session_title("Idle"), None);
        assert_eq!(sanitize_auto_session_title("loading"), None);
        assert_eq!(sanitize_auto_session_title("claude"), None);
        assert_eq!(sanitize_auto_session_title("Claude Code"), None);
        assert_eq!(sanitize_auto_session_title("Codex"), None);
        assert_eq!(sanitize_auto_session_title("grok"), None);
        assert_eq!(sanitize_auto_session_title("opencode"), None);
        assert_eq!(sanitize_auto_session_title("agy"), None);
        assert_eq!(sanitize_auto_session_title("antigravity"), None);
        assert_eq!(sanitize_auto_session_title("~/workspace/project"), None);
        assert_eq!(sanitize_auto_session_title("/usr/local/bin"), None);
        assert_eq!(sanitize_auto_session_title("C:\\Users\\dev\\repo"), None);
        assert_eq!(
            sanitize_auto_session_title("⠋ ✳  Fix   login\x00 race   condition "),
            Some("Fix login race condition".to_string())
        );

        let long_title = "x".repeat(95);
        let sanitized = sanitize_auto_session_title(&long_title).expect("truncated title");
        assert_eq!(sanitized.chars().count(), 80);
    }

    #[test]
    fn summarize_first_prompt_title_uses_first_non_empty_line_and_truncates() {
        assert_eq!(summarize_first_prompt_title("\n   \t  \n"), None);
        assert_eq!(
            summarize_first_prompt_title("\n  Fix   auth   bug\nSecond line"),
            Some("Fix auth bug".to_string())
        );
        let exact_40 = "a".repeat(40);
        assert_eq!(summarize_first_prompt_title(&exact_40), Some(exact_40));

        let long_prompt = "Implement standalone session title capture across all providers";
        let summary = summarize_first_prompt_title(long_prompt).expect("summary");
        assert!(summary.ends_with('…'));
        assert!(summary.chars().count() <= 40);
        assert_eq!(summary, "Implement standalone session title capt…");
    }
}
