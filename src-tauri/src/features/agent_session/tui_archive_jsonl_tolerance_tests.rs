use std::fs;
use std::path::Path;

use serde_json::json;
use tempfile::tempdir;

use super::build_issue_session_archive;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;

const GROK_SESSION_ID: &str = "019d8b4d-2998-7913-889d-fb3c32971610";
const STARTED_MS: i64 = 1_776_420_000_000;

fn grok_source<'a>(
    provider_session_id: Option<&'a str>,
    session_cwd: Option<&'a Path>,
    grok_sessions_root: Option<&'a Path>,
) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Grok), provider_session_id, None)
        .with_grok_session(session_cwd, grok_sessions_root)
}

fn encode_grok_cwd(cwd: &Path) -> String {
    let mut encoded = String::new();
    for byte in cwd.to_string_lossy().as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn write_grok_history(root: &Path, cwd: &Path, lines: &[String]) {
    let path = root
        .join(encode_grok_cwd(cwd))
        .join(GROK_SESSION_ID)
        .join("chat_history.jsonl");
    fs::create_dir_all(path.parent().expect("history parent")).expect("create history dir");
    fs::write(path, format!("{}\n", lines.join("\n"))).expect("write history");
}

fn grok_user_line(prompt_index: u64, query: &str) -> String {
    json!({
        "type": "user",
        "prompt_index": prompt_index,
        "content": format!("<skill>wrapper</skill>\n<user_query>\n{query}\n</user_query>\n"),
    })
    .to_string()
}

fn grok_assistant_line(text: &str, tool_calls: Option<serde_json::Value>) -> String {
    let mut value = json!({
        "type": "assistant",
        "content": text,
    });
    if let Some(calls) = tool_calls {
        value["tool_calls"] = calls;
    }
    value.to_string()
}

#[test]
fn build_tui_archive_grok_skips_corrupt_jsonl_lines_and_keeps_valid_turns() {
    let temp_dir = tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("work");
    fs::create_dir_all(&cwd).expect("cwd");
    let sessions = temp_dir.path().join("grok-sessions");
    write_grok_history(
        &sessions,
        &cwd,
        &[
            "{bad-first-line".to_string(),
            grok_user_line(1, "First english question"),
            "not-json-in-middle".to_string(),
            grok_assistant_line("First english conclusion", None),
            grok_user_line(2, "Second english question"),
            "{truncated-tail".to_string(),
            grok_assistant_line("Second english conclusion", None),
        ],
    );
    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(
        &runtime_log_path,
        "› Terminal fallback prompt\r\n• Terminal fallback answer\r\n",
    )
    .expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        grok_source(
            Some(GROK_SESSION_ID),
            Some(cwd.as_path()),
            Some(sessions.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(
        content.contains("› First english question\n\nFirst english conclusion"),
        "{content:?}"
    );
    assert!(
        content.contains("› Second english question\n\nSecond english conclusion"),
        "{content:?}"
    );
    assert!(!content.contains("Terminal fallback"), "{content:?}");
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("Second english conclusion")
    );
}

#[test]
fn build_tui_archive_grok_falls_back_to_plain_user_turns_without_tag_and_skips_synthetic() {
    let temp_dir = tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("work");
    fs::create_dir_all(&cwd).expect("cwd");
    let sessions = temp_dir.path().join("grok-sessions");
    write_grok_history(
        &sessions,
        &cwd,
        &[
            json!({
                "type": "user",
                "prompt_index": 0,
                "synthetic_reason": "skill_bootstrap",
                "content": "Injected skill bootstrap prompt",
            })
            .to_string(),
            json!({
                "type": "user",
                "prompt_index": 1,
                "content": "   ",
            })
            .to_string(),
            grok_assistant_line("Orphan assistant after blank user", None),
            json!({
                "type": "user",
                "prompt_index": 2,
                "content": "Plain question one",
            })
            .to_string(),
            grok_assistant_line("Plain answer one", None),
            json!({
                "type": "user",
                "prompt_index": 3,
                "content": [{"type": "text", "text": "Plain question two"}],
            })
            .to_string(),
            grok_assistant_line("Plain answer two", None),
        ],
    );
    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(
        &runtime_log_path,
        "› Terminal fallback prompt\r\n• Terminal fallback answer\r\n",
    )
    .expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        grok_source(
            Some(GROK_SESSION_ID),
            Some(cwd.as_path()),
            Some(sessions.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(
        content.contains("› Plain question one\n\nPlain answer one"),
        "{content:?}"
    );
    assert!(
        content.contains("› Plain question two\n\nPlain answer two"),
        "{content:?}"
    );
    assert!(
        !content.contains("Injected skill bootstrap prompt"),
        "synthetic user record must remain excluded: {content:?}"
    );
    assert!(
        !content.contains("Orphan assistant after blank user"),
        "blank user record must not start a turn: {content:?}"
    );
    assert!(!content.contains("Terminal fallback"), "{content:?}");
    assert_eq!(archive.latest_output.as_deref(), Some("Plain answer two"));
}

#[test]
fn build_tui_archive_grok_handles_internal_user_before_and_after_finished_assistant() {
    let temp_dir = tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("work");
    fs::create_dir_all(&cwd).expect("cwd");
    let sessions = temp_dir.path().join("grok-sessions");
    write_grok_history(
        &sessions,
        &cwd,
        &[
            grok_user_line(1, "Investigate bug"),
            grok_assistant_line("Running check tool", Some(json!([{"name": "shell"}]))),
            json!({
                "type": "user",
                "prompt_index": 2,
                "content": "Internal subtask reminder without query tag",
            })
            .to_string(),
            grok_assistant_line("Final answer after internal prompt", None),
            grok_user_line(3, "Summarize fix"),
            grok_assistant_line("Pre-internal finished answer", None),
            json!({
                "type": "user",
                "prompt_index": 4,
                "content": "Post-answer internal follow-up",
            })
            .to_string(),
            grok_assistant_line("Post-internal leaked text", None),
        ],
    );
    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(
        &runtime_log_path,
        "› Terminal fallback prompt\r\n• Terminal fallback answer\r\n",
    )
    .expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        grok_source(
            Some(GROK_SESSION_ID),
            Some(cwd.as_path()),
            Some(sessions.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(
        content.contains("› Investigate bug\n\nFinal answer after internal prompt"),
        "expected conclusion across mid-turn internal_user: {content:?}"
    );
    assert!(!content.contains("Running check tool"), "{content:?}");
    assert!(
        !content.contains("Internal subtask reminder"),
        "{content:?}"
    );
    assert!(
        content.contains("› Summarize fix\n\nPre-internal finished answer"),
        "expected pre-internal finished answer to stay intact: {content:?}"
    );
    assert!(
        !content.contains("Post-internal leaked text"),
        "post-internal text must not overwrite pre-internal answer: {content:?}"
    );
    assert!(
        !content.contains("Post-answer internal follow-up"),
        "{content:?}"
    );
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("Pre-internal finished answer")
    );
}

#[test]
fn build_tui_archive_antigravity_skips_corrupt_jsonl_line_and_keeps_valid_turns() {
    let tmp = tempdir().expect("temp dir");
    let cwd = tmp.path().join("work");
    let cli = tmp.path().join(".gemini/antigravity-cli");
    let runtime = tmp.path().join("runtime.log");
    fs::create_dir_all(&cwd).expect("cwd");
    let sid = "ffffffff-1111-4222-8333-444444444444";
    let transcript = cli
        .join("brain")
        .join(sid)
        .join(".system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(transcript.parent().expect("parent")).expect("dir");
    let user = json!({
        "type": "USER_INPUT",
        "source": "USER_EXPLICIT",
        "content": "<USER_REQUEST>\nFirst agy prompt\n</USER_REQUEST>",
    })
    .to_string();
    let assistant = json!({
        "type": "PLANNER_RESPONSE",
        "source": "MODEL",
        "content": "First agy conclusion",
    })
    .to_string();
    fs::write(
        &transcript,
        format!("{{corrupt-head\n{user}\nnot-json-mid\n{assistant}\n{{corrupt-tail\n"),
    )
    .expect("write transcript");
    fs::write(
        &runtime,
        "› Terminal prompt\r\n• Terminal fallback text\r\n",
    )
    .expect("runtime");

    let src = TuiSessionLogSource::new(Some(&AgentType::Antigravity), Some(sid), None)
        .with_antigravity_cli(Some(&cwd), Some(STARTED_MS), Some(&cli));
    let archive = build_issue_session_archive(
        tmp.path(),
        1,
        1,
        7,
        30,
        runtime.to_string_lossy().as_ref(),
        "tui",
        src,
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert_eq!(content, "› First agy prompt\n\nFirst agy conclusion\n");
    assert!(!content.contains("Terminal fallback text"), "{content:?}");
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("First agy conclusion")
    );
}
