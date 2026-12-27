use super::{
    build_issue_session_archive, build_standalone_session_archive, is_archived_issue_log_path,
};
use crate::features::agent_session::timeline::read_timeline_from_log_path;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};
use std::fs;
use std::path::Path;

const PROVIDER_SESSION_ID: &str = "019d8b4d-2998-7913-889d-fb3c32971610";

fn codex_source<'a>(provider_session_id: Option<&'a str>) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Codex), provider_session_id, None::<&Path>)
}

#[test]
fn json_archive_scans_every_turn_and_keeps_the_last_assistant_text() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let mut lines = Vec::new();
    for turn in 0..60 {
        lines.push(format!(
            r#"{{"projectId":1,"sessionId":30,"seq":{seq},"epoch":"e","event":{{"type":"turn_started","turnId":"turn-{turn}"}}}}"#,
            seq = turn * 4 + 1,
        ));
        lines.push(format!(
            r#"{{"projectId":1,"sessionId":30,"seq":{seq},"epoch":"e","event":{{"type":"timeline","turnId":"turn-{turn}","seq":{seq},"timestamp":{turn},"item":{{"type":"user_message","text":"问-{turn}","messageId":"u-{turn}"}}}}}}"#,
            seq = turn * 4 + 2,
        ));
        lines.push(format!(
            r#"{{"projectId":1,"sessionId":30,"seq":{seq},"epoch":"e","event":{{"type":"timeline","turnId":"turn-{turn}","seq":{seq},"timestamp":{turn},"item":{{"type":"assistant_message","text":"草稿-{turn}","messageId":"shared"}}}}}}"#,
            seq = turn * 4 + 3,
        ));
        lines.push(format!(
            r#"{{"projectId":1,"sessionId":30,"seq":{seq},"epoch":"e","event":{{"type":"timeline","turnId":"turn-{turn}","seq":{seq},"timestamp":{turn},"item":{{"type":"tool_call","callId":"call-{turn}","name":"shell","status":"completed","detail":{{"type":"shell","command":"echo","output":"工具输出-{turn}","exitCode":0}}}}}}}}"#,
            seq = turn * 4 + 4,
        ));
    }
    lines.push(
        r#"{"projectId":1,"sessionId":30,"seq":999,"epoch":"e","event":{"type":"timeline","turnId":"turn-59","seq":999,"timestamp":999,"item":{"type":"assistant_message","text":"最终正文","messageId":"shared"}}}"#
            .to_string(),
    );
    fs::write(&runtime_log_path, lines.join("\n") + "\n").expect("write runtime log");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        8,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(Some(PROVIDER_SESSION_ID)),
    )
    .expect("build archive");
    assert!(archive.archive_path.ends_with(".jsonl.gz"));
    let archived = String::from_utf8(
        super::super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read archive"),
    )
    .expect("utf8 archive");
    assert!(archived.contains("问-0"));
    assert!(archived.contains("问-59"));
    assert!(archived.contains("最终正文"));
    assert!(archived.contains("call-0"));
    assert!(archived.contains("call-59"));
    assert_eq!(archived.matches("\"type\":\"tool_call\"").count(), 60);
    assert_eq!(archived.matches("\"type\":\"turn_started\"").count(), 60);
    let replayed = read_timeline_from_log_path(&archive.archive_path).expect("replay archive");
    let last_assistant = replayed
        .items
        .iter()
        .rev()
        .find_map(|entry| match &entry.item {
            AgentTimelineItem::AssistantMessage { text, .. } => Some(text.as_str()),
            _ => None,
        });
    assert_eq!(last_assistant, Some("最终正文"));
}

