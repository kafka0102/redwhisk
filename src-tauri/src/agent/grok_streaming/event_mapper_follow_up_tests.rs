//! `session/prompt` 提前返回后的续写收尾。
//!
//! Grok 会在 prompt 结果之后换 `promptId` 继续吐正文，结束时只发
//! `turn_completed` / `response_completed` 用量通知。这条通知必须补一次
//! `TurnCompleted`，否则运行态不再收回，会话页停在「正在思考」。

use super::*;
use serde_json::json;

fn prompt_meta(prompt_id: &str) -> Value {
    json!({ "promptId": prompt_id, "agentTimestampMs": 1_790_517_500_401i64 })
}

#[test]
fn prompt_result_then_follow_up_stream_closes_on_later_turn_notification() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("local-1".into());
    let t0 = std::time::Instant::now();
    let t1 = t0 + std::time::Duration::from_millis(80);
    let events = mapper.on_notification_at(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}},"_meta":prompt_meta("p-1")}),
        t0,
    );
    assert!(matches!(
        events.as_slice(),
        [
            AgentStreamEvent::TurnStarted { .. },
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, message_id , subagent_id: _},
                ..
            },
        ] if text == "hi" && message_id.as_deref() == Some("grok-msg-p-1")
    ));

    let done = mapper.on_prompt_result_at(&json!({
        "stopReason": "end_turn",
        "_meta": {"promptId": "p-1", "usage": {"inputTokens": 10, "outputTokens": 1, "cachedReadTokens": 0}}
    }), t0);
    assert!(matches!(
        done.as_slice(),
        [AgentStreamEvent::TurnCompleted { stop_reason: Some(reason), .. }] if reason == "end_turn"
    ));
    assert!(!mapper.is_turn_active());

    // prompt 刚结束、还没有续写时，迟到的用量通知不得再收尾一次。
    let late = mapper.on_notification_at(
        "_x.ai/session_notification",
        &json!({"update":{"sessionUpdate":"turn_completed","prompt_id":"p-1","usage":{"inputTokens":10,"outputTokens":1,"cachedReadTokens":0}}}),
        t0,
    );
    assert!(
        late.is_empty(),
        "同一 prompt 已由 prompt 结果计入，不得再记一次"
    );

    let more = mapper.on_notification_at(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"!"}},"_meta":prompt_meta("task-completed-call-20b778ba-1")}),
        t1,
    );
    assert!(
        mapper.is_turn_active(),
        "prompt 返回后的续写必须重新打开 turn"
    );
    match more.as_slice() {
        [AgentStreamEvent::TimelineDelta(delta)]
            if delta.kind
                == crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage =>
        {
            assert_eq!(delta.base_utf16_len, 2);
            assert_eq!(delta.delta, "!");
            assert_eq!(
                delta.message_id.as_deref(),
                Some("grok-msg-p-1"),
                "续写不得因 promptId 变化拆成第二条消息"
            );
        }
        other => panic!("unexpected {other:?}"),
    }

    let closed = mapper.on_notification_at(
        "_x.ai/session_notification",
        &json!({"update":{"sessionUpdate":"turn_completed","prompt_id":"follow-up","usage":{"inputTokens":12,"outputTokens":2,"cachedReadTokens":0}}}),
        t1,
    );
    assert!(
        matches!(
            closed.as_slice(),
            [
                AgentStreamEvent::UsageUpdated { .. },
                AgentStreamEvent::TurnCompleted {
                    stop_reason: None,
                    ..
                },
            ]
        ),
        "续写结束的 turn_completed 必须收尾，实际 {closed:?}"
    );
    assert!(!mapper.is_turn_active());

    let again = mapper.on_notification_at(
        "_x.ai/session_notification",
        &json!({"update":{"sessionUpdate":"response_completed","prompt_id":"follow-up","usage":{"inputTokens":12,"outputTokens":2,"cachedReadTokens":0}}}),
        t1,
    );
    assert!(again.is_empty(), "同一续写 prompt 不得再记一次用量");
}

#[test]
fn on_steer_increments_segment_clears_buffers_and_isolates_message_ids() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("local-1".into());
    mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"t1"}},"_meta":prompt_meta("p-1")}),
    );
    mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"seg0"}},"_meta":prompt_meta("p-1")}),
    );

    assert_eq!(mapper.on_steer().as_deref(), Some("p-1"));
    assert!(mapper.assistant_text().is_empty());
    assert!(mapper.reasoning_text().is_empty());

    let after_steer_thought = mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"t2"}},"_meta":prompt_meta("p-1")}),
    );
    assert!(matches!(
        after_steer_thought.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, .. },
            ..
        }] if text == "t2"
    ));

    let t_steer = std::time::Instant::now();
    let after_steer_msg = mapper.on_notification_at(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"seg1"}},"_meta":prompt_meta("p-1")}),
        t_steer,
    );
    let after_steer_msg = {
        let _ = after_steer_msg;
        mapper.on_notification_at(
            "session/update",
            &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"-cont"}},"_meta":prompt_meta("p-1")}),
            t_steer + std::time::Duration::from_millis(80),
        )
    };
    match after_steer_msg.as_slice() {
        [AgentStreamEvent::TimelineDelta(delta)]
            if delta.kind
                == crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage =>
        {
            assert_eq!(delta.base_utf16_len, 4);
            assert_eq!(delta.delta, "-cont");
            assert_eq!(delta.message_id.as_deref(), Some("grok-msg-p-1-s1"));
            assert_eq!(delta.subagent_id, None);
        }
        other => panic!("unexpected {other:?}"),
    }

    assert_eq!(mapper.on_steer().as_deref(), Some("p-1"));
    let second_steer_msg = mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"seg2"}},"_meta":prompt_meta("p-1")}),
    );
    match second_steer_msg.as_slice() {
        [AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::AssistantMessage {
                    text,
                    message_id,
                    subagent_id: None,
                },
            ..
        }] => {
            assert_eq!(text, "seg2");
            assert_eq!(message_id.as_deref(), Some("grok-msg-p-1-s2"));
        }
        other => panic!("unexpected {other:?}"),
    }

    // 新轮次必须重置分段序号。
    mapper.begin_turn("local-2".into());
    let next_turn = mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"fresh"}}}),
    );
    assert!(matches!(
        next_turn.as_slice(),
        [
            AgentStreamEvent::TurnStarted { .. },
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text,
                    message_id: Some(id),
                    ..
                },
                ..
            }
        ] if text == "fresh" && id == "grok-msg-local-2"
    ));
}

#[test]
fn interjection_notification_is_ignored_without_emitting_turn_started_or_user_message() {
    let mut mapper = GrokStreamMapper::new();
    mapper.begin_turn("local-1".into());
    let events = mapper.on_notification(
        "_x.ai/session/interjection",
        &json!({
            "sessionId": "s-1",
            "interjectionId": "grok-interject-1",
            "text": "steer text"
        }),
    );
    assert!(events.is_empty(), "expected empty events, got {events:?}");
}
