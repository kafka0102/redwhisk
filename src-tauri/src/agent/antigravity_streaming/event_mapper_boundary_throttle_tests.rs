//! `AntigravityStreamMapper` 终态与异常边界尾帧刷出单测。

use std::time::{Duration, Instant};

use serde_json::json;

use super::super::detached_continuation::complete_detached_mapper_turn_at;
use super::*;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn main_msg(id: Option<&str>, text: &str) -> Value {
    json!({
        "sessionId": "parent-1",
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "messageId": id,
            "content": { "type": "text", "text": text }
        }
    })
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

#[test]
fn flushes_tail_before_cancel_prompt_result_error_exit_and_detached_complete() {
    let t0 = Instant::now();
    let ms = |n: u64| t0 + Duration::from_millis(n);

    let mut m_cancel = AntigravityStreamMapper::new();
    let _ = m_cancel.begin_turn("t-c".into());
    let _ = m_cancel.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "c1"), t0);
    assert!(m_cancel
        .on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+c2"), ms(2))
        .is_empty());
    let cancel_ev = m_cancel.on_cancel_at(ms(5));
    assert_eq!(cancel_ev.len(), 2);
    assert_eq!(
        assistant_items(&cancel_ev[..1]),
        vec![(None, Some("m1".into()), "+c2".into())]
    );
    assert!(matches!(
        &cancel_ev[1],
        AgentStreamEvent::TurnCanceled { .. }
    ));
    assert!(m_cancel.flush_due_at(ms(200)).0.is_empty());

    let mut m_done = AntigravityStreamMapper::new();
    let _ = m_done.begin_turn("t-d".into());
    let g = m_done.active_prompt_gen();
    let _ = m_done.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "d1"), t0);
    assert!(m_done
        .on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+d2"), ms(2))
        .is_empty());
    let done_ev = m_done.on_prompt_result_for_gen_with_tree_usage_at(
        "t-d",
        g,
        &json!({ "stopReason": "end_turn" }),
        None,
        ms(5),
    );
    assert_eq!(done_ev.len(), 2);
    assert_eq!(
        assistant_items(&done_ev[..1]),
        vec![(None, Some("m1".into()), "+d2".into())]
    );
    assert!(matches!(
        &done_ev[1],
        AgentStreamEvent::TurnCompleted { .. }
    ));

    let _ = m_done.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+det"), ms(8));
    let det_ev = complete_detached_mapper_turn_at(&mut m_done, None, ms(12));
    assert_eq!(det_ev.len(), 2);
    assert_eq!(
        assistant_items(&det_ev[..1]),
        vec![(None, Some("m1".into()), "+det".into())]
    );
    assert!(matches!(&det_ev[1], AgentStreamEvent::TurnCompleted { .. }));

    let mut m_err = AntigravityStreamMapper::new();
    let _ = m_err.begin_turn("t-e".into());
    let ge = m_err.active_prompt_gen();
    let _ = m_err.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "e1"), t0);
    let _ = m_err.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+e2"), ms(2));
    let err_ev = m_err.on_prompt_error_for_gen_at("t-e", ge, "err".into(), ms(4));
    assert_eq!(err_ev.len(), 2);
    assert_eq!(
        assistant_items(&err_ev[..1]),
        vec![(None, Some("m1".into()), "+e2".into())]
    );
    assert!(matches!(&err_ev[1], AgentStreamEvent::TurnFailed { .. }));

    let mut m_exit = AntigravityStreamMapper::new();
    let _ = m_exit.begin_turn("t-x".into());
    let _ = m_exit.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "x1"), t0);
    let _ = m_exit.on_notification_at(METHOD_SESSION_UPDATE, &main_msg(Some("m1"), "+x2"), ms(2));
    let exit_ev = m_exit.on_process_exit_at("died".into(), ms(4));
    assert_eq!(exit_ev.len(), 2);
    assert_eq!(
        assistant_items(&exit_ev[..1]),
        vec![(None, Some("m1".into()), "+x2".into())]
    );
    assert!(matches!(&exit_ev[1], AgentStreamEvent::TurnFailed { .. }));
}
