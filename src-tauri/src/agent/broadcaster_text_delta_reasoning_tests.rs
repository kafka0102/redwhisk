use super::{BroadcasterTextDelta, SplitStreamEvent};
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn reasoning_timeline(text: &str, duration_ms: Option<u64>, seq: u64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq,
        timestamp: 1_000 + seq as i64,
    }
}

fn assistant_timeline(text: &str, message_id: &str, seq: u64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: Some(message_id.to_string()),
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq,
        timestamp: 1_000 + seq as i64,
    }
}

#[test]
fn reasoning_settlement_gate_isolates_all_four_quadrants() {
    // 1) Reasoning + same text + duration_ms: Some(1500) -> Split empty delta + full log event.
    let mut tracker = BroadcasterTextDelta::default();
    let _ = tracker.process_event(1, reasoning_timeline("思考😀", None, 1));
    let settled = reasoning_timeline("思考😀", Some(1_500), 2);
    match tracker.process_event(1, settled.clone()) {
        SplitStreamEvent::Split {
            wire_event,
            log_event,
        } => {
            assert_eq!(
                wire_event,
                AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind: AgentTimelineDeltaKind::Reasoning,
                    message_id: None,
                    subagent_id: None,
                    delta: String::new(),
                    base_utf16_len: 4,
                    duration_ms: Some(1_500),
                })
            );
            assert_eq!(log_event, Some(settled));
        }
        other => panic!("expected split reasoning settlement, got {other:?}"),
    }

    // 2) Reasoning + same text + duration_ms: None -> Passthrough(Timeline).
    let mut tracker = BroadcasterTextDelta::default();
    let _ = tracker.process_event(1, reasoning_timeline("思考😀", None, 1));
    let duplicate = reasoning_timeline("思考😀", None, 2);
    assert_eq!(
        tracker.process_event(1, duplicate.clone()),
        SplitStreamEvent::Passthrough(duplicate)
    );

    // 3) AssistantMessage + same text -> Passthrough(Timeline).
    let mut tracker = BroadcasterTextDelta::default();
    let _ = tracker.process_event(1, assistant_timeline("思考😀", "m1", 1));
    let same_assistant = assistant_timeline("思考😀", "m1", 2);
    assert_eq!(
        tracker.process_event(1, same_assistant.clone()),
        SplitStreamEvent::Passthrough(same_assistant)
    );

    // 4) Reasoning + different text (same byte length, non-prefix rewrite) + duration_ms: Some(1500)
    //    -> Passthrough(Timeline).
    let mut tracker = BroadcasterTextDelta::default();
    let _ = tracker.process_event(1, reasoning_timeline("思考😀", None, 1));
    let rewritten = reasoning_timeline("思考🚀", Some(1_500), 2);
    assert_eq!(
        tracker.process_event(1, rewritten.clone()),
        SplitStreamEvent::Passthrough(rewritten)
    );
}
