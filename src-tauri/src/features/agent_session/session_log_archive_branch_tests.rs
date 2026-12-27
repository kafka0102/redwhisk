use super::build_issue_session_archive;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, AgentUsage,
};
use std::fs;
use std::path::Path;

#[test]
fn turn_started_boundary_flushes_immediately_without_coalescing() {
    assert_single_turn_boundary_flushes_reasoning(AgentStreamEvent::TurnStarted {
        turn_id: Some("t2".to_string()),
    });
}

#[test]
fn turn_completed_boundary_flushes_immediately_without_coalescing() {
    assert_single_turn_boundary_flushes_reasoning(AgentStreamEvent::TurnCompleted {
        turn_id: Some("t1".to_string()),
        usage: None,
        stop_reason: None,
        subtype: None,
    });
}

#[test]
fn turn_canceled_boundary_flushes_immediately_without_coalescing() {
    assert_single_turn_boundary_flushes_reasoning(AgentStreamEvent::TurnCanceled {
        turn_id: Some("t1".to_string()),
        reason: "user canceled".to_string(),
    });
}

#[test]
fn turn_failed_boundary_flushes_immediately_without_coalescing() {
    assert_single_turn_boundary_flushes_reasoning(AgentStreamEvent::TurnFailed {
        turn_id: Some("t1".to_string()),
        error: "network failed".to_string(),
        code: None,
    });
}

#[test]
fn non_reasoning_snapshot_does_not_defer_usage_updated_or_coalesce_across_it() {
    let events = vec![
        assistant(1, 10, "draft 1", "m1"),
        env(
            2,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            },
        ),
        assistant(3, 20, "draft 2", "m1"),
    ];

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 3);
    assert_assistant(&parsed[0], "draft 1", "m1");
    assert!(matches!(
        &parsed[1].event,
        AgentStreamEvent::UsageUpdated { .. }
    ));
    assert_assistant(&parsed[2], "draft 2", "m1");
}

#[test]
fn push_snapshot_does_not_backfill_on_reasoning_switch_but_backfills_on_non_reasoning() {
    let events = vec![
        reasoning(1, "t1", 100, "main think", None),
        reasoning(2, "t1", 150, "sub think", Some("sub-a")),
        assistant(3, 280, "final answer", "m-final"),
    ];

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 3);
    assert_reasoning(&parsed[0], "t1", "main think", None, None);
    assert_reasoning(&parsed[1], "t1", "sub think", Some(130), Some("sub-a"));
    assert_assistant(&parsed[2], "final answer", "m-final");
}

#[test]
fn completed_reasoning_with_duration_does_not_defer_usage_updated() {
    let events = vec![
        reasoning_with_duration(1, "t1", 100, "done 1", Some(40)),
        env(
            2,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            },
        ),
        reasoning_with_duration(3, "t1", 150, "done 2", Some(60)),
    ];

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 3);
    assert_reasoning(&parsed[0], "t1", "done 1", Some(40), None);
    assert!(matches!(
        &parsed[1].event,
        AgentStreamEvent::UsageUpdated { .. }
    ));
    assert_reasoning(&parsed[2], "t1", "done 2", Some(60), None);
}

#[test]
fn deferred_controls_coalesces_up_to_32_usage_events_between_reasoning() {
    let events = build_deferred_usage_sequence(32);

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 34);
    assert_reasoning(&parsed[0], "t1", "part 2", Some(150), None);
    assert_usage_slice(&parsed[1..33], 32);
    assert_user_message(&parsed[33], "t1");
}

#[test]
fn deferred_controls_flushes_when_exceeding_32_usage_events_between_reasoning() {
    let events = build_deferred_usage_sequence(33);

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 36);
    assert_reasoning(&parsed[0], "t1", "part 1", None, None);
    assert_usage_slice(&parsed[1..34], 33);
    assert_reasoning(&parsed[34], "t1", "part 2", Some(50), None);
    assert_user_message(&parsed[35], "t1");
}

fn assert_single_turn_boundary_flushes_reasoning(boundary: AgentStreamEvent) {
    let events = vec![
        reasoning(1, "t1", 100, "turn 1 thinking", None),
        env(2, boundary.clone()),
        reasoning(3, "t2", 500, "turn 2 thinking", None),
        user_msg(4, "t2", 600),
    ];

    let parsed = build_archive(&events);
    assert_eq!(parsed.len(), 4);
    assert_reasoning(&parsed[0], "t1", "turn 1 thinking", None, None);
    assert_eq!(parsed[1].event, boundary);
    assert_reasoning(&parsed[2], "t2", "turn 2 thinking", Some(100), None);
    assert_user_message(&parsed[3], "t2");
}

