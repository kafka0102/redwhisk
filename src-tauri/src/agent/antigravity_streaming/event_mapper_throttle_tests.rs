//! `AntigravityStreamMapper` 80ms 前置累积与切段边界尾帧刷出单测。

use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, ToolCallDetail};

fn main_msg(id: Option<&str>, text: &str) -> Value {
    let mut update = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } });
    if let Some(id) = id {
        update["messageId"] = json!(id);
    }
    json!({ "sessionId": "parent-1", "update": update })
}

fn main_thought(id: Option<&str>, text: &str) -> Value {
    let mut update = json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": text } });
    if let Some(id) = id {
        update["messageId"] = json!(id);
    }
    json!({ "sessionId": "parent-1", "update": update })
}

fn child_msg(child: &str, id: Option<&str>, text: &str) -> Value {
    let mut update = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } });
    if let Some(id) = id {
        update["messageId"] = json!(id);
    }
    json!({ "sessionId": child, "update": update })
}

fn child_thought(child: &str, id: Option<&str>, text: &str) -> Value {
    let mut update = json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": text } });
    if let Some(id) = id {
        update["messageId"] = json!(id);
    }
    json!({ "sessionId": child, "update": update })
}

fn assistant_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, Option<String>, String)> {
    events
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        text,
                        message_id,
                        subagent_id,
                    },
                ..
            } => Some((subagent_id.clone(), message_id.clone(), text.to_string())),
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                message_id,
                subagent_id,
                delta,
                ..
            }) => Some((subagent_id.clone(), message_id.clone(), delta.clone())),
            _ => None,
        })
        .collect()
}

fn reasoning_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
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
fn main_and_child_streams_coalesce_within_80ms_and_flush_on_deadline() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());
    mapper.register_child_session("child-1");
    let _ = mapper.begin_turn("turn-1".into());
    let t0 = Instant::now();

    let first = mapper.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "c0"), t0);
    assert_eq!(
        assistant_items(&first),
        vec![(None, Some("m1".into()), "c0".into())]
    );
    let mut expected = String::from("c0");
    for i in 1..20 {
        let piece = format!(".{i}");
        expected.push_str(&piece);
        let ev = mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &main_msg(Some("m1"), &piece),
            t0 + Duration::from_millis(i * 2),
        );
        assert!(ev.is_empty(), "主流 80ms 内不应逐帧发射: {ev:?}");
    }
    let (flushed, next) = mapper.flush_due_at(t0 + Duration::from_millis(80));
    assert_eq!(
        assistant_items(&flushed),
        vec![(None, Some("m1".into()), expected[2..].to_string())]
    );
    assert_eq!(next, None);

    let t1 = t0 + Duration::from_millis(100);
    let c0 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg("child-1", None, "cm0"),
        t1,
    );
    assert_eq!(
        assistant_items(&c0),
        vec![(
            Some("child-1".into()),
            Some("antigravity-msg-child-1-0".into()),
            "cm0".into()
        )]
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg("child-1", None, "+cm1"),
            t1 + Duration::from_millis(4)
        )
        .is_empty());
    let (c_flushed, _) = mapper.flush_due_at(t1 + Duration::from_millis(80));
    assert_eq!(
        assistant_items(&c_flushed),
        vec![(
            Some("child-1".into()),
            Some("antigravity-msg-child-1-0".into()),
            "+cm1".into()
        )]
    );

    let t2 = t1 + Duration::from_millis(100);
    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_thought("child-1", Some("ct-1"), "ct0"),
        t2,
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_thought("child-1", Some("ct-1"), "+ct1"),
            t2 + Duration::from_millis(4)
        )
        .is_empty());
    let (ct_flushed, _) = mapper.flush_due_at(t2 + Duration::from_millis(80));
    assert_eq!(
        reasoning_items(&ct_flushed),
        vec![(Some("child-1".into()), "+ct1".into())]
    );
}