#[test]
fn json_archive_keeps_distinct_message_ids_and_errors() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let events = [
        timeline(
            1,
            AgentTimelineItem::AssistantMessage {
                text: ("甲".to_string()).into(),
                message_id: Some("a".to_string()),
                subagent_id: None,
            },
        ),
        timeline(
            2,
            AgentTimelineItem::Error {
                message: "出错".to_string(),
            },
        ),
        timeline(
            3,
            AgentTimelineItem::AssistantMessage {
                text: ("乙".to_string()).into(),
                message_id: Some("b".to_string()),
                subagent_id: Some("child".to_string()),
            },
        ),
    ];
    let body = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&runtime_log_path, format!("{body}\n")).expect("write");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        9,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("archive");
    assert!(archive.archive_path.ends_with(".jsonl.gz"));
    let archived = String::from_utf8(
        super::super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read"),
    )
    .expect("utf8");
    assert!(archived.contains("甲"));
    assert!(archived.contains("乙"));
    assert!(archived.contains("出错"));
    let parsed: Vec<AgentStreamEventEnvelope> = archived
        .lines()
        .map(|line| serde_json::from_str(line).expect("parse archive envelope"))
        .collect();
    assert_eq!(parsed.len(), 3);
    for (idx, envelope) in parsed.iter().enumerate() {
        match &envelope.event {
            AgentStreamEvent::Timeline {
                turn_id, timestamp, ..
            } => {
                assert_eq!(turn_id.as_deref(), Some("t"));
                assert_eq!(*timestamp, (idx + 1) as i64);
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }
}

#[test]
fn json_archive_uses_jsonl_extension_and_keeps_tui_as_log() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let json_runtime = temp_dir.path().join("json-runtime.jsonl");
    fs::write(
        &json_runtime,
        format!(
            "{}\n",
            serde_json::to_string(&timeline(
                1,
                AgentTimelineItem::UserMessage {
                    text: "hello".to_string(),
                    message_id: Some("u1".to_string()),
                    attachments: Vec::new(),
                },
            ))
            .expect("serialize")
        ),
    )
    .expect("write json runtime");
    let tui_runtime = temp_dir.path().join("tui-runtime.log");
    fs::write(&tui_runtime, "Done.\n").expect("write tui runtime");

    let issue_json = build_issue_session_archive(
        temp_dir.path(),
        2,
        14,
        3,
        10,
        json_runtime.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("issue json archive");
    let expected_issue_json = temp_dir
        .path()
        .join("session-logs/archive/project-2/archive-project-2-issue-14-session-3.jsonl.gz");
    assert_eq!(
        issue_json.archive_path,
        expected_issue_json.to_string_lossy()
    );
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &issue_json.archive_path
    ));

    let standalone_json = build_standalone_session_archive(
        temp_dir.path(),
        2,
        4,
        11,
        json_runtime.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("standalone json archive");
    let expected_standalone_json = temp_dir
        .path()
        .join("session-logs/archive/project-2/archive-project-2-standalone-session-4.jsonl.gz");
    assert_eq!(
        standalone_json.archive_path,
        expected_standalone_json.to_string_lossy()
    );
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &standalone_json.archive_path
    ));

    let issue_tui = build_issue_session_archive(
        temp_dir.path(),
        2,
        14,
        5,
        12,
        tui_runtime.to_string_lossy().as_ref(),
        "tui",
        codex_source(None),
    )
    .expect("issue tui archive");
    assert!(issue_tui.archive_path.ends_with(".log"));

    let standalone_tui = build_standalone_session_archive(
        temp_dir.path(),
        2,
        6,
        13,
        tui_runtime.to_string_lossy().as_ref(),
        "tui",
        codex_source(None),
    )
    .expect("standalone tui archive");
    assert!(standalone_tui.archive_path.ends_with(".log"));
}

#[test]
fn json_archive_empty_or_missing_runtime_writes_empty_file_and_none_latest_output() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let missing_path = temp_dir.path().join("missing.jsonl");
    let missing_archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        12,
        30,
        missing_path.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("missing runtime archive");
    assert_eq!(missing_archive.latest_output, None);
    assert_eq!(
        super::super::session_log_gzip::read_session_log_to_bytes(Path::new(
            &missing_archive.archive_path
        ))
        .expect("read"),
        b""
    );

    let corrupt_only = temp_dir.path().join("corrupt.jsonl");
    fs::write(&corrupt_only, "\nnot-json\n{\"bad\":\n").expect("write corrupt");
    let corrupt_archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        13,
        31,
        corrupt_only.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("corrupt runtime archive");
    assert_eq!(corrupt_archive.latest_output, None);
    assert_eq!(
        super::super::session_log_gzip::read_session_log_to_bytes(Path::new(
            &corrupt_archive.archive_path
        ))
        .expect("read"),
        b""
    );
}

fn timeline(seq: u64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 30,
        seq,
        epoch: "e".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: Some("t".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}
