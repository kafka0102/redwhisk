//! `AntigravityStreamMapper` 单测。

use super::*;
use crate::types::agent_session_stream::{SessionTokenMerge, ToolCallDetail};
use serde_json::json;

#[test]
fn accumulates_message_and_thought_chunks_by_stable_id() {
    let mut mapper = AntigravityStreamMapper::new();
    let started = mapper.begin_turn("turn-1".into());
    assert_eq!(
        started,
        AgentStreamEvent::TurnStarted {
            turn_id: Some("turn-1".into()),
        }
    );
    assert!(mapper.is_turn_active());
    assert_eq!(mapper.current_turn_id().as_deref(), Some("turn-1"));

    let t1 = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_thought_chunk",
                "messageId": "th-1",
                "content": { "type": "text", "text": "Step 1: " }
            }
        }),
    );
    let t2 = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_thought_chunk",
                "messageId": "th-1",
                "content": { "type": "text", "text": "inspect files" }
            }
        }),
    );
    assert!(matches!(
        t1.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, duration_ms: None, .. },
            ..
        }] if text == "Step 1: "
    ));
    assert!(matches!(
        t2.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, duration_ms: None, .. },
            ..
        }] if text == "Step 1: inspect files"
    ));

    let m1 = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "messageId": "msg-a",
                "content": { "type": "text", "text": "Hello " }
            }
        }),
    );
    let m2 = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "messageId": "msg-a",
                "content": { "type": "text", "text": "world" }
            }
        }),
    );
    let m_other = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "messageId": "msg-b",
                "content": { "type": "text", "text": "Second" }
            }
        }),
    );

    assert!(matches!(
        m1.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. },
            ..
        }] if text == "Hello " && id == "msg-a"
    ));
    assert!(matches!(
        m2.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. },
            ..
        }] if text == "Hello world" && id == "msg-a"
    ));
    assert!(matches!(
        m_other.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. },
            ..
        }] if text == "Second" && id == "msg-b"
    ));
}

#[test]
fn merges_tool_call_and_updates_across_pending_in_progress_completed_and_failed() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.begin_turn("turn-tool".into());

    let opened = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call-1",
                "status": "pending",
                "rawInput": { "path": "src/lib.rs" }
            }
        }),
    );
    assert!(matches!(
        opened.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                status: ToolCallStatus::Running,
                ..
            },
            ..
        }] if call_id == "call-1"
    ));

    let running = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-1",
                "status": "in_progress",
                "title": "Read src/lib.rs",
                "kind": "read",
                "locations": [{ "path": "src/lib.rs" }]
            }
        }),
    );
    assert!(matches!(
        running.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                name,
                status: ToolCallStatus::Running,
                detail: ToolCallDetail::Read { path, content: None },
                ..
            },
            ..
        }] if name == "read" && path == "src/lib.rs"
    ));

    let completed = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-1",
                "status": "completed",
                "rawOutput": "pub mod agent;"
            }
        }),
    );
    assert!(matches!(
        completed.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                name,
                status: ToolCallStatus::Completed,
                detail: ToolCallDetail::Read { path, content: Some(body) },
                error: None,
                ..
            },
            ..
        }] if name == "read" && path == "src/lib.rs" && body == "pub mod agent;"
    ));

    let failed = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-2",
                "title": "Run command",
                "kind": "execute",
                "status": "failed",
                "rawInput": { "command": "false" },
                "rawOutput": "exit status 1"
            }
        }),
    );
    assert!(matches!(
        failed.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                status: ToolCallStatus::Failed,
                detail: ToolCallDetail::Shell { command, output: None, .. },
                error: Some(err),
                ..
            },
            ..
        }] if call_id == "call-2" && name == "shell" && command == "false" && err == "exit status 1"
    ));
}

