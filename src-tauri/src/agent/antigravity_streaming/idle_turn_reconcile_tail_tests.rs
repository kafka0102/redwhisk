use std::fs;
use std::path::Path;

use serde_json::json;

use super::is_transcript_tail_plain_done;
use super::probe::read_tail_text;

const OVER_CAP_BYTES: usize = 8 * 1024 * 1024 + 1024;

fn write_bytes(path: &Path, bytes: &[u8]) {
    fs::write(path, bytes).expect("write transcript");
}

fn plain_done_line(content: &str) -> String {
    json!({
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "content": content
    })
    .to_string()
}

fn generic_line(content: &str) -> String {
    json!({
        "source": "MODEL",
        "type": "GENERIC",
        "status": "DONE",
        "content": content
    })
    .to_string()
}

#[test]
fn handles_small_single_multiline_empty_and_missing_files() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    let missing = root.join("missing.jsonl");
    assert_eq!(read_tail_text(&missing), None);
    assert!(!is_transcript_tail_plain_done(&missing));

    let empty = root.join("empty.jsonl");
    write_bytes(&empty, b"");
    assert_eq!(read_tail_text(&empty), None);
    assert!(!is_transcript_tail_plain_done(&empty));

    let single = root.join("single.jsonl");
    let done = plain_done_line("done-single");
    write_bytes(&single, done.as_bytes());
    assert_eq!(read_tail_text(&single).as_deref(), Some(done.as_str()));
    assert!(is_transcript_tail_plain_done(&single));

    let multi = root.join("multi.jsonl");
    let done_multi = plain_done_line("done-multi");
    let multi_content = format!(
        "{}\n{}\n{}\n",
        generic_line("prefix-1"),
        generic_line("prefix-2"),
        done_multi
    );
    write_bytes(&multi, multi_content.as_bytes());
    assert_eq!(read_tail_text(&multi).as_deref(), Some(done_multi.as_str()));
    assert!(is_transcript_tail_plain_done(&multi));
}

#[test]
fn handles_giant_single_line_over_64k_with_trailing_whitespace_and_newlines() {
    let dir = tempfile::tempdir().expect("temp");
    let path = dir.path().join("giant-nl.jsonl");
    let line = plain_done_line(&"y".repeat(70_000));
    let payload = format!("{line}\n  \r\n\t");
    write_bytes(&path, payload.as_bytes());

    assert_eq!(read_tail_text(&path).as_deref(), Some(line.as_str()));
    assert!(is_transcript_tail_plain_done(&path));
}

#[test]
fn handles_cross_block_trailing_blank_lines_over_64k() {
    let dir = tempfile::tempdir().expect("temp");
    let path = dir.path().join("cross-block-blank.jsonl");
    let line = plain_done_line("after-blank-tail");
    let payload = format!("{line}{}", "\n \t\r\n".repeat(18_000));
    write_bytes(&path, payload.as_bytes());

    assert_eq!(read_tail_text(&path).as_deref(), Some(line.as_str()));
    assert!(is_transcript_tail_plain_done(&path));
}

#[test]
fn rejects_unterminated_line_and_blank_tail_exceeding_default_8m_cap() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    let over_no_nl = root.join("over-8m-no-nl.jsonl");
    let mut no_nl = b"prefix\n".to_vec();
    no_nl.resize(no_nl.len() + OVER_CAP_BYTES, b'z');
    write_bytes(&over_no_nl, &no_nl);
    assert_eq!(read_tail_text(&over_no_nl), None);
    assert!(!is_transcript_tail_plain_done(&over_no_nl));

    let over_with_nl = root.join("over-8m-with-nl.jsonl");
    let mut with_nl = b"prefix\n".to_vec();
    with_nl.resize(with_nl.len() + OVER_CAP_BYTES, b'z');
    with_nl.extend_from_slice(b"\n  \n");
    write_bytes(&over_with_nl, &with_nl);
    assert_eq!(read_tail_text(&over_with_nl), None);
    assert!(!is_transcript_tail_plain_done(&over_with_nl));

    let blank_no_nl = root.join("blank-8m-no-nl.jsonl");
    let mut raw_blank = plain_done_line("old").into_bytes();
    raw_blank.push(b'\n');
    raw_blank.resize(raw_blank.len() + OVER_CAP_BYTES, b' ');
    write_bytes(&blank_no_nl, &raw_blank);
    assert_eq!(read_tail_text(&blank_no_nl), None);
    assert!(!is_transcript_tail_plain_done(&blank_no_nl));

    let blank_with_nl = root.join("blank-8m-with-nl.jsonl");
    let mut mixed_blank = plain_done_line("old").into_bytes();
    mixed_blank.push(b'\n');
    let pair_count = OVER_CAP_BYTES / 2;
    mixed_blank.reserve(pair_count * 2);
    for _ in 0..pair_count {
        mixed_blank.extend_from_slice(b" \n");
    }
    write_bytes(&blank_with_nl, &mixed_blank);
    assert_eq!(read_tail_text(&blank_with_nl), None);
    assert!(!is_transcript_tail_plain_done(&blank_with_nl));
}

