//! `AntigravityStreamMapper` 子会话流隔离、多步骤分段与 `CollabAgent` 绑定单测。

use super::*;
use crate::types::agent_session_stream::{SubagentRosterStatus, ToolCallDetail, ToolCallStatus};
use serde_json::json;

fn subagent_id_of(event: &AgentStreamEvent) -> Option<&str> {
    match event {
        AgentStreamEvent::Timeline { item, .. } => match item {
            AgentTimelineItem::AssistantMessage { subagent_id, .. }
            | AgentTimelineItem::Reasoning { subagent_id, .. }
            | AgentTimelineItem::ToolCall { subagent_id, .. }
            | AgentTimelineItem::Compaction { subagent_id, .. } => subagent_id.as_deref(),
            _ => None,
        },
        _ => None,
    }
}

#[test]
fn routes_child_session_by_registered_or_non_parent_session_id_without_polluting_parent() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());
    mapper.register_child_session("child-1");
    assert!(mapper.is_child_session("child-1"));
    assert!(mapper.is_child_session("unregistered-child"));
    assert!(!mapper.is_child_session("parent-1"));
    assert!(!mapper.is_child_session("   "));

    let _ = mapper.begin_turn("turn-1".into());
    let t0 = std::time::Instant::now();
    let parent_msg = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-1",
            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Parent start. " } }
        }),
        t0,
    );
    assert!(matches!(
        parent_msg.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, subagent_id: None, .. }, ..
        }] if text == "Parent start. "
    ));

    let child_msg = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-1",
            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Child reply" } }
        }),
    );
    assert!(matches!(
        child_msg.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, subagent_id: Some(sid), .. }, ..
        }] if text == "Child reply" && sid == "child-1"
    ));

    let child_thought = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "unregistered-child",
            "update": { "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "Child thinking" } }
        }),
    );
    assert_eq!(
        child_thought.first().and_then(subagent_id_of),
        Some("unregistered-child")
    );

    let child_tool_open = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-1",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "c-tool-1",
                "name": "read_file",
                "title": "File a.rs",
                "args": { "path": "src/a.rs" }
            }
        }),
    );
    assert!(matches!(
        child_tool_open.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail: ToolCallDetail::Read { path, content: None },
                status: ToolCallStatus::Running,
                subagent_id: Some(sid),
                ..
            }, ..
        }] if call_id == "c-tool-1" && name == "read" && path == "src/a.rs" && sid == "child-1"
    ));

    let child_tool_done = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-1",
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "c-tool-1",
                "status": "completed",
                "rawOutput": "fn a() {}"
            }
        }),
    );
    assert!(matches!(
        child_tool_done.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                status: ToolCallStatus::Completed,
                detail: ToolCallDetail::Read { path, content: Some(body) },
                subagent_id: Some(sid),
                ..
            }, ..
        }] if path == "src/a.rs" && body == "fn a() {}" && sid == "child-1"
    ));

    let parent_next = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-1",
            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Parent end." } }
        }),
        t0 + std::time::Duration::from_millis(80),
    );
    assert!(
        matches!(parent_next.as_slice(), [AgentStreamEvent::TimelineDelta(d)] if d.kind == crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage && d.subagent_id.is_none() && d.base_utf16_len == "Parent start. ".encode_utf16().count() && d.delta == "Parent end.")
    );
}

#[test]
fn preserves_parent_behavior_when_parent_session_id_is_unset_and_child_unregistered() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.begin_turn("turn-compat".into());
    assert!(!mapper.is_child_session("any-session"));

    let events = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "any-session",
            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Compat text" } }
        }),
    );
    assert!(matches!(
        events.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, subagent_id: None, .. }, ..
        }] if text == "Compat text"
    ));

    mapper.register_child_session("explicit-child");
    assert!(mapper.is_child_session("explicit-child"));
    assert!(!mapper.is_child_session("any-session"));
}

