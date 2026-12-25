use super::*;
use std::fs;

fn write_log(lines: &[String], trailing_newline: bool) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut body = lines.join("\n");
    if trailing_newline {
        body.push('\n');
    }
    fs::write(dir.path().join("session.jsonl"), body).expect("write log");
    dir
}

fn turn_line(index: usize) -> String {
    format!(r#"{{"event":{{"type":"turn_started","turnId":"t{index}"}}}}"#)
}

fn message_line(index: usize) -> String {
    format!(r#"{{"event":{{"type":"timeline","item":{{"text":"正文{index}-汉"}}}}}}"#)
}

#[test]
fn turn_window_starts_at_the_50th_turn_from_the_end() {
    let mut lines = Vec::new();
    for index in 0..60 {
        lines.push(turn_line(index));
        lines.push(message_line(index));
    }
    for trailing_newline in [true, false] {
        for chunk in [1u64, 7, 64, 65_536] {
            let dir = write_log(&lines, trailing_newline);
            let path = dir.path().join("session.jsonl");
            let got = read_session_log_turn_window_chunked(&path, 50, chunk).expect("window");
            assert_eq!(got.len(), 100, "chunk={chunk} trailing={trailing_newline}");
            assert_eq!(got[0].text, turn_line(10));
            assert!(got[0].offset > 0 || !trailing_newline);
            assert_eq!(
                got.last().map(|line| line.text.as_str()),
                Some(message_line(59).as_str())
            );
        }
    }
}

#[test]
fn turn_window_reads_the_whole_file_when_fewer_than_limit() {
    let lines = vec![message_line(0), turn_line(1), message_line(1)];
    let dir = write_log(&lines, true);
    let path = dir.path().join("session.jsonl");
    let got = read_session_log_turn_window(&path, 50).expect("window");
    assert_eq!(got, lines);
}

#[test]
fn turn_window_counts_an_unfinished_turn() {
    let lines = vec![turn_line(0), message_line(0), turn_line(1), message_line(1)];
    let dir = write_log(&lines, false);
    let path = dir.path().join("session.jsonl");
    let got = read_session_log_turn_window(&path, 2).expect("window");
    assert_eq!(got, lines);
    let one = read_session_log_turn_window(&path, 1).expect("window");
    assert_eq!(one, vec![turn_line(1), message_line(1)]);
}

#[test]
fn tool_call_window_ignores_subagent_tool_calls() {
    let mut lines = Vec::new();
    for index in 0..2 {
        lines.push(format!(
            r#"{{"event":{{"type":"timeline","item":{{"type":"tool_call","callId":"main-{index}","name":"shell","detail":{{"type":"shell","command":"echo {index}"}},"status":"completed"}}}}}}"#
        ));
    }
    for index in 0..60 {
        lines.push(format!(
            r#"{{"event":{{"type":"timeline","item":{{"type":"tool_call","callId":"sub-{index}","name":"shell","detail":{{"type":"shell","command":"echo {index}"}},"status":"completed","subagentId":"sub-1"}}}}}}"#
        ));
    }
    let dir = write_log(&lines, true);
    let path = dir.path().join("session.jsonl");
    let mut visited = Vec::new();
    for_each_session_log_line_in_tool_call_window(&path, 50, |_, line| {
        visited.push(std::str::from_utf8(line).unwrap().to_string());
        Ok(())
    })
    .expect("window");
    assert_eq!(visited.len(), 62);
    assert!(visited[0].contains("\"main-0\""));
    assert!(visited[1].contains("\"main-1\""));
}

#[test]
fn main_tool_call_id_handles_escaped_payload_and_blank_subagent_id() {
    let main_escaped = br#"{"event":{"type":"timeline","item":{"type":"tool_call","callId":"c-main","name":"read","detail":{"type":"read","path":"a.json","content":"{\"subagentId\":\"fake\"}"},"status":"completed"}}}"#;
    assert_eq!(main_tool_call_id(main_escaped), Some(b"c-main".as_slice()));

    let sub_escaped = br#"{"event":{"type":"timeline","item":{"type":"tool_call","callId":"c-sub","name":"read","detail":{"type":"read","path":"a.json","content":"{\"subagentId\":\"fake\"}"},"status":"completed","subagentId":"sub-1"}}}"#;
    assert_eq!(main_tool_call_id(sub_escaped), None);

    let empty_sub = br#"{"event":{"type":"timeline","item":{"type":"tool_call","callId":"c-empty","name":"shell","detail":{"type":"shell","command":"ls"},"status":"completed","subagentId":""}}}"#;
    let blank_sub = br#"{"event":{"type":"timeline","item":{"type":"tool_call","callId":"c-blank","name":"shell","detail":{"type":"shell","command":"ls"},"status":"completed","subagentId":"  "}}}"#;
    let null_sub = br#"{"event":{"type":"timeline","item":{"type":"tool_call","callId":"c-null","name":"shell","detail":{"type":"shell","command":"ls"},"status":"completed","subagentId":null}}}"#;
    assert_eq!(main_tool_call_id(empty_sub), Some(b"c-empty".as_slice()));
    assert_eq!(main_tool_call_id(blank_sub), Some(b"c-blank".as_slice()));
    assert_eq!(main_tool_call_id(null_sub), Some(b"c-null".as_slice()));
}
