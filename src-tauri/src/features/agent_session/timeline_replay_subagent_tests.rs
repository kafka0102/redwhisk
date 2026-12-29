use std::fs;

use crate::features::agent_session::read_timeline_item_at_log_offset;
use crate::features::agent_session::timeline::{
    read_timeline_from_log_path, read_timeline_from_log_path_since,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SearchMode,
    SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};

fn envelope(seq: u64, turn_id: &str, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 337,
        seq,
        epoch: "epoch-test".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: Some(turn_id.to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn write_log(path: &std::path::Path, events: &[AgentStreamEventEnvelope]) {
    let lines = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(path, format!("{lines}\n")).expect("write log");
}

fn is_main_timeline_item(item: &AgentTimelineItem) -> bool {
    match item {
        AgentTimelineItem::UserMessage { .. }
        | AgentTimelineItem::Todo { .. }
        | AgentTimelineItem::Error { .. } => true,
        AgentTimelineItem::AssistantMessage { subagent_id, .. }
        | AgentTimelineItem::Reasoning { subagent_id, .. }
        | AgentTimelineItem::ToolCall { subagent_id, .. }
        | AgentTimelineItem::Compaction { subagent_id, .. } => {
            subagent_id.as_deref().is_none_or(|id| id.trim().is_empty())
        }
        AgentTimelineItem::SubagentRoster { .. } => false,
    }
}

fn shell_call(
    call_id: &str,
    command: &str,
    output: Option<&str>,
    exit_code: Option<i32>,
    subagent_id: Option<&str>,
) -> AgentTimelineItem {
    AgentTimelineItem::ToolCall {
        call_id: call_id.to_string(),
        name: "shell".to_string(),
        detail: ToolCallDetail::Shell {
            command: command.to_string(),
            output: output.map(str::to_string),
            exit_code,
        },
        status: ToolCallStatus::Completed,
        error: None,
        subagent_id: subagent_id.map(str::to_string),
    }
}

#[test]
fn open_replay_keeps_main_timeline_when_subagent_exceeds_50_tool_calls() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let log_path = temp_dir.path().join("subagent-overflow.jsonl");
    let mut events = vec![
        envelope(
            1,
            "turn-1",
            AgentTimelineItem::UserMessage {
                text: "analyze and fix the issue".to_string(),
                message_id: Some("u-1".to_string()),
                attachments: Vec::new(),
            },
        ),
        envelope(
            2,
            "turn-1",
            AgentTimelineItem::AssistantMessage {
                text: "dispatching a subagent to investigate.".to_string().into(),
                message_id: Some("m-main-1".to_string()),
                subagent_id: None,
            },
        ),
        envelope(
            3,
            "turn-1",
            AgentTimelineItem::ToolCall {
                call_id: "collab-1".to_string(),
                name: "invoke_subagent".to_string(),
                detail: ToolCallDetail::CollabAgent {
                    prompt: Some("inspect details".to_string()),
                    receiver_thread_ids: vec!["sub-1".to_string()],
                    sender_thread_id: Some("main-thread".to_string()),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
        envelope(
            4,
            "turn-1",
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-1".to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
    ];

    let mut seq = 5u64;
    for index in 0..60 {
        let detail = match index % 6 {
            0 => ToolCallDetail::Shell {
                command: format!("echo sub-{index}"),
                output: Some(format!("shell-output-{index}")),
                exit_code: Some(0),
            },
            1 => ToolCallDetail::Read {
                path: format!("src/file_{index}.rs"),
                content: Some(format!("file-content-{index}")),
            },
            2 => ToolCallDetail::Edit {
                path: format!("src/edit_{index}.rs"),
                diff: Some(format!("diff-{index}")),
            },
            3 => ToolCallDetail::Write {
                path: format!("src/write_{index}.rs"),
                content: Some(format!("written-{index}")),
            },
            4 => ToolCallDetail::Search {
                query: format!("needle_{index}"),
                mode: SearchMode::Content,
                matches: vec![format!("match-{index}")],
            },
            _ => ToolCallDetail::Unknown {
                raw_input: Some(format!("{{\"arg\":{index}}}")),
                raw_output: Some(format!("{{\"result\":{index}}}")),
            },
        };
        events.push(envelope(
            seq,
            "turn-1",
            AgentTimelineItem::ToolCall {
                call_id: format!("sub-call-{index}"),
                name: "sub-tool".to_string(),
                detail,
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: Some("sub-1".to_string()),
            },
        ));
        seq += 1;
    }

    events.push(envelope(
        seq,
        "turn-1",
        AgentTimelineItem::Reasoning {
            text: "subagent reasoning".to_string().into(),
            duration_ms: Some(120),
            subagent_id: Some("sub-1".to_string()),
        },
    ));
    events.push(envelope(
        seq + 1,
        "turn-1",
        AgentTimelineItem::AssistantMessage {
            text: "subagent intermediate summary".to_string().into(),
            message_id: Some("m-sub-1".to_string()),
            subagent_id: Some("sub-1".to_string()),
        },
    ));

    write_log(&log_path, &events);
    let path_str = log_path.to_str().expect("utf8 path");
    let history = read_timeline_from_log_path(path_str).expect("replay");

    let main_history =
        crate::features::agent_session::timeline::read_timeline_from_log_path_window(
            path_str,
            crate::features::agent_session::timeline_window_replay::TimelineWindowMode::Open,
            &crate::features::agent_session::timeline_filter::TimelineQueryOptions {
                view_scope: crate::types::agent_session_timeline::TimelineViewScope::Main,
                ..Default::default()
            },
            false,
            true,
        )
        .expect("main replay")
        .0;
    let main_items: Vec<&AgentTimelineItem> = main_history
        .items
        .iter()
        .map(|entry| &entry.item)
        .filter(|item| is_main_timeline_item(item))
        .collect();

    assert!(main_items.len() >= 3);
    assert!(main_items.iter().any(|item| matches!(
        item,
        AgentTimelineItem::UserMessage { text, .. } if text == "analyze and fix the issue"
    )));
    assert!(main_items.iter().any(|item| matches!(
        item,
        AgentTimelineItem::AssistantMessage { text, .. } if text == "dispatching a subagent to investigate."
    )));
    assert!(main_items.iter().any(|item| matches!(
        item,
        AgentTimelineItem::ToolCall {
            detail: ToolCallDetail::CollabAgent { receiver_thread_ids, .. },
            ..
        } if receiver_thread_ids == &vec!["sub-1".to_string()]
    )));

    let sub_tools: Vec<_> = history
        .items
        .iter()
        .filter(|entry| {
            matches!(
                &entry.item,
                AgentTimelineItem::ToolCall { subagent_id: Some(id), .. } if id == "sub-1"
            )
        })
        .collect();
    assert_eq!(sub_tools.len(), 60);
    assert!(!history.has_earlier);
    assert!(sub_tools.iter().all(|entry| entry.log_offset.is_some()));
    assert!(history.items.iter().any(|entry| matches!(
        &entry.item,
        AgentTimelineItem::Reasoning { subagent_id: Some(id), text, .. }
        if id == "sub-1" && text == "subagent reasoning"
    )));
    assert!(history.items.iter().any(|entry| matches!(
        &entry.item,
        AgentTimelineItem::AssistantMessage { subagent_id: Some(id), text, .. }
        if id == "sub-1" && text == "subagent intermediate summary"
    )));

    for entry in &sub_tools {
        let AgentTimelineItem::ToolCall {
            call_id, detail, ..
        } = &entry.item
        else {
            unreachable!();
        };
        let index: usize = call_id
            .strip_prefix("sub-call-")
            .expect("prefix")
            .parse()
            .expect("index");
        match detail {
            ToolCallDetail::Shell {
                command,
                output,
                exit_code,
            } => {
                assert_eq!(command, &format!("echo sub-{index}"));
                assert_eq!(output, &None);
                assert_eq!(exit_code, &Some(0));
            }
            ToolCallDetail::Read { path, content } => {
                assert_eq!(path, &format!("src/file_{index}.rs"));
                assert_eq!(content, &None);
            }
            ToolCallDetail::Edit { path, diff } => {
                assert_eq!(path, &format!("src/edit_{index}.rs"));
                assert_eq!(diff, &None);
            }
            ToolCallDetail::Write { path, content } => {
                assert_eq!(path, &format!("src/write_{index}.rs"));
                assert_eq!(content, &None);
            }
            ToolCallDetail::Search { query, matches, .. } => {
                assert_eq!(query, &format!("needle_{index}"));
                assert!(matches.is_empty());
            }
            ToolCallDetail::Unknown {
                raw_input,
                raw_output,
            } => {
                assert_eq!(raw_input, &Some(format!("{{\"arg\":{index}}}")));
                assert_eq!(raw_output, &None);
            }
            other => panic!("unexpected detail: {other:?}"),
        }
    }

    let first_shell = sub_tools
        .iter()
        .find(|entry| matches!(&entry.item, AgentTimelineItem::ToolCall { call_id, .. } if call_id == "sub-call-12"))
        .expect("sub-call-12");
    let restored = read_timeline_item_at_log_offset(path_str, first_shell.log_offset.unwrap())
        .expect("read at offset");
    assert!(matches!(
        restored,
        AgentTimelineItem::ToolCall {
            detail: ToolCallDetail::Shell { output: Some(ref out), .. },
            ..
        } if out == "shell-output-12"
    ));
}

#[test]
fn open_replay_caps_main_tool_calls_at_50_and_keeps_main_bodies_with_interleaved_subagents() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let log_path = temp_dir.path().join("interleaved.jsonl");
    let mut events = Vec::new();
    let mut seq = 1u64;
    for index in 0..60 {
        events.push(envelope(
            seq,
            "turn-1",
            shell_call(
                &format!("main-{index}"),
                &format!("echo main-{index}"),
                Some(&format!("main-out-{index}")),
                Some(0),
                None,
            ),
        ));
        events.push(envelope(
            seq + 1,
            "turn-1",
            shell_call(
                &format!("sub-{index}"),
                &format!("echo sub-{index}"),
                Some(&format!("sub-out-{index}")),
                Some(0),
                Some("sub-1"),
            ),
        ));
        seq += 2;
    }
    write_log(&log_path, &events);

    let history = read_timeline_from_log_path(log_path.to_str().expect("utf8")).expect("replay");
    let main_tools: Vec<_> = history
        .items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::ToolCall {
                call_id,
                detail: ToolCallDetail::Shell { output, .. },
                subagent_id: None,
                ..
            } => Some((call_id.as_str(), output.as_deref())),
            _ => None,
        })
        .collect();
    assert_eq!(main_tools.len(), 60);
    assert_eq!(main_tools.first().copied(), Some(("main-0", None)));
    assert_eq!(main_tools.get(39).copied(), Some(("main-39", None)));
    assert_eq!(
        main_tools.get(40).copied(),
        Some(("main-40", Some("main-out-40")))
    );
    assert_eq!(
        main_tools.last().copied(),
        Some(("main-59", Some("main-out-59")))
    );

    let sub_tools: Vec<_> = history
        .items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::ToolCall {
                call_id,
                detail: ToolCallDetail::Shell { output, .. },
                subagent_id: Some(id),
                ..
            } if id == "sub-1" => Some((call_id.as_str(), output.as_deref())),
            _ => None,
        })
        .collect();
    assert_eq!(sub_tools.len(), 60);
    assert_eq!(sub_tools.first().copied(), Some(("sub-0", None)));
    assert_eq!(sub_tools.last().copied(), Some(("sub-59", None)));
}