#[test]
fn does_not_backtrack_past_corrupt_partial_tail_line() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();
    let partial = r#"{"type":"PLANNER_RESPONSE""#;

    let no_nl = root.join("corrupt-no-nl.jsonl");
    let payload_no_nl = format!(
        "{}\n{}\n{}",
        generic_line("prefix"),
        plain_done_line("old-valid"),
        partial
    );
    write_bytes(&no_nl, payload_no_nl.as_bytes());
    assert_eq!(read_tail_text(&no_nl).as_deref(), Some(partial));
    assert!(!is_transcript_tail_plain_done(&no_nl));

    let with_nl = root.join("corrupt-with-nl.jsonl");
    let payload_with_nl = format!(
        "{}\n{}\n{}\n  \n",
        generic_line("prefix"),
        plain_done_line("old-valid"),
        partial
    );
    write_bytes(&with_nl, payload_with_nl.as_bytes());
    assert_eq!(read_tail_text(&with_nl).as_deref(), Some(partial));
    assert!(!is_transcript_tail_plain_done(&with_nl));
}

#[test]
fn does_not_backtrack_past_invalid_utf8_tail() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    let no_nl = root.join("invalid-utf8-no-nl.jsonl");
    let mut payload_no_nl = plain_done_line("old-valid").into_bytes();
    payload_no_nl.extend_from_slice(b"\n\xff\xfe");
    write_bytes(&no_nl, &payload_no_nl);
    assert_eq!(read_tail_text(&no_nl), None);
    assert!(!is_transcript_tail_plain_done(&no_nl));

    let with_nl = root.join("invalid-utf8-with-nl.jsonl");
    let mut payload_with_nl = plain_done_line("old-valid").into_bytes();
    payload_with_nl.extend_from_slice(b"\n\xff\xfe\n  \n");
    write_bytes(&with_nl, &payload_with_nl);
    assert_eq!(read_tail_text(&with_nl), None);
    assert!(!is_transcript_tail_plain_done(&with_nl));
}

#[test]
fn rejects_planner_response_immediately_following_running_background_generic_step() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    let running_generic = json!({
        "step_index": 124,
        "source": "MODEL",
        "type": "GENERIC",
        "status": "RUNNING",
        "content": "Tool is running as a background task with task id: sess/task-124"
    })
    .to_string();
    let call_planner = json!({
        "step_index": 123,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "tool_calls": [{"name": "run_command"}]
    })
    .to_string();
    let progress_done = plain_done_line("running pre-commit checks");

    // 1) 紧邻的后台 run_command 仍处于 GENERIC RUNNING 时，绝不能误判为终态可收口。
    let direct_wait = root.join("direct-wait.jsonl");
    write_bytes(
        &direct_wait,
        format!("{call_planner}\n{running_generic}\n{progress_done}\n").as_bytes(),
    );
    assert!(!is_transcript_tail_plain_done(&direct_wait));

    // 2) 同一步并行工具里包含任一 GENERIC RUNNING + 其余 GENERIC DONE，也必须拦截。
    let parallel_wait = root.join("parallel-wait.jsonl");
    write_bytes(
        &parallel_wait,
        format!(
            "{call_planner}\n{running_generic}\n{}\n{progress_done}\n",
            generic_line("update_steps ok")
        )
        .as_bytes(),
    );
    assert!(!is_transcript_tail_plain_done(&parallel_wait));

    // 3) 历史步骤遗留的 GENERIC RUNNING（中间已被后续 PLANNER_RESPONSE + GENERIC DONE 隔开，#623 场景）仍允许收口。
    let leaked_earlier = root.join("leaked-earlier.jsonl");
    write_bytes(
        &leaked_earlier,
        format!(
            "{running_generic}\n{call_planner}\n{}\n{}\n",
            generic_line("later read_file done"),
            plain_done_line("all done, reply 1-3")
        )
        .as_bytes(),
    );
    assert!(is_transcript_tail_plain_done(&leaked_earlier));

    // 4) 紧邻的坏 JSON 行会中止回溯，不被更早的 RUNNING 污染。
    let corrupt_sep = root.join("corrupt-sep.jsonl");
    write_bytes(
        &corrupt_sep,
        format!("{running_generic}\n{{not-json\n{progress_done}\n").as_bytes(),
    );
    assert!(is_transcript_tail_plain_done(&corrupt_sep));
}

#[test]
fn probe_source_has_no_read_to_string_fallback() {
    let source = include_str!("idle_turn_reconcile_probe.rs");
    assert!(
        !source.contains("fs::read_to_string"),
        "idle_turn_reconcile_probe.rs must not fall back to fs::read_to_string"
    );
}