#[test]
fn emits_usage_update_and_preserves_context_window_on_prompt_completion() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.begin_turn("turn-u".into());

    let update_events = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "usage_update",
                "used": 14500,
                "size": 1000000
            }
        }),
    );
    match update_events.as_slice() {
        [AgentStreamEvent::UsageUpdated { usage }] => {
            assert_eq!(usage.context_window_used_tokens, Some(14500));
            assert_eq!(usage.context_window_max_tokens, Some(1000000));
            assert_eq!(usage.session_token_input, None);
            assert_eq!(usage.session_token_output, None);
            assert_eq!(usage.session_token_cache, None);
        }
        other => panic!("expected UsageUpdated, got {other:?}"),
    }

    let done = mapper.on_prompt_result(
        "turn-u",
        &json!({
            "stopReason": "end_turn",
            "usage": {
                "inputTokens": 26707,
                "outputTokens": 112,
                "cachedReadTokens": 22420,
                "cachedWriteTokens": 0,
                "totalTokens": 49239
            }
        }),
    );
    match done.as_slice() {
        [AgentStreamEvent::TurnCompleted {
            turn_id: Some(id),
            usage: Some(usage),
            stop_reason: Some(reason),
            subtype: None,
        }] => {
            assert_eq!(id, "turn-u");
            assert_eq!(reason, "end_turn");
            assert_eq!(usage.session_token_input, Some(4287));
            assert_eq!(usage.session_token_output, Some(112));
            assert_eq!(usage.session_token_cache, Some(22420));
            assert_eq!(usage.context_window_used_tokens, Some(14500));
            assert_eq!(usage.context_window_max_tokens, Some(1000000));
            assert_eq!(usage.session_token_merge, SessionTokenMerge::TurnCommit);
        }
        other => panic!("expected TurnCompleted with usage, got {other:?}"),
    }
    assert!(!mapper.is_turn_active());
}

#[test]
fn ignores_unknown_updates_and_handles_cancel_error_exit_and_stale_turns() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.begin_turn("turn-a".into());

    for (method, params) in [
        (
            METHOD_SESSION_UPDATE,
            json!({ "update": { "sessionUpdate": "available_commands_update", "commands": [] } }),
        ),
        (
            METHOD_SESSION_UPDATE,
            json!({ "update": { "sessionUpdate": "session_info_update", "title": "   " } }),
        ),
        (
            METHOD_SESSION_UPDATE,
            json!({ "update": { "sessionUpdate": "future_unknown_event", "payload": 1 } }),
        ),
        ("other/notification", json!({ "x": 1 })),
    ] {
        assert!(
            mapper.on_notification(method, &params).is_empty(),
            "unknown notification must be ignored without errors: {method}"
        );
    }

    let title_events = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "session_info_update", "title": "  hello  " } }),
    );
    assert_eq!(
        title_events,
        vec![AgentStreamEvent::SessionTitleUpdated {
            title: "hello".into(),
        }]
    );

    let _ = mapper.begin_turn("turn-b".into());
    assert!(mapper
        .on_prompt_result("turn-a", &json!({ "stopReason": "end_turn" }))
        .is_empty());
    assert!(mapper.on_prompt_error("turn-a", "stale".into()).is_empty());
    assert!(mapper.is_turn_active());

    let cancelled = mapper.on_prompt_result("turn-b", &json!({ "stopReason": "cancelled" }));
    assert!(matches!(
        cancelled.as_slice(),
        [AgentStreamEvent::TurnCanceled { turn_id: Some(id), .. }] if id == "turn-b"
    ));
    assert!(!mapper.is_turn_active());
    assert!(mapper.on_cancel().is_none());
    assert!(mapper.on_process_exit("eof".into()).is_none());

    let _ = mapper.begin_turn("turn-c".into());
    let exited = mapper.on_process_exit("process crashed".into());
    assert!(matches!(
        exited,
        Some(AgentStreamEvent::TurnFailed { turn_id: Some(id), error, .. })
            if id == "turn-c" && error == "process crashed"
    ));
}

