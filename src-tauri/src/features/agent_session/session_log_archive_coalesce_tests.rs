use super::build_issue_session_archive;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope,
    AgentTimelineItem, AgentUsage, PermissionBehavior, PermissionKind, TodoItem, ToolCallDetail,
    ToolCallStatus,
};
use std::fs;
use std::path::Path;

fn codex_source<'a>(provider_session_id: Option<&'a str>) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Codex), provider_session_id, None::<&Path>)
}

#[test]
fn json_archive_coalesces_adjacent_snapshots_and_preserves_cross_tool_segments() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let events = vec![
        timeline_ts(
            1,
            Some("t1"),
            10,
            AgentTimelineItem::AssistantMessage {
                text: "part 1 a".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        timeline_ts(
            2,
            Some("t1"),
            20,
            AgentTimelineItem::AssistantMessage {
                text: "part 1 final".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        timeline_ts(
            3,
            Some("t1"),
            30,
            AgentTimelineItem::Reasoning {
                text: "sub think".into(),
                duration_ms: None,
                subagent_id: Some("sub-a".to_string()),
            },
        ),
        timeline_ts(
            4,
            Some("t1"),
            40,
            AgentTimelineItem::Reasoning {
                text: "sub think done".into(),
                duration_ms: Some(420),
                subagent_id: Some("sub-a".to_string()),
            },
        ),
        timeline_ts(
            5,
            Some("t1"),
            50,
            AgentTimelineItem::Reasoning {
                text: "main think".into(),
                duration_ms: Some(250),
                subagent_id: None,
            },
        ),
        timeline_ts(
            6,
            Some("t1"),
            60,
            AgentTimelineItem::Reasoning {
                text: "main think".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        timeline_ts(
            7,
            Some("t1"),
            70,
            AgentTimelineItem::Todo {
                items: vec![TodoItem {
                    text: "old".to_string(),
                    completed: false,
                }],
            },
        ),
        timeline_ts(
            8,
            Some("t1"),
            80,
            AgentTimelineItem::Todo {
                items: vec![TodoItem {
                    text: "latest".to_string(),
                    completed: true,
                }],
            },
        ),
        timeline_ts(
            9,
            Some("t1"),
            90,
            AgentTimelineItem::AssistantMessage {
                text: "before tool".into(),
                message_id: Some("shared".to_string()),
                subagent_id: None,
            },
        ),
        timeline_ts(
            10,
            Some("t1"),
            100,
            AgentTimelineItem::ToolCall {
                call_id: "c1".to_string(),
                name: "read".to_string(),
                detail: ToolCallDetail::Read {
                    path: "a.rs".to_string(),
                    content: Some("ok".to_string()),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
        timeline_ts(
            11,
            Some("t1"),
            110,
            AgentTimelineItem::AssistantMessage {
                text: "after tool".into(),
                message_id: Some("shared".to_string()),
                subagent_id: None,
            },
        ),
    ];
    let body = events
        .iter()
        .map(|ev| serde_json::to_string(ev).expect("serialize"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&runtime_log_path, format!("{body}\n")).expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        11,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("build archive");
    let parsed: Vec<AgentStreamEventEnvelope> = String::from_utf8(
        super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read archive"),
    )
    .expect("utf8 archive")
    .lines()
    .map(|line| serde_json::from_str(line).expect("parse"))
    .collect();
    let items: Vec<&AgentTimelineItem> = parsed
        .iter()
        .filter_map(|e| match &e.event {
            AgentStreamEvent::Timeline { item, .. } => Some(item),
            _ => None,
        })
        .collect();
    assert_eq!(items.len(), 7);
    assert!(
        matches!(items[0], AgentTimelineItem::AssistantMessage { text, .. } if text == "part 1 final")
    );
    assert!(
        matches!(items[1], AgentTimelineItem::Reasoning { text, duration_ms: Some(420), .. } if text == "sub think done")
    );
    assert!(
        matches!(items[2], AgentTimelineItem::Reasoning { text, duration_ms: Some(250), .. } if text == "main think")
    );
    assert!(
        matches!(items[3], AgentTimelineItem::Todo { items } if items.len() == 1 && items[0].text == "latest")
    );
    assert!(
        matches!(items[4], AgentTimelineItem::AssistantMessage { text, .. } if text == "before tool")
    );
    assert!(matches!(items[5], AgentTimelineItem::ToolCall { call_id, .. } if call_id == "c1"));
    assert!(
        matches!(items[6], AgentTimelineItem::AssistantMessage { text, .. } if text == "after tool")
    );
}

#[test]
fn json_archive_ignores_permissions_during_snapshot_coalescing_and_controls_during_reasoning_backfill(
) {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let perm = AgentPermissionRequest {
        id: "p-1".to_string(),
        turn_id: Some("t1".to_string()),
        kind: PermissionKind::Tool,
        title: None,
        description: None,
        actions: vec![AgentPermissionAction {
            id: "allow".to_string(),
            label: "Allow".to_string(),
            behavior: PermissionBehavior::Allow,
        }],
    };
    let events = vec![
        timeline_ts(
            1,
            Some("t1"),
            10,
            AgentTimelineItem::AssistantMessage {
                text: "draft 1".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        env(2, AgentStreamEvent::PermissionRequested { request: perm }),
        env(
            3,
            AgentStreamEvent::PermissionResolved {
                request_id: "p-1".to_string(),
                resolution: "allow".to_string(),
            },
        ),
        timeline_ts(
            4,
            Some("t1"),
            20,
            AgentTimelineItem::AssistantMessage {
                text: "draft final".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        timeline_ts(
            5,
            Some("t1"),
            100,
            AgentTimelineItem::Reasoning {
                text: "think".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        env(
            6,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            },
        ),
        timeline_ts(
            7,
            Some("t1"),
            280,
            AgentTimelineItem::ToolCall {
                call_id: "c1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "pwd".to_string(),
                    output: None,
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
    ];
    let body = events
        .iter()
        .map(|ev| serde_json::to_string(ev).expect("ser"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&runtime_log_path, format!("{body}\n")).expect("write");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        12,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("archive");
    let parsed: Vec<AgentStreamEventEnvelope> = String::from_utf8(
        super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read"),
    )
    .expect("utf8")
    .lines()
    .map(|l| serde_json::from_str(l).expect("parse"))
    .collect();
    assert_eq!(parsed.len(), 4);
    assert!(
        matches!(&parsed[0].event, AgentStreamEvent::Timeline { item: AgentTimelineItem::AssistantMessage { text, .. }, .. } if text == "draft final")
    );
    assert!(matches!(
        &parsed[1].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                duration_ms: Some(180),
                ..
            },
            ..
        }
    ));
    assert!(matches!(
        &parsed[2].event,
        AgentStreamEvent::UsageUpdated { .. }
    ));
    assert!(
        matches!(&parsed[3].event, AgentStreamEvent::Timeline { item: AgentTimelineItem::ToolCall { call_id, .. }, .. } if call_id == "c1")
    );
}

#[test]
fn json_archive_coalesces_reasoning_across_deferred_usage_and_backfills_total_duration() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let events = vec![
        timeline_ts(
            1,
            Some("t1"),
            100,
            AgentTimelineItem::Reasoning {
                text: "step 1".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        env(
            2,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            },
        ),
        timeline_ts(
            3,
            Some("t1"),
            150,
            AgentTimelineItem::Reasoning {
                text: "step 1 and step 2".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        timeline_ts(
            4,
            Some("t1"),
            280,
            AgentTimelineItem::ToolCall {
                call_id: "c1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "pwd".to_string(),
                    output: None,
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
    ];
    let body = events
        .iter()
        .map(|ev| serde_json::to_string(ev).expect("ser"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&runtime_log_path, format!("{body}\n")).expect("write");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        13,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(None),
    )
    .expect("archive");
    let parsed: Vec<AgentStreamEventEnvelope> = String::from_utf8(
        super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read"),
    )
    .expect("utf8")
    .lines()
    .map(|l| serde_json::from_str(l).expect("parse"))
    .collect();
    assert_eq!(parsed.len(), 3);
    assert!(matches!(
        &parsed[0].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text,
                duration_ms: Some(180),
                subagent_id: None,
            },
            ..
        } if text == "step 1 and step 2"
    ));
    assert!(matches!(
        &parsed[1].event,
        AgentStreamEvent::UsageUpdated { .. }
    ));
    assert!(matches!(
        &parsed[2].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { call_id, .. },
            ..
        } if call_id == "c1"
    ));
}

fn env(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 30,
        seq,
        epoch: "e".to_string(),
        event,
        log_offset: None,
    }
}

fn timeline_ts(
    seq: u64,
    turn_id: Option<&str>,
    timestamp: i64,
    item: AgentTimelineItem,
) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item,
            turn_id: turn_id.map(str::to_string),
            seq,
            timestamp,
        },
    )
}