#[test]
fn segments_child_messages_and_thoughts_across_tools_and_respects_explicit_message_id() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-seg".into());
    let _ = mapper.begin_turn("turn-seg".into());

    let msg_chunk = |text: &str| {
        json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } }
        })
    };
    let thought_chunk = |text: &str| {
        json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": text } }
        })
    };

    let t0 = std::time::Instant::now();
    let m1 = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("Step1"), t0);
    let m2 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("!"),
        t0 + std::time::Duration::from_millis(80),
    );
    assert!(matches!(
        m1.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), subagent_id: Some(sid) }, ..
        }] if text == "Step1" && id == "antigravity-msg-child-a-0" && sid == "child-a"
    ));
    assert!(
        matches!(m2.as_slice(), [AgentStreamEvent::TimelineDelta(d)] if d.kind == crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage && d.delta == "!" && d.base_utf16_len == 5 && d.message_id.as_deref() == Some("antigravity-msg-child-a-0"))
    );

    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "Read file", "kind": "read", "rawInput": { "path": "a.rs" } }
        }),
    );
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed" }
        }),
    );

    let m3 = mapper.on_notification(METHOD_SESSION_UPDATE, &msg_chunk("Step2"));
    assert!(matches!(
        m3.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }, ..
        }] if text == "Step2" && id == "antigravity-msg-child-a-1"
    ));

    let th1 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &thought_chunk("Think 1 "),
        t0 + std::time::Duration::from_millis(80),
    );
    let th2 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &thought_chunk("done"),
        t0 + std::time::Duration::from_millis(160),
    );
    assert!(matches!(
        th1.as_slice(),
        [AgentStreamEvent::Timeline { item: AgentTimelineItem::Reasoning { text, subagent_id: Some(sid), .. }, .. }]
            if text == "Think 1 " && sid == "child-a"
    ));
    assert!(
        matches!(th2.as_slice(), [AgentStreamEvent::TimelineDelta(d)] if d.kind == crate::types::agent_session_delta::AgentTimelineDeltaKind::Reasoning && d.base_utf16_len == 8 && d.delta == "done")
    );

    let m4 = mapper.on_notification(METHOD_SESSION_UPDATE, &msg_chunk("Step3"));
    assert!(matches!(
        m4.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }, ..
        }] if text == "Step3" && id == "antigravity-msg-child-a-2"
    ));

    let th3 = mapper.on_notification(METHOD_SESSION_UPDATE, &thought_chunk("Fresh thought"));
    assert!(matches!(
        th3.as_slice(),
        [AgentStreamEvent::Timeline { item: AgentTimelineItem::Reasoning { text, .. }, .. }]
            if text == "Fresh thought"
    ));

    // 遇到工具调用也会清空当前推理段缓冲，下一段推理不会拼到旧推理之后。
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "tool_call", "toolCallId": "tc-2", "title": "Read b.rs", "kind": "read", "rawInput": { "path": "b.rs" } }
        }),
    );
    let th4 = mapper.on_notification(METHOD_SESSION_UPDATE, &thought_chunk("After tool"));
    assert!(matches!(
        th4.as_slice(),
        [AgentStreamEvent::Timeline { item: AgentTimelineItem::Reasoning { text, .. }, .. }]
            if text == "After tool"
    ));

    let exp1 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "agent_message_chunk", "messageId": "explicit-42", "content": { "type": "text", "text": "Part A " } }
        }),
        t0 + std::time::Duration::from_millis(160),
    );
    let exp2 = mapper.on_notification_at(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-a",
            "update": { "sessionUpdate": "agent_message_chunk", "message_id": "explicit-42", "content": { "type": "text", "text": "Part B" } }
        }),
        t0 + std::time::Duration::from_millis(240),
    );
    assert!(matches!(
        exp1.as_slice(),
        [AgentStreamEvent::Timeline { item: AgentTimelineItem::AssistantMessage { message_id: Some(id), .. }, .. }]
            if id == "explicit-42"
    ));
    assert!(matches!(
        exp2.as_slice(),
        [AgentStreamEvent::TimelineDelta(d)]
            if d.kind == crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage
            && d.base_utf16_len == 7
            && d.delta == "Part B"
            && d.message_id.as_deref() == Some("explicit-42")
    ));
}

#[test]
fn ignores_child_non_timeline_notifications_without_mutating_parent_usage_or_title() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-iso".into());
    let _ = mapper.begin_turn("turn-iso".into());

    let parent_usage = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-iso",
            "update": { "sessionUpdate": "usage_update", "used": 1000, "size": 10000 }
        }),
    );
    assert_eq!(parent_usage.len(), 1);

    for update in [
        json!({ "sessionUpdate": "usage_update", "used": 99999, "size": 200000 }),
        json!({ "sessionUpdate": "session_info_update", "title": "Child Title" }),
        json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": "hi" } }),
        json!({ "sessionUpdate": "available_commands_update", "commands": [] }),
    ] {
        let out = mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({ "sessionId": "child-iso", "update": update }),
        );
        assert!(out.is_empty(), "child non-timeline update must be ignored");
    }

    let done = mapper.on_prompt_result(
        "turn-iso",
        &json!({
            "stopReason": "end_turn",
            "usage": { "inputTokens": 100, "outputTokens": 20 }
        }),
    );
    match done.as_slice() {
        [AgentStreamEvent::TurnCompleted {
            usage: Some(usage), ..
        }] => {
            assert_eq!(usage.context_window_used_tokens, Some(1000));
            assert_eq!(usage.context_window_max_tokens, Some(10000));
        }
        other => panic!("expected parent usage preserved, got {other:?}"),
    }
}

