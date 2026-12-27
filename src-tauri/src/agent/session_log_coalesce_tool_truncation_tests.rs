use super::{truncate_search_matches, SnapshotLogState, MAX_TOOL_PAYLOAD_BYTES};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SearchMode, ToolCallDetail,
    ToolCallStatus,
};
use std::fs::OpenOptions;

fn tool_call_envelope(seq: u64, name: &str, detail: ToolCallDetail) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: format!("call-{seq}"),
                name: name.to_string(),
                detail,
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn reasoning_envelope(seq: u64, text: &str, duration_ms: Option<u64>) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text: text.into(),
                duration_ms,
                subagent_id: None,
            },
            turn_id: Some("turn".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn parse_tool_detail(line: &str) -> ToolCallDetail {
    let parsed: AgentStreamEventEnvelope = serde_json::from_str(line).expect("deserialize");
    match parsed.event {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { detail, .. },
            ..
        } => detail,
        other => panic!("unexpected event: {other:?}"),
    }
}

fn write_events(events: &[AgentStreamEventEnvelope]) -> Vec<String> {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("session.jsonl");
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&path)
        .expect("open");
    let mut state = SnapshotLogState::default();
    for event in events {
        state.write_envelope(&mut file, event).expect("write");
    }
    std::fs::read_to_string(&path)
        .expect("read jsonl")
        .lines()
        .map(str::to_string)
        .collect()
}

fn write_single_tool_call(name: &str, detail: ToolCallDetail) -> ToolCallDetail {
    let lines = write_events(&[tool_call_envelope(1, name, detail)]);
    parse_tool_detail(&lines[0])
}

#[derive(Clone, Copy)]
enum TextTool {
    Read,
    Edit,
    Write,
}

fn text_detail(kind: TextTool, path: &str, text: Option<String>) -> ToolCallDetail {
    match kind {
        TextTool::Read => ToolCallDetail::Read {
            path: path.into(),
            content: text,
        },
        TextTool::Edit => ToolCallDetail::Edit {
            path: path.into(),
            diff: text,
        },
        TextTool::Write => ToolCallDetail::Write {
            path: path.into(),
            content: text,
        },
    }
}

fn write_text(kind: TextTool, path: &str, text: Option<String>) -> (String, Option<String>) {
    match write_single_tool_call("tool", text_detail(kind, path, text)) {
        ToolCallDetail::Read { path, content }
        | ToolCallDetail::Edit {
            path,
            diff: content,
        }
        | ToolCallDetail::Write { path, content } => (path, content),
        other => panic!("unexpected {other:?}"),
    }
}

fn write_search(query: &str, mode: SearchMode, matches: Vec<String>) -> Vec<String> {
    match write_single_tool_call(
        "Search",
        ToolCallDetail::Search {
            query: query.into(),
            mode,
            matches,
        },
    ) {
        ToolCallDetail::Search { matches, .. } => matches,
        other => panic!("expected Search, got {other:?}"),
    }
}

fn assert_exact_64kib(path: &str, expected_path: &str, actual: Option<String>, expected: &str) {
    assert_eq!(path, expected_path);
    let text = actual.expect("payload");
    assert_eq!(text.len(), MAX_TOOL_PAYLOAD_BYTES);
    assert!(!text.contains("[truncated"));
    assert_eq!(text, expected);
}

fn assert_truncated_text(path: &str, expected_path: &str, actual: Option<String>) {
    assert_eq!(path, expected_path);
    let actual = actual.expect("payload");
    assert!(
        actual.len() <= MAX_TOOL_PAYLOAD_BYTES,
        "len={}",
        actual.len()
    );
    assert!(actual.starts_with("HEAD") && actual.ends_with("TAIL"));
    assert!(actual.contains("\n... [truncated ") && actual.contains(" bytes] ...\n"));
    assert!(std::str::from_utf8(actual.as_bytes()).is_ok());
}

fn utf8_oversize() -> String {
    format!("HEAD{}TAIL", "中🦀".repeat(13_000))
}

#[test]
fn read_content_at_exact_64kib_is_preserved_verbatim() {
    let exact = "r".repeat(MAX_TOOL_PAYLOAD_BYTES);
    let (path, content) = write_text(TextTool::Read, "src/exact.rs", Some(exact.clone()));
    assert_exact_64kib(&path, "src/exact.rs", content, &exact);
}