#[test]
fn flushes_tail_before_id_switch_steer_child_rollover_tool_and_bind_subagent() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());
    mapper.register_child_session("child-1");
    let _ = mapper.begin_turn("turn-b".into());
    let t0 = Instant::now();
    let ms = |n: u64| t0 + Duration::from_millis(n);

    let _ = mapper.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "p1"), t0);
    assert!(mapper
        .on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+p2"), ms(2))
        .is_empty());
    let switch_id =
        mapper.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m2"), "next"), ms(4));
    assert_eq!(
        assistant_items(&switch_id),
        vec![
            (None, Some("m1".into()), "+p2".into()),
            (None, Some("m2".into()), "next".into())
        ]
    );

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &main_thought(Some("th-1"), "rt1"),
        ms(5),
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &main_thought(Some("th-1"), "+rt2"),
            ms(6)
        )
        .is_empty());
    let switch_th =
        mapper.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m2"), "+tail"), ms(7));
    assert_eq!(reasoning_items(&switch_th), vec![(None, "+rt2".into())]);
    let (_gen, steer_flushed) = mapper.begin_steer_at(ms(8));
    assert_eq!(
        assistant_items(&steer_flushed),
        vec![(None, Some("m2".into()), "+tail".into())]
    );
    assert!(mapper.flush_pending_at(ms(9)).is_empty());

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg("child-1", None, "seg0"),
        ms(10),
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg("child-1", None, "+seg0b"),
            ms(12)
        )
        .is_empty());
    let to_child_thought = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_thought("child-1", None, "th0"),
        ms(14),
    );
    assert_eq!(
        assistant_items(&to_child_thought),
        vec![(
            Some("child-1".into()),
            Some("antigravity-msg-child-1-0".into()),
            "+seg0b".into()
        )]
    );
    assert_eq!(
        reasoning_items(&to_child_thought),
        vec![(Some("child-1".into()), "th0".into())]
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_thought("child-1", None, "+th1"),
            ms(16)
        )
        .is_empty());
    let child_tool = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({ "sessionId": "child-1", "update": { "sessionUpdate": "tool_call", "toolCallId": "tc-c", "title": "read" } }),
        ms(18),
    );
    assert_eq!(
        reasoning_items(&child_tool[..1]),
        vec![(Some("child-1".into()), "+th1".into())]
    );

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &main_msg(Some("m-sub"), "launch "),
        ms(20),
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &main_msg(Some("m-sub"), "worker"),
            ms(22)
        )
        .is_empty());
    let bound = mapper.bind_subagent_launch_at("child-2", None, Some("Explore".into()), ms(24));
    assert_eq!(bound.len(), 2);
    assert_eq!(
        assistant_items(&bound[..1]),
        vec![(None, Some("m-sub-s1".into()), "worker".into())]
    );
    assert!(matches!(
        &bound[1],
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                detail: ToolCallDetail::CollabAgent { .. },
                ..
            },
            ..
        }
    ));

    let _ = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg("child-2", None, "im1"),
        ms(26),
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg("child-2", None, "+im2"),
            ms(28)
        )
        .is_empty());
    let roll_explicit = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg("child-2", Some("exp-1"), "ex1"),
        ms(30),
    );
    assert_eq!(
        assistant_items(&roll_explicit),
        vec![
            (
                Some("child-2".into()),
                Some("antigravity-msg-child-2-0".into()),
                "+im2".into()
            ),
            (Some("child-2".into()), Some("exp-1".into()), "ex1".into()),
        ]
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_msg("child-2", Some("exp-1"), "+ex1b"),
            ms(31)
        )
        .is_empty());
    let flush_exp = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_thought("child-2", None, "ith1"),
        ms(32),
    );
    assert_eq!(
        assistant_items(&flush_exp),
        vec![(Some("child-2".into()), Some("exp-1".into()), "+ex1b".into())]
    );
    assert!(mapper
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &child_thought("child-2", None, "+ith2"),
            ms(34)
        )
        .is_empty());
    let th_to_exp = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_msg("child-2", Some("exp-2"), "ex2"),
        ms(36),
    );
    assert_eq!(
        reasoning_items(&th_to_exp),
        vec![(Some("child-2".into()), "+ith2".into())]
    );
    assert_eq!(
        assistant_items(&th_to_exp),
        vec![(Some("child-2".into()), Some("exp-2".into()), "ex2".into())]
    );
}
