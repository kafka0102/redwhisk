//! `GrokStreamMapper` 终态/插入/取消/退出边界前尾帧刷出单测。

use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, ToolCallStatus};

fn msg_chunk(text: &str) -> Value {
    json!({
        "update": {
            "sessionUpdate": "agent_message_chunk",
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

#[test]
fn flushes_tail_before_steer_cancel_turn_completed_prompt_result_error_and_exit() {
    let t0 = Instant::now();

    let mut m_steer = GrokStreamMapper::new();
    m_steer.begin_turn("t-s".into());
    let _ = m_steer.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("s0"), t0);
    assert!(m_steer
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-s1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    let (tid, flushed_steer) = m_steer.on_steer_at(t0 + Duration::from_millis(5));
    assert_eq!(tid.as_deref(), Some("t-s"));
    assert_eq!(
        assistant_texts(&flushed_steer),
        vec![(None, "-s1".to_string())]
    );
    assert_eq!(m_steer.next_flush_deadline(), None);

    let mut m_cancel = GrokStreamMapper::new();
    m_cancel.begin_turn("t-c".into());
    let _ = m_cancel.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("c0"), t0);
    assert!(m_cancel
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-c1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    let canceled = m_cancel.on_cancel_at(t0 + Duration::from_millis(5));
    assert_eq!(canceled.len(), 2);
    assert_eq!(
        assistant_texts(&canceled[..1]),
        vec![(None, "-c1".to_string())]
    );
    assert!(matches!(
        &canceled[1],
        AgentStreamEvent::TurnCanceled { .. }
    ));
    assert_eq!(m_cancel.next_flush_deadline(), None);
    assert!(m_cancel
        .flush_due_at(t0 + Duration::from_millis(200))
        .0
        .is_empty());

    let mut m_done = GrokStreamMapper::new();
    m_done.begin_turn("t-d".into());
    let _ = m_done.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("p0"), t0);
    assert!(m_done
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-p1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    let done = m_done.on_prompt_result_at(
        &json!({ "stopReason": "end_turn" }),
        t0 + Duration::from_millis(5),
    );
    assert_eq!(done.len(), 2);
    assert_eq!(assistant_texts(&done[..1]), vec![(None, "-p1".to_string())]);
    assert!(matches!(&done[1], AgentStreamEvent::TurnCompleted { .. }));

    let _ = m_done.on_notification_at(
        METHOD_SESSION_UPDATE,
        &msg_chunk("-f0"),
        t0 + Duration::from_millis(10),
    );
    let follow_done = m_done.on_notification_at(
        METHOD_SESSION_NOTIFICATION,
        &json!({ "update": { "sessionUpdate": "turn_completed", "prompt_id": "follow-1", "usage": { "inputTokens": 10, "outputTokens": 2, "cachedReadTokens": 0 } } }),
        t0 + Duration::from_millis(12),
    );
    assert_eq!(follow_done.len(), 3);
    assert_eq!(
        assistant_texts(&follow_done[..1]),
        vec![(None, "-f0".to_string())]
    );
    assert!(matches!(
        &follow_done[1],
        AgentStreamEvent::UsageUpdated { .. }
    ));
    assert!(matches!(
        &follow_done[2],
        AgentStreamEvent::TurnCompleted { .. }
    ));

    let mut m_err = GrokStreamMapper::new();
    m_err.begin_turn("t-e".into());
    let _ = m_err.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("e0"), t0);
    assert!(m_err
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-e1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    let err_events = m_err.on_prompt_error_at("boom".into(), t0 + Duration::from_millis(5));
    assert_eq!(err_events.len(), 2);
    assert_eq!(
        assistant_texts(&err_events[..1]),
        vec![(None, "-e1".to_string())]
    );
    assert!(matches!(
        &err_events[1],
        AgentStreamEvent::TurnFailed { .. }
    ));

    let mut m_exit = GrokStreamMapper::new();
    m_exit.begin_turn("t-x".into());
    let _ = m_exit.on_notification_at(METHOD_SESSION_UPDATE, &msg_chunk("x0"), t0);
    assert!(m_exit
        .on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg_chunk("-x1"),
            t0 + Duration::from_millis(2)
        )
        .is_empty());
    let exit_events = m_exit.on_process_exit_at("crashed".into(), t0 + Duration::from_millis(5));
    assert_eq!(exit_events.len(), 2);
    assert_eq!(
        assistant_texts(&exit_events[..1]),
        vec![(None, "-x1".to_string())]
    );
    assert!(matches!(
        &exit_events[1],
        AgentStreamEvent::TurnFailed { .. }
    ));
}

#[test]
fn child_tool_call_after_prompt_result_or_cancel_bypasses_main_turn_guard() {
    let t0 = Instant::now();
    let spawn_child = |id: &str| {
        json!({
            "update": {
                "sessionUpdate": "subagent_spawned",
                "child_session_id": id
            }
        })
    };
    let child_tool = |child_id: &str, call_id: &str| {
        json!({
            "sessionId": child_id,
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": call_id,
                "title": "Read file",
                "kind": "read",
                "status": "in_progress"
            }
        })
    };

    let mut m_done = GrokStreamMapper::new();
    m_done.begin_turn("t-sub-done".into());
    let _ = m_done.on_notification_at("_x.ai/session/update", &spawn_child("child-1"), t0);
    let _ = m_done.on_prompt_result_at(
        &json!({ "stopReason": "end_turn" }),
        t0 + Duration::from_millis(5),
    );
    assert!(!m_done.is_turn_active());
    assert!(!m_done.is_user_canceled());

    let done_child_events = m_done.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_tool("child-1", "tc-child-1"),
        t0 + Duration::from_millis(10),
    );
    assert!(
        done_child_events.iter().any(|ev| matches!(
            ev,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall {
                    call_id,
                    status: ToolCallStatus::Running,
                    subagent_id: Some(sid),
                    ..
                },
                ..
            } if call_id == "tc-child-1" && sid == "child-1"
        )),
        "主 turn 完成后子会话 tool_call 仍应正常产出: {done_child_events:?}"
    );
    assert!(
        !m_done.is_turn_active(),
        "子会话 tool_call 不得误触发 note_output_while_closed 重开已关闭的主 turn"
    );

    let mut m_cancel = GrokStreamMapper::new();
    m_cancel.begin_turn("t-sub-cancel".into());
    let _ = m_cancel.on_notification_at("_x.ai/session/update", &spawn_child("child-2"), t0);
    let _ = m_cancel.on_cancel_at(t0 + Duration::from_millis(5));
    assert!(!m_cancel.is_turn_active());
    assert!(m_cancel.is_user_canceled());

    let cancel_child_events = m_cancel.on_notification_at(
        METHOD_SESSION_UPDATE,
        &child_tool("child-2", "tc-child-2"),
        t0 + Duration::from_millis(10),
    );
    assert!(
        cancel_child_events.iter().any(|ev| matches!(
            ev,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall {
                    call_id,
                    status: ToolCallStatus::Running,
                    subagent_id: Some(sid),
                    ..
                },
                ..
            } if call_id == "tc-child-2" && sid == "child-2"
        )),
        "主 turn 取消后子会话 tool_call 不得被主 turn 守卫误丢弃: {cancel_child_events:?}"
    );
    assert!(!m_cancel.is_turn_active());
}
