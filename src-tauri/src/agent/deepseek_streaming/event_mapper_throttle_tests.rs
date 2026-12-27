//! `DeepSeekStreamMapper` 80ms 前置累积与全边界尾帧刷出单测。

use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn msg_chunk(id: &str, text: &str) -> Value {
    json!({
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "messageId": id,
            "content": { "type": "text", "text": text }
        }
    })
}

fn thought_chunk(id: &str, text: &str) -> Value {
    json!({
        "update": {
            "sessionUpdate": "agent_thought_chunk",
            "messageId": id,
            "content": { "type": "text", "text": text }
        }
    })
}

fn assistant_texts(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        text, message_id, ..
                    },
                ..
            } => Some((message_id.clone(), text.to_string())),
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                message_id,
                delta,
                ..
            }) => Some((message_id.clone(), delta.clone())),
            _ => None,
        })
        .collect()
}

fn reasoning_entries(events: &[AgentStreamEvent]) -> Vec<(String, Option<u64>)> {
    events
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        text, duration_ms, ..
                    },
                ..
            } => Some((text.to_string(), *duration_ms)),
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::Reasoning,
                delta,
                duration_ms,
                ..
            }) => Some((delta.clone(), *duration_ms)),
            _ => None,
        })
        .collect()
}

#[test]
fn coalesces_messages_and_thoughts_within_80ms_preserving_thought_duration_ms() {
    let mut mapper = DeepSeekStreamMapper::new();
    let _ = mapper.begin_turn("turn-1".into());
    let t0 = Instant::now();

    let first_t =
        mapper.on_notification_at(METHOD_SESSION_UPDATE, &thought_chunk("th-1", "t0"), t0);
    let r0 = reasoning_entries(&first_t);
    assert_eq!(r0.len(), 1);
    assert_eq!(r0[0].0, "t0");
    assert!(r0[0].1.is_some_and(|d| d >= 1));

    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &thought_chunk("th-1", "+t1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &thought_chunk("th-1", "+t2"),
            t0 + Duration::from_millis(4)
        )
        .is_empty());

    let (flushed_t, _) = mapper.flush_due_at(t0 + Duration::from_millis(80));
    let rf = reasoning_entries(&flushed_t);
    assert_eq!(rf.len(), 1);
    assert_eq!(rf[0].0, "+t1+t2");
    assert!(rf[0].1.is_some_and(|d| d >= 1));

    let t1 = t0 + Duration::from_millis(100);
    let first_m = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("m-1", "m0"), t1);
    assert_eq!(
        assistant_texts(&first_m),
        vec![(Some("m-1".into()), "m0".into())]
    );
    let mut expected = String::from("m0");
    for i in 1..20 {
        let piece = format!("-{i}");
        expected.push_str(&piece);
        let ev = mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("m-1", &piece),
            t1 + Duration::from_millis(i * 2),
        );
        assert!(
            ev.is_empty(),
            "80ms 窗口内第 {i} 段消息不应立刻发射: {ev:?}"
        );
    }
    let (flushed_m, next) = mapper.flush_due_at(t1 + Duration::from_millis(80));
    assert_eq!(
        assistant_texts(&flushed_m),
        vec![(Some("m-1".into()), expected[2..].to_string())]
    );
    assert_eq!(next, None);

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m-1", "+manual"),
        t1 + Duration::from_millis(90),
    );
    let manual = mapper.flush_pending_at(t1 + Duration::from_millis(92));
    assert_eq!(
        assistant_texts(&manual),
        vec![(Some("m-1".into()), "+manual".to_string())]
    );
}

#[test]
fn flushes_tail_before_id_switch_tool_call_begin_turn_prompt_result_and_error() {
    let t0 = Instant::now();
    let mut mapper = DeepSeekStreamMapper::new();
    let _ = mapper.begin_turn("turn-a".into());

    let _ = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("m1", "a1"), t0);
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("m1", "+a2"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());

    let switch_id = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m2", "b1"),
        t0 + Duration::from_millis(4),
    );
    assert_eq!(
        assistant_texts(&switch_id),
        vec![
            (Some("m1".into()), "+a2".into()),
            (Some("m2".into()), "b1".into())
        ]
    );

    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("m2", "+b2"),
            t0 + Duration::from_millis(6)
        )
        .is_empty());
    let tool = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "read" } }),
        t0 + Duration::from_millis(8),
    );
    assert_eq!(tool.len(), 2);
    assert_eq!(
        assistant_texts(&tool[..1]),
        vec![(Some("m2".into()), "+b2".into())]
    );
    assert!(matches!(
        &tool[1],
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { .. },
            ..
        }
    ));

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m2", "+b3"),
        t0 + Duration::from_millis(10),
    );
    let next_turn = mapper.begin_turn_at("turn-b".into(), t0 + Duration::from_millis(12));
    assert_eq!(next_turn.len(), 2);
    assert_eq!(
        assistant_texts(&next_turn[..1]),
        vec![(Some("m2".into()), "+b3".into())]
    );
    assert!(
        matches!(&next_turn[1], AgentStreamEvent::TurnStarted { turn_id: Some(id) } if id == "turn-b")
    );

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m3", "r1"),
        t0 + Duration::from_millis(14),
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("m3", "+r2"),
            t0 + Duration::from_millis(16)
        )
        .is_empty());
    let done = mapper.on_prompt_result_at(
        "turn-b",
        &json!({ "stopReason": "end_turn" }),
        t0 + Duration::from_millis(18),
    );
    assert_eq!(done.len(), 2);
    assert_eq!(
        assistant_texts(&done[..1]),
        vec![(Some("m3".into()), "+r2".into())]
    );
    assert!(matches!(&done[1], AgentStreamEvent::TurnCompleted { .. }));

    let _ = mapper.begin_turn_at("turn-c".into(), t0 + Duration::from_millis(20));
    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m4", "e1"),
        t0 + Duration::from_millis(22),
    );
    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("m4", "+e2"),
        t0 + Duration::from_millis(24),
    );
    let failed = mapper.on_prompt_error_at("turn-c", "oops".into(), t0 + Duration::from_millis(26));
    assert_eq!(failed.len(), 2);
    assert_eq!(
        assistant_texts(&failed[..1]),
        vec![(Some("m4".into()), "+e2".into())]
    );
    assert!(matches!(&failed[1], AgentStreamEvent::TurnFailed { .. }));
}