#[test]
fn steer_generations_isolate_chunks_accumulate_usage_and_preserve_tools() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.begin_turn("turn-s".into());
    let gen1 = mapper.active_prompt_gen();
    assert!(gen1 >= 1);

    let chunk = |kind: &str, id: Option<&str>, text: &str| {
        let mut update =
            json!({ "sessionUpdate": kind, "content": { "type": "text", "text": text } });
        if let Some(id) = id {
            update["messageId"] = json!(id);
        }
        json!({ "update": update })
    };

    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call-keep",
                "title": "Run check",
                "kind": "execute",
                "status": "in_progress",
                "rawInput": { "command": "cargo check" }
            }
        }),
    );
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_thought_chunk", Some("th-same"), "pre-steer thought"),
    );
    let pre_msg = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_message_chunk", Some("msg-same"), "pre-steer reply"),
    );
    assert!(matches!(
        pre_msg.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }, ..
        }] if text == "pre-steer reply" && id == "msg-same"
    ));

    let gen2 = mapper.begin_steer();
    assert!(gen2 > gen1 && mapper.is_turn_active());
    assert_eq!(mapper.current_turn_id().as_deref(), Some("turn-s"));

    // 插入后复用同一 messageId 或无 messageId，均使用 -s1 分段并清空前段缓冲。
    let post_thought = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_thought_chunk", Some("th-same"), "post-steer thought"),
    );
    assert!(matches!(
        post_thought.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, .. }, ..
        }] if text == "post-steer thought"
    ));
    assert!(mapper.thoughts.contains_key("th-same-s1"));
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_thought_chunk", None, "fallback thought"),
    );
    assert!(mapper
        .thoughts
        .contains_key("antigravity-thought-turn-s-s1"));

    let post_msg = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_message_chunk", Some("msg-same"), "post-steer reply"),
    );
    assert!(matches!(
        post_msg.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }, ..
        }] if text == "post-steer reply" && id == "msg-same-s1"
    ));
    let post_fallback = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &chunk("agent_message_chunk", None, "fallback chunk"),
    );
    assert!(matches!(
        post_fallback.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }, ..
        }] if text == "fallback chunk" && id == "antigravity-msg-turn-s-s1"
    ));

    // 原工具调用状态仍在，更新能命中已有工具。
    let tool_done = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "tool_call_update", "toolCallId": "call-keep", "status": "completed", "rawOutput": "ok" } }),
    );
    assert!(matches!(
        tool_done.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { call_id, status: ToolCallStatus::Completed, detail: ToolCallDetail::Shell { command, .. }, .. }, ..
        }] if call_id == "call-keep" && command == "cargo check"
    ));

    // 被交接旧代际返回结果和错误均不关闭 Turn，只记录旧步级 usage。
    let u = |i: u64, o: u64, c: u64| json!({ "stopReason": "end_turn", "usage": { "inputTokens": i, "outputTokens": o, "cachedReadTokens": c } });
    assert!(mapper
        .on_prompt_result_for_gen("turn-s", gen1, &u(500, 20, 100))
        .is_empty());
    assert!(mapper
        .on_prompt_error_for_gen("turn-s", gen1, "stale err".into())
        .is_empty());
    assert!(mapper.is_turn_active());

    let settled = mapper.on_prompt_result_for_gen("turn-s", gen2, &u(300, 10, 50));
    match settled.as_slice() {
        [AgentStreamEvent::TurnCompleted {
            usage: Some(usage), ..
        }] => {
            assert_eq!(usage.session_token_input, Some(650));
            assert_eq!(usage.session_token_output, Some(30));
            assert_eq!(usage.session_token_cache, Some(150));
        }
        other => panic!("expected TurnCompleted with accumulated usage, got {other:?}"),
    }
    assert!(!mapper.is_turn_active());

    // 错误与取消收口后（含未重开 begin_turn 前）均不得残留 carried usage。
    let no_u = json!({ "stopReason": "end_turn" });
    let seed = |m: &mut AntigravityStreamMapper, id: &str| {
        let _ = m.begin_turn(id.into());
        let (g1, g2) = (m.active_prompt_gen(), m.begin_steer());
        assert!(m.on_prompt_result_for_gen(id, g1, &u(777, 7, 0)).is_empty());
        g2
    };
    let ge2 = seed(&mut mapper, "turn-err");
    assert!(matches!(
        mapper.on_prompt_error_for_gen("turn-err", ge2, "boom".into()).as_slice(),
        [AgentStreamEvent::TurnFailed { error, .. }] if error == "boom"
    ));
    assert!(mapper.usage.on_prompt_result(&no_u).is_none());

    let _ = seed(&mut mapper, "turn-cancel");
    assert!(mapper.on_cancel().is_some());
    assert!(mapper.usage.on_prompt_result(&no_u).is_none());

    let ga2 = seed(&mut mapper, "turn-cancel-acp");
    let cancel_res = json!({ "stopReason": "cancelled" });
    let c = mapper.on_prompt_result_for_gen("turn-cancel-acp", ga2, &cancel_res);
    assert!(matches!(
        c.as_slice(),
        [AgentStreamEvent::TurnCanceled { .. }]
    ));
    assert!(mapper.usage.on_prompt_result(&no_u).is_none());
    let _ = mapper.begin_turn("turn-after-cancel".into());
    let d = mapper.on_prompt_result("turn-after-cancel", &no_u);
    assert!(matches!(
        d.as_slice(),
        [AgentStreamEvent::TurnCompleted { usage: None, .. }]
    ));
}