#[test]
fn oversize_read_content_is_truncated_with_notice_and_path() {
    let input = format!("HEAD{}TAIL", "x".repeat(90 * 1024));
    let (path, content) = write_text(TextTool::Read, "src/big.rs", Some(input));
    assert_truncated_text(&path, "src/big.rs", content);
}

#[test]
fn oversize_read_content_truncates_safely_across_utf8_boundaries() {
    let (path, content) = write_text(TextTool::Read, "src/utf8.rs", Some(utf8_oversize()));
    assert_truncated_text(&path, "src/utf8.rs", content);
}

#[test]
fn edit_diff_at_exact_64kib_is_preserved_verbatim() {
    let exact = "d".repeat(MAX_TOOL_PAYLOAD_BYTES);
    let (path, diff) = write_text(TextTool::Edit, "src/exact_edit.rs", Some(exact.clone()));
    assert_exact_64kib(&path, "src/exact_edit.rs", diff, &exact);
}

#[test]
fn oversize_edit_diff_is_truncated_with_notice_and_path() {
    let input = format!("HEAD{}TAIL", "y".repeat(90 * 1024));
    let (path, diff) = write_text(TextTool::Edit, "src/big_edit.rs", Some(input));
    assert_truncated_text(&path, "src/big_edit.rs", diff);
}

#[test]
fn oversize_edit_diff_truncates_safely_across_utf8_boundaries() {
    let (path, diff) = write_text(TextTool::Edit, "src/utf8_edit.rs", Some(utf8_oversize()));
    assert_truncated_text(&path, "src/utf8_edit.rs", diff);
}

#[test]
fn write_content_at_exact_64kib_is_preserved_verbatim() {
    let exact = "w".repeat(MAX_TOOL_PAYLOAD_BYTES);
    let (path, content) = write_text(TextTool::Write, "src/exact_write.rs", Some(exact.clone()));
    assert_exact_64kib(&path, "src/exact_write.rs", content, &exact);
}

#[test]
fn oversize_write_content_is_truncated_with_notice_and_path() {
    let input = format!("HEAD{}TAIL", "z".repeat(90 * 1024));
    let (path, content) = write_text(TextTool::Write, "src/big_write.rs", Some(input));
    assert_truncated_text(&path, "src/big_write.rs", content);
}

#[test]
fn oversize_write_content_truncates_safely_across_utf8_boundaries() {
    let (path, content) = write_text(TextTool::Write, "src/utf8_write.rs", Some(utf8_oversize()));
    assert_truncated_text(&path, "src/utf8_write.rs", content);
}

#[test]
fn none_tool_payloads_preserve_none_and_keep_reasoning_duration_append() {
    let lines = write_events(&[
        reasoning_envelope(1, "thinking step", None),
        reasoning_envelope(2, "thinking step", Some(1500)),
        tool_call_envelope(3, "Read", text_detail(TextTool::Read, "a.rs", None)),
        tool_call_envelope(4, "Edit", text_detail(TextTool::Edit, "b.rs", None)),
        tool_call_envelope(5, "Write", text_detail(TextTool::Write, "c.rs", None)),
    ]);
    assert_eq!(lines.len(), 5, "expected 5 lines");
    assert!(lines[1].contains("\"durationMs\":1500"), "{}", lines[1]);
    assert!(matches!(
        parse_tool_detail(&lines[2]),
        ToolCallDetail::Read { content: None, .. }
    ));
    assert!(matches!(
        parse_tool_detail(&lines[3]),
        ToolCallDetail::Edit { diff: None, .. }
    ));
    assert!(matches!(
        parse_tool_detail(&lines[4]),
        ToolCallDetail::Write { content: None, .. }
    ));
}

#[test]
fn search_matches_within_64kib_limit_are_preserved_verbatim() {
    let matches = vec!["a".repeat(32 * 1024), "b".repeat(32 * 1024)];
    let persisted = write_search("foo", SearchMode::Content, matches.clone());
    assert_eq!(persisted, matches);
}

#[test]
fn search_single_oversize_match_truncates_on_utf8_boundaries() {
    let matches = write_search("single", SearchMode::Content, vec![utf8_oversize()]);
    assert_eq!(matches.len(), 1);
    assert_truncated_text("ok", "ok", Some(matches[0].clone()));
}