#[test]
fn incremental_replay_since_log_offset_keeps_main_items_across_50_subagent_calls() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let log_path = temp_dir.path().join("incremental.jsonl");
    let mut events = vec![
        envelope(
            1,
            "turn-1",
            AgentTimelineItem::UserMessage {
                text: "initial question".into(),
                message_id: Some("u-0".into()),
                attachments: Vec::new(),
            },
        ),
        envelope(
            2,
            "turn-1",
            shell_call("main-0", "echo init", Some("init"), Some(0), None),
        ),
        envelope(
            3,
            "turn-1",
            AgentTimelineItem::AssistantMessage {
                text: "main reply while away".into(),
                message_id: Some("m-after".into()),
                subagent_id: None,
            },
        ),
        envelope(
            4,
            "turn-1",
            AgentTimelineItem::ToolCall {
                call_id: "collab-after".into(),
                name: "invoke_subagent".into(),
                detail: ToolCallDetail::CollabAgent {
                    prompt: Some("background check".into()),
                    receiver_thread_ids: vec!["sub-2".into()],
                    sender_thread_id: Some("main-thread".into()),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
        envelope(
            5,
            "turn-1",
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-2".into(),
                status: SubagentRosterStatus::Running,
            },
        ),
    ];
    for index in 0..60 {
        events.push(envelope(
            6 + index as u64,
            "turn-1",
            shell_call(
                &format!("sub-inc-{index}"),
                &format!("echo inc-{index}"),
                Some(&format!("inc-out-{index}")),
                Some(0),
                Some("sub-2"),
            ),
        ));
    }
    write_log(&log_path, &events);

    let body = fs::read_to_string(&log_path).expect("read");
    let line2_needle = serde_json::to_string(&events[1]).expect("needle");
    let cursor = body.find(&line2_needle).expect("cursor") as u64;

    let (history, reset_required) =
        read_timeline_from_log_path_since(log_path.to_str().expect("utf8"), Some(cursor))
            .expect("since");
    assert!(!reset_required);
    assert!(!history.items.iter().any(
        |e| matches!(&e.item, AgentTimelineItem::UserMessage { text, .. } if text == "initial question")
    ));
    assert!(!history.items.iter().any(
        |e| matches!(&e.item, AgentTimelineItem::ToolCall { call_id, .. } if call_id == "main-0")
    ));
    assert!(history.items.iter().any(|e| matches!(&e.item, AgentTimelineItem::AssistantMessage { text, subagent_id: None, .. } if text == "main reply while away")));
    assert!(history.items.iter().any(|e| matches!(&e.item, AgentTimelineItem::ToolCall { call_id, detail: ToolCallDetail::CollabAgent { .. }, .. } if call_id == "collab-after")));
    assert_eq!(
        history.items.iter().filter(|e| matches!(&e.item, AgentTimelineItem::ToolCall { subagent_id: Some(id), .. } if id == "sub-2")).count(),
        60
    );
}
