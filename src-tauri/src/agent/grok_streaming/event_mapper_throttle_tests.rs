//! `GrokStreamMapper` 80ms 前置累积与全边界尾帧刷出单测。

use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};

fn msg_chunk(text: &str) -> Value {
    json!({
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": text }
        }
    })
}

fn thought_chunk(text: &str) -> Value {
    json!({
        "update": {
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": text }
        }
    })
}

fn child_msg_chunk(child_id: &str, text: &str) -> Value {
    json!({
        "sessionId": child_id,
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": text }
        }
    })
}

fn child_thought_chunk(child_id: &str, text: &str) -> Value {
    json!({
        "sessionId": child_id,
        "update": {
            "sessionUpdate": "agent_thought_chunk",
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
                        text, subagent_id, ..
                    },
                ..
            } => Some((subagent_id.clone(), text.to_string())),
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                subagent_id,
                delta,
                ..
            }) => Some((subagent_id.clone(), delta.clone())),
            _ => None,
        })
        .collect()
}

fn reasoning_texts(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        text, subagent_id, ..
                    },
                ..
            } => Some((subagent_id.clone(), text.to_string())),
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::Reasoning,
                subagent_id,
                delta,
                ..
            }) => Some((subagent_id.clone(), delta.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn main_stream_coalesces_20_chunks_within_80ms_and_flushes_on_deadline() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("t-1".into());
    let t0 = Instant::now();

    let first = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("c0"), t0);
    assert_eq!(assistant_texts(&first), vec![(None, "c0".to_string())]);
    assert_eq!(mapper.next_flush_deadline(), None);

    let mut expected = String::from("c0");
    for i in 1..20 {
        let piece = format!("|{i}");
        expected.push_str(&piece);
        let events = mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk(&piece),
            t0 + Duration::from_millis(i * 2),
        );
        assert!(
            events.is_empty(),
            "80ms 窗口内第 {i} 个 chunk 不应立即发射: {events:?}"
        );
    }
    assert_eq!(
        mapper.next_flush_deadline(),
        Some(t0 + Duration::from_millis(80))
    );

    let (before_due, next_before) = mapper.flush_due_at(t0 + Duration::from_millis(79));
    assert!(before_due.is_empty());
    assert_eq!(next_before, Some(t0 + Duration::from_millis(80)));

    let (flushed, next_after) = mapper.flush_due_at(t0 + Duration::from_millis(80));
    assert_eq!(
        assistant_texts(&flushed),
        vec![(None, expected[2..].to_string())]
    );
    assert_eq!(next_after, None);

    let (again, _) = mapper.flush_due_at(t0 + Duration::from_millis(200));
    assert!(again.is_empty());

    let t_pending = t0 + Duration::from_millis(90);
    let _ = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("-manual"), t_pending);
    let flushed_now = mapper.flush_pending_at(t_pending + Duration::from_millis(2));
    assert_eq!(
        assistant_texts(&flushed_now),
        vec![(None, "-manual".to_string())]
    );
}

#[test]
fn child_stream_coalesces_20_chunks_and_flushes_on_deadline() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("t-child".into());
    let t0 = Instant::now();
    let child = "child-1";
    let _ = mapper.on_notification_at(
        "_x.ai/session/update",
        &json!({ "update": { "sessionUpdate": "subagent_spawned", "child_session_id": child } }),
        t0,
    );

    let first = mapper.on_notification_at(METHOD_SESSION_UPDATE, &child_msg_chunk(child, "k0"), t0);
    assert_eq!(
        assistant_texts(&first),
        vec![(Some(child.to_string()), "k0".to_string())]
    );

    let mut expected = String::from("k0");
    for i in 1..20 {
        let piece = format!("-{i}");
        expected.push_str(&piece);
        let events = mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg_chunk(child, &piece),
            t0 + Duration::from_millis(i * 2),
        );
        assert!(events.is_empty(), "子流窗口内不应立即发射: {events:?}");
    }

    let (flushed_msg, _) = mapper.flush_due_at(t0 + Duration::from_millis(80));
    assert_eq!(
        assistant_texts(&flushed_msg),
        vec![(Some(child.to_string()), expected[2..].to_string())]
    );

    let t1 = t0 + Duration::from_millis(100);
    let r0 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_thought_chunk(child, "think-0"),
        t1,
    );
    assert_eq!(
        reasoning_texts(&r0),
        vec![(Some(child.to_string()), "think-0".to_string())]
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_thought_chunk(child, "+tail"),
            t1 + Duration::from_millis(5)
        )
        .is_empty());
    let (flushed_thought, _) = mapper.flush_due_at(t1 + Duration::from_millis(80));
    assert_eq!(
        reasoning_texts(&flushed_thought),
        vec![(Some(child.to_string()), "+tail".to_string())]
    );
}

#[test]
fn flushes_tail_before_stream_switches_tool_call_and_subagent_finished() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("t-switch".into());
    let t0 = Instant::now();
    let child = "child-s";
    let _ = mapper.on_notification_at(
        "_x.ai/session/update",
        &json!({ "update": { "sessionUpdate": "subagent_spawned", "child_session_id": child } }),
        t0,
    );

    let _ = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("a1"), t0);
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-a2"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());

    let switch_to_reasoning = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &thought_chunk("r1"),
        t0 + Duration::from_millis(4),
    );
    assert_eq!(
        assistant_texts(&switch_to_reasoning),
        vec![(None, "-a2".to_string())]
    );
    assert_eq!(
        reasoning_texts(&switch_to_reasoning),
        vec![(None, "r1".to_string())]
    );

    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &thought_chunk("-r2"),
            t0 + Duration::from_millis(6)
        )
        .is_empty());
    let switch_to_child = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg_chunk(child, "c1"),
        t0 + Duration::from_millis(8),
    );
    assert_eq!(
        reasoning_texts(&switch_to_child),
        vec![(None, "-r2".to_string())]
    );
    assert_eq!(
        assistant_texts(&switch_to_child),
        vec![(Some(child.to_string()), "c1".to_string())]
    );

    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg_chunk(child, "-c2"),
            t0 + Duration::from_millis(10)
        )
        .is_empty());
    let before_tool = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": child,
            "update": { "sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "read", "rawInput": { "path": "a.rs" } }
        }),
        t0 + Duration::from_millis(12),
    );
    assert_eq!(before_tool.len(), 2);
    assert_eq!(
        assistant_texts(&before_tool[..1]),
        vec![(Some(child.to_string()), "-c2".to_string())]
    );
    assert!(matches!(
        &before_tool[1],
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { .. },
            ..
        }
    ));

    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-a3"),
            t0 + Duration::from_millis(14)
        )
        .is_empty());
    let on_finished = mapper.on_notification_at(
        "_x.ai/session/update",
        &json!({ "update": { "sessionUpdate": "subagent_finished", "child_session_id": child } }),
        t0 + Duration::from_millis(16),
    );
    assert_eq!(on_finished.len(), 2);
    assert_eq!(
        assistant_texts(&on_finished[..1]),
        vec![(None, "-a3".to_string())]
    );
    assert!(matches!(
        &on_finished[1],
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                status: SubagentRosterStatus::Ended,
                ..
            },
            ..
        }
    ));
}