#[test]
fn search_multi_oversize_matches_keep_head_tail_with_exact_notice() {
    let matches: Vec<String> = (0..10)
        .map(|idx| format!("m{idx:02}:{}", "x".repeat(10_000 - 4)))
        .collect();
    let persisted = write_search("multi", SearchMode::FilesWithMatches, matches);
    let total_bytes: usize = persisted.iter().map(String::len).sum();
    assert!(total_bytes <= MAX_TOOL_PAYLOAD_BYTES, "bytes={total_bytes}");
    assert_eq!(persisted.len(), 7);
    assert!(persisted[0].starts_with("m00:"));
    assert!(persisted[2].starts_with("m02:"));
    assert_eq!(persisted[3], "... [truncated 4 matches / 40000 bytes] ...");
    assert!(persisted[4].starts_with("m07:"));
    assert!(persisted[6].starts_with("m09:"));
}

#[test]
fn search_multi_oversize_with_oversize_first_match_truncates_head() {
    let first = format!("HEAD{}TAIL0", "中🦀".repeat(7_000));
    let middle = "m".repeat(25_000);
    let last = format!("LAST{}END", "z".repeat(10_000));
    let matches = write_search("head-over", SearchMode::Content, vec![first, middle, last]);
    let total_bytes: usize = matches.iter().map(String::len).sum();
    assert!(total_bytes <= MAX_TOOL_PAYLOAD_BYTES, "bytes={total_bytes}");
    assert!(matches
        .iter()
        .all(|m| std::str::from_utf8(m.as_bytes()).is_ok()));
    assert!(matches[0].starts_with("HEAD"));
    assert!(matches[0].contains("\n... [truncated "));
    assert!(matches[0].ends_with("TAIL0"));
    assert!(matches.iter().any(|m| m.starts_with("... [truncated ")));
    assert!(matches
        .last()
        .is_some_and(|m| m.starts_with("LAST") && m.ends_with("END")));
}

#[test]
fn truncate_search_matches_handles_tiny_budget_on_utf8_boundary() {
    let matches = vec!["中🦀abcdefgh".to_string(), "x".repeat(100)];
    let truncated = truncate_search_matches(&matches, 5).expect("truncated");
    assert_eq!(truncated, vec!["中".to_string()]);
    assert!(truncated.iter().map(String::len).sum::<usize>() <= 5);

    let zero = truncate_search_matches(&matches, 0).expect("zero budget");
    assert_eq!(zero.iter().map(String::len).sum::<usize>(), 0);
}

#[test]
fn truncate_search_matches_handles_partial_head_with_kept_tail() {
    let exact = vec!["ab".to_string(), "cd".to_string()];
    assert_eq!(truncate_search_matches(&exact, 4), None);

    let matches = vec![format!("HEAD{}TAIL", "x".repeat(50)), "TAIL".to_string()];
    let total_in: usize = matches.iter().map(String::len).sum();
    let max_bytes = 60;
    let truncated = truncate_search_matches(&matches, max_bytes).expect("truncated");
    let total_out: usize = truncated.iter().map(String::len).sum();
    assert!(total_out <= max_bytes, "out={total_out}");
    assert_eq!(truncated.len(), 3);
    assert!(truncated[0].starts_with("HEAD"));
    assert_eq!(truncated[2], "TAIL");
    let expected_omitted = total_in - (truncated[0].len() + truncated[2].len());
    assert_eq!(
        truncated[1],
        format!("... [truncated 1 matches / {expected_omitted} bytes] ...")
    );
}

#[test]
fn unknown_detail_with_only_oversize_raw_input_is_truncated() {
    let input = format!("HEAD{}TAIL", "i".repeat(90 * 1024));
    match write_single_tool_call(
        "custom",
        ToolCallDetail::Unknown {
            raw_input: Some(input),
            raw_output: None,
        },
    ) {
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => {
            assert_truncated_text("ok", "ok", raw_input);
            assert_eq!(raw_output, None);
        }
        other => panic!("expected Unknown, got {other:?}"),
    }
}

#[test]
fn unknown_detail_with_only_oversize_raw_output_is_truncated() {
    let output = format!("HEAD{}TAIL", "o".repeat(90 * 1024));
    match write_single_tool_call(
        "custom",
        ToolCallDetail::Unknown {
            raw_input: None,
            raw_output: Some(output),
        },
    ) {
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => {
            assert_eq!(raw_input, None);
            assert_truncated_text("ok", "ok", raw_output);
        }
        other => panic!("expected Unknown, got {other:?}"),
    }
}