#[test]
fn binds_collab_agent_launch_and_preserves_binding_across_tool_call_updates() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-collab".into());
    let _ = mapper.begin_turn("turn-collab".into());

    let invoke = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-collab",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call-sub-1",
                "name": "invoke_subagent",
                "title": "Run invoke_subagent",
                "status": "pending",
                "args": { "Role": "Initial Role", "TypeName": "explorer" },
                "rawInput": { "Role": "Raw Role" }
            }
        }),
    );
    assert!(matches!(
        invoke.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail: ToolCallDetail::CollabAgent { prompt: Some(p), receiver_thread_ids, sender_thread_id: None },
                status: ToolCallStatus::Running,
                subagent_id: None,
                ..
            }, ..
        }] if call_id == "call-sub-1" && name == "invoke_subagent" && p == "Raw Role" && receiver_thread_ids.is_empty()
    ));

    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-collab",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call-sub-2",
                "title": "Run invoke_subagent",
                "args": { "TypeName": "research" }
            }
        }),
    );
    assert_eq!(
        mapper.take_pending_invoke_call_ids(),
        vec![
            ("call-sub-1".to_string(), Some("Raw Role".to_string())),
            ("call-sub-2".to_string(), Some("research".to_string())),
        ]
    );

    let bound = mapper.bind_subagent_launch(
        "child-thread-1",
        Some("call-sub-1"),
        Some("Transcript Role".to_string()),
    );
    assert!(matches!(
        bound.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail: ToolCallDetail::CollabAgent { prompt: Some(p), receiver_thread_ids, sender_thread_id: None },
                status: ToolCallStatus::Running,
                subagent_id: None,
                ..
            }, ..
        }] if call_id == "call-sub-1"
            && name == "invoke_subagent"
            && p == "Transcript Role"
            && receiver_thread_ids.as_slice() == ["child-thread-1"]
    ));

    let bound_keep_existing =
        mapper.bind_subagent_launch("child-thread-2", Some("call-sub-2"), None);
    assert!(matches!(
        bound_keep_existing.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                detail: ToolCallDetail::CollabAgent { prompt: Some(p), receiver_thread_ids, .. },
                ..
            }, ..
        }] if call_id == "call-sub-2" && p == "research" && receiver_thread_ids.as_slice() == ["child-thread-2"]
    ));
    assert!(mapper.take_pending_invoke_call_ids().is_empty());

    let completed = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-collab",
            "update": { "sessionUpdate": "tool_call_update", "toolCallId": "call-sub-1", "status": "completed", "rawOutput": "finished" }
        }),
    );
    assert!(matches!(
        completed.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail: ToolCallDetail::CollabAgent { prompt: Some(p), receiver_thread_ids, sender_thread_id: None },
                status: ToolCallStatus::Completed,
                subagent_id: None,
                ..
            }, ..
        }] if call_id == "call-sub-1"
            && name == "invoke_subagent"
            && p == "Transcript Role"
            && receiver_thread_ids.as_slice() == ["child-thread-1"]
    ));

    let synthetic = mapper.bind_subagent_launch("swarm-1", None, Some("Worker".to_string()));
    assert!(matches!(
        synthetic.as_slice(),
        [AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                name,
                detail: ToolCallDetail::CollabAgent { prompt: Some(p), receiver_thread_ids, sender_thread_id: None },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            }, ..
        }] if call_id == "antigravity-subagent-swarm-1"
            && name == "invoke_subagent"
            && p == "Worker"
            && receiver_thread_ids.as_slice() == ["swarm-1"]
    ));

    let roster =
        mapper.subagent_roster_event("child-thread-1".into(), SubagentRosterStatus::Running);
    assert!(matches!(
        roster,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster { subagent_id, status: SubagentRosterStatus::Running },
            turn_id: Some(t),
            ..
        } if subagent_id == "child-thread-1" && t == "turn-collab"
    ));
}