fn build_deferred_usage_sequence(usage_count: usize) -> Vec<AgentStreamEventEnvelope> {
    let mut events = vec![reasoning(1, "t1", 100, "part 1", None)];
    for offset in 0..usage_count {
        events.push(env(
            2 + offset as u64,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage::default(),
            },
        ));
    }
    let next_seq = 2 + usage_count as u64;
    events.push(reasoning(next_seq, "t1", 200, "part 2", None));
    events.push(user_msg(next_seq + 1, "t1", 250));
    events
}

fn assert_usage_slice(slice: &[AgentStreamEventEnvelope], expected_len: usize) {
    assert_eq!(slice.len(), expected_len);
    for (idx, item) in slice.iter().enumerate() {
        assert!(
            matches!(&item.event, AgentStreamEvent::UsageUpdated { .. }),
            "unexpected event at usage index {idx}: {:?}",
            item.event
        );
    }
}

fn assert_user_message(envelope: &AgentStreamEventEnvelope, expected_turn_id: &str) {
    assert!(
        matches!(
            &envelope.event,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage {
                    text, message_id, ..
                },
                turn_id,
                ..
            } if turn_id.as_deref() == Some(expected_turn_id)
                && text == "follow up"
                && message_id.as_deref() == Some("u2")
        ),
        "unexpected user message envelope: {:?}",
        envelope.event
    );
}

fn assert_reasoning(
    envelope: &AgentStreamEventEnvelope,
    expected_turn_id: &str,
    expected_text: &str,
    expected_duration_ms: Option<u64>,
    expected_subagent_id: Option<&str>,
) {
    assert!(
        matches!(
            &envelope.event,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { text, duration_ms, subagent_id },
                turn_id,
                ..
            } if turn_id.as_deref() == Some(expected_turn_id)
                && text == expected_text
                && *duration_ms == expected_duration_ms
                && subagent_id.as_deref() == expected_subagent_id
        ),
        "unexpected reasoning envelope: {:?}",
        envelope.event
    );
}

fn assert_assistant(
    envelope: &AgentStreamEventEnvelope,
    expected_text: &str,
    expected_message_id: &str,
) {
    assert!(
        matches!(
            &envelope.event,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, message_id, subagent_id },
                ..
            } if text == expected_text
                && message_id.as_deref() == Some(expected_message_id)
                && subagent_id.is_none()
        ),
        "unexpected assistant envelope: {:?}",
        envelope.event
    );
}

fn build_archive(events: &[AgentStreamEventEnvelope]) -> Vec<AgentStreamEventEnvelope> {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let runtime_log_path = temp_dir.path().join("runtime.jsonl");
    let body = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&runtime_log_path, format!("{body}\n")).expect("write runtime log");

    let source = TuiSessionLogSource::new(Some(&AgentType::Codex), None, None::<&Path>);
    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        20,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "json",
        source,
    )
    .expect("build archive");
    String::from_utf8(
        super::session_log_gzip::read_session_log_to_bytes(Path::new(&archive.archive_path))
            .expect("read archive"),
    )
    .expect("utf8 archive")
    .lines()
    .map(|line| serde_json::from_str(line).expect("parse archive event"))
    .collect()
}

fn reasoning(
    seq: u64,
    turn_id: &str,
    timestamp: i64,
    text: &str,
    subagent_id: Option<&str>,
) -> AgentStreamEventEnvelope {
    reasoning_snapshot(seq, turn_id, timestamp, text, None, subagent_id)
}

fn reasoning_with_duration(
    seq: u64,
    turn_id: &str,
    timestamp: i64,
    text: &str,
    duration_ms: Option<u64>,
) -> AgentStreamEventEnvelope {
    reasoning_snapshot(seq, turn_id, timestamp, text, duration_ms, None)
}

fn reasoning_snapshot(
    seq: u64,
    turn_id: &str,
    timestamp: i64,
    text: &str,
    duration_ms: Option<u64>,
    subagent_id: Option<&str>,
) -> AgentStreamEventEnvelope {
    timeline_ts(
        seq,
        turn_id,
        timestamp,
        AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms,
            subagent_id: subagent_id.map(str::to_string),
        },
    )
}

fn user_msg(seq: u64, turn_id: &str, timestamp: i64) -> AgentStreamEventEnvelope {
    timeline_ts(
        seq,
        turn_id,
        timestamp,
        AgentTimelineItem::UserMessage {
            text: "follow up".to_string(),
            message_id: Some("u2".to_string()),
            attachments: Vec::new(),
        },
    )
}

fn assistant(seq: u64, timestamp: i64, text: &str, message_id: &str) -> AgentStreamEventEnvelope {
    timeline_ts(
        seq,
        "t1",
        timestamp,
        AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: Some(message_id.to_string()),
            subagent_id: None,
        },
    )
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
    turn_id: &str,
    timestamp: i64,
    item: AgentTimelineItem,
) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item,
            turn_id: Some(turn_id.to_string()),
            seq,
            timestamp,
        },
    )
}
