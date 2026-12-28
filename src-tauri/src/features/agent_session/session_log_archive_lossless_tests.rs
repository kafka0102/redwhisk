use super::build_issue_session_archive;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope,
    AgentTimelineItem, AgentUsage, CompactionStatus, PermissionBehavior, PermissionKind,
    SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};
use std::fs;
use std::path::Path;

const PROVIDER_SESSION_ID: &str = "019d8b4d-2998-7913-889d-fb3c32971610";

fn codex_source<'a>(provider_session_id: Option<&'a str>) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Codex), provider_session_id, None::<&Path>)
}

#[test]
fn json_archive_preserves_events_metadata_truncates_tools_backfills_reasoning_filters_permissions_and_closes_subagents(
) {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let huge_output = format!("HEAD-START-{}-TAIL-END", "x".repeat(90 * 1024));
    let mut raw_bytes = Vec::new();
    raw_bytes.extend_from_slice(b"corrupt-first-line\n\n");

    let envelopes = vec![
        env(
            1,
            AgentStreamEvent::ThreadStarted {
                thread_id: PROVIDER_SESSION_ID.to_string(),
            },
        ),
        env(
            2,
            AgentStreamEvent::ModelChanged {
                model_id: "gpt-5".to_string(),
            },
        ),
        env(
            3,
            AgentStreamEvent::EffortChanged {
                effort: Some("high".to_string()),
            },
        ),
        env(
            4,
            AgentStreamEvent::TurnStarted {
                turn_id: Some("turn-1".to_string()),
            },
        ),
        timeline_ts(
            5,
            Some("turn-1"),
            500,
            AgentTimelineItem::UserMessage {
                text: "inspect files".to_string(),
                message_id: Some("u-1".to_string()),
                attachments: Vec::new(),
            },
        ),
        timeline_ts(
            6,
            Some("turn-1"),
            1000,
            AgentTimelineItem::Reasoning {
                text: "thinking".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        env(
            7,
            AgentStreamEvent::PermissionRequested {
                request: AgentPermissionRequest {
                    id: "perm-1".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    kind: PermissionKind::Tool,
                    title: Some("Approve".to_string()),
                    description: None,
                    actions: vec![AgentPermissionAction {
                        id: "allow".to_string(),
                        label: "Allow".to_string(),
                        behavior: PermissionBehavior::Allow,
                    }],
                },
            },
        ),
        env(
            8,
            AgentStreamEvent::PermissionResolved {
                request_id: "perm-1".to_string(),
                resolution: "allow".to_string(),
            },
        ),
        timeline_ts(
            9,
            Some("turn-1"),
            1350,
            AgentTimelineItem::ToolCall {
                call_id: "call-big".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "cat huge.log".to_string(),
                    output: Some(huge_output),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: Some("sub-live".to_string()),
            },
        ),
        timeline_ts(
            10,
            Some("turn-1"),
            1400,
            AgentTimelineItem::Compaction {
                status: CompactionStatus::Completed,
                subagent_id: None,
            },
        ),
        timeline_ts(
            11,
            Some("turn-1"),
            1450,
            AgentTimelineItem::SubagentRoster {
                subagent_id: PROVIDER_SESSION_ID.to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
        timeline_ts(
            12,
            Some("turn-1"),
            1460,
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-done".to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
        timeline_ts(
            13,
            Some("turn-1"),
            1470,
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-done".to_string(),
                status: SubagentRosterStatus::Ended,
            },
        ),
        timeline_ts(
            14,
            Some("turn-1"),
            1480,
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-live".to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
        env(
            15,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage {
                    input_tokens: Some(100),
                    output_tokens: Some(40),
                    ..AgentUsage::default()
                },
            },
        ),
        env(
            16,
            AgentStreamEvent::TurnCompleted {
                turn_id: Some("turn-1".to_string()),
                usage: None,
                stop_reason: Some("end_turn".to_string()),
                subtype: Some("success".to_string()),
            },
        ),
        env(
            17,
            AgentStreamEvent::TurnCanceled {
                turn_id: Some("turn-2".to_string()),
                reason: "user_cancel".to_string(),
            },
        ),
    ];

    for (idx, item) in envelopes.iter().enumerate() {
        let line = serde_json::to_string(item).expect("serialize");
        raw_bytes.extend_from_slice(line.as_bytes());
        raw_bytes.push(b'\n');
        if idx == 5 {
            raw_bytes.extend_from_slice(b"{\"bad\":\xff}\n");
        }
    }
    fs::write(&runtime_log_path, raw_bytes).expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        10,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        codex_source(Some(PROVIDER_SESSION_ID)),
    )
    .expect("build archive");
    assert_eq!(archive.latest_output.as_deref(), Some("Context compacted"));

    let archived = String::from_utf8(
        super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read archive"),
    )
    .expect("utf8 archive");
    assert!(!archived.contains("permission_requested"));
    assert!(!archived.contains("permission_resolved"));
    assert!(!archived.contains("usage_updated"));
    assert!(!archived.contains("\"type\":\"reasoning\""));

    let mut gz_file = fs::File::open(&archive.archive_path).expect("open chunked archive");
    assert!(
        super::session_log_chunked_gzip::read_chunk_index(&mut gz_file)
            .expect("read chunk index")
            .is_some(),
        "archive must include RWIDX001 chunk index"
    );

    let parsed: Vec<AgentStreamEventEnvelope> = archived
        .lines()
        .map(|line| serde_json::from_str(line).expect("parse archive line"))
        .collect();

    assert!(parsed.iter().any(|e| matches!(&e.event, AgentStreamEvent::ThreadStarted { thread_id } if thread_id == PROVIDER_SESSION_ID)));
    assert!(parsed.iter().any(
        |e| matches!(&e.event, AgentStreamEvent::ModelChanged { model_id } if model_id == "gpt-5")
    ));
    assert!(parsed.iter().any(|e| matches!(&e.event, AgentStreamEvent::EffortChanged { effort: Some(eff) } if eff == "high")));
    assert!(!parsed
        .iter()
        .any(|e| matches!(&e.event, AgentStreamEvent::UsageUpdated { .. })));
    assert!(parsed
        .iter()
        .any(|e| matches!(&e.event, AgentStreamEvent::TurnCompleted { .. })));
    assert!(parsed
        .iter()
        .any(|e| matches!(&e.event, AgentStreamEvent::TurnCanceled { .. })));
    assert!(parsed.iter().any(|e| matches!(
        &e.event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Compaction { .. },
            ..
        }
    )));

    assert!(!parsed.iter().any(|e| matches!(
        &e.event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { .. },
            ..
        }
    )));

    let tool_output = parsed.iter().find_map(|e| match &e.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail: ToolCallDetail::Shell { output, .. },
                    subagent_id,
                    ..
                },
            timestamp,
            ..
        } => Some((output.clone(), subagent_id.clone(), *timestamp)),
        _ => None,
    });
    let (tool_out, tool_sub, tool_ts) = tool_output.expect("tool call kept");
    let tool_out = tool_out.expect("tool output kept");
    assert!(tool_out.len() <= 64 * 1024);
    assert!(tool_out.starts_with("HEAD-START-"));
    assert!(tool_out.ends_with("-TAIL-END"));
    assert!(tool_out.contains("truncated"));
    assert_eq!(tool_sub.as_deref(), Some("sub-live"));
    assert_eq!(tool_ts, 1350);

    let last_event = parsed.last().expect("last event");
    assert!(matches!(
        &last_event.event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id,
                status: SubagentRosterStatus::Ended,
            },
            ..
        } if subagent_id == "sub-live"
    ));
    assert_eq!(
        parsed
            .iter()
            .filter(|e| matches!(
                &e.event,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::SubagentRoster {
                        subagent_id,
                        status: SubagentRosterStatus::Ended,
                    },
                    ..
                } if subagent_id == PROVIDER_SESSION_ID || subagent_id == "sub-done"
            ))
            .count(),
        1
    );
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
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 30,
        seq,
        epoch: "e".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: turn_id.map(str::to_string),
            seq,
            timestamp,
        },
        log_offset: None,
    }
}
