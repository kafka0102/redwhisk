use std::time::{Duration, Instant};

use super::{StreamDeltaThrottler, DEFAULT_STREAM_DELTA_THROTTLE_INTERVAL};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

fn assistant_event(
    text: &str,
    message_id: Option<&str>,
    subagent_id: Option<&str>,
) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: message_id.map(str::to_string),
            subagent_id: subagent_id.map(str::to_string),
        },
        turn_id: Some("turn-1".into()),
        seq: 0,
        timestamp: 1_000,
    }
}

fn reasoning_event(
    text: &str,
    duration_ms: Option<u64>,
    subagent_id: Option<&str>,
) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms,
            subagent_id: subagent_id.map(str::to_string),
        },
        turn_id: Some("turn-1".into()),
        seq: 0,
        timestamp: 1_000,
    }
}

fn tool_call_event(call_id: &str) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: call_id.into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "echo ok".into(),
                output: None,
                exit_code: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 0,
        timestamp: 1_000,
    }
}

fn turn_completed_event() -> AgentStreamEvent {
    AgentStreamEvent::TurnCompleted {
        turn_id: Some("turn-1".into()),
        usage: None,
        stop_reason: Some("end_turn".into()),
        subtype: Some("success".into()),
    }
}

fn assistant_texts(events: &[AgentStreamEvent]) -> Vec<(&str, Option<&str>, Option<&str>)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        text,
                        message_id,
                        subagent_id,
                    },
                ..
            } => Some((text.as_str(), message_id.as_deref(), subagent_id.as_deref())),
            _ => None,
        })
        .collect()
}

#[test]
fn default_interval_is_80ms() {
    assert_eq!(
        DEFAULT_STREAM_DELTA_THROTTLE_INTERVAL,
        Duration::from_millis(80)
    );
}

#[test]
fn assistant_delta_throttles_within_window_and_emits_latest_after_interval() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(
        assistant_texts(&throttler.process_event(1, assistant_event("A", Some("m1"), None), t0)),
        vec![("A", Some("m1"), None)]
    );
    assert!(throttler
        .process_event(1, assistant_event("AB", Some("m1"), None), t0 + ms(20))
        .is_empty());
    assert!(throttler
        .process_event(1, assistant_event("ABC", Some("m1"), None), t0 + ms(60))
        .is_empty());
    assert_eq!(
        assistant_texts(&throttler.process_event(
            1,
            assistant_event("ABCD", Some("m1"), None),
            t0 + ms(80)
        )),
        vec![("ABCD", Some("m1"), None)]
    );
}

#[test]
fn reasoning_delta_without_duration_throttles_within_window_and_emits_after_interval() {
    let mut throttler = StreamDeltaThrottler::with_interval(Duration::from_millis(80));
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(
        throttler.process_event(1, reasoning_event("R1", None, None), t0),
        vec![reasoning_event("R1", None, None)]
    );
    assert!(throttler
        .process_event(1, reasoning_event("R1 R2", None, None), t0 + ms(30))
        .is_empty());
    assert_eq!(
        throttler.process_event(1, reasoning_event("R1 R2 R3", None, None), t0 + ms(80)),
        vec![reasoning_event("R1 R2 R3", None, None)]
    );
}

#[test]
fn tool_call_turn_completed_and_settled_reasoning_flush_pending_before_passthrough() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    // 1) ToolCall 到达前先 flush 挂起的 AssistantMessage
    assert_eq!(
        throttler
            .process_event(1, assistant_event("A", Some("m1"), None), t0)
            .len(),
        1
    );
    assert!(throttler
        .process_event(1, assistant_event("AB", Some("m1"), None), t0 + ms(20))
        .is_empty());
    let tool = tool_call_event("c1");
    assert_eq!(
        throttler.process_event(1, tool.clone(), t0 + ms(30)),
        vec![assistant_event("AB", Some("m1"), None), tool]
    );

    // 2) TurnCompleted 到达前先 flush 挂起的 AssistantMessage
    let t1 = t0 + ms(200);
    assert_eq!(
        throttler
            .process_event(1, assistant_event("X", Some("m2"), None), t1)
            .len(),
        1
    );
    assert!(throttler
        .process_event(1, assistant_event("XY", Some("m2"), None), t1 + ms(10))
        .is_empty());
    let done = turn_completed_event();
    assert_eq!(
        throttler.process_event(1, done.clone(), t1 + ms(20)),
        vec![assistant_event("XY", Some("m2"), None), done]
    );

    // 3) Reasoning { duration_ms: Some(_) } 到达前先 flush 挂起的 Reasoning
    let t2 = t0 + ms(400);
    assert_eq!(
        throttler
            .process_event(1, reasoning_event("T1", None, None), t2)
            .len(),
        1
    );
    assert!(throttler
        .process_event(1, reasoning_event("T1 T2", None, None), t2 + ms(15))
        .is_empty());
    let settled = reasoning_event("T1 T2", Some(500), None);
    assert_eq!(
        throttler.process_event(1, settled.clone(), t2 + ms(25)),
        vec![reasoning_event("T1 T2", None, None), settled]
    );
}

#[test]
fn assistant_message_without_message_id_flushes_pending_and_passes_through() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(
        throttler
            .process_event(1, assistant_event("A", Some("m1"), None), t0)
            .len(),
        1
    );
    assert!(throttler
        .process_event(1, assistant_event("AB", Some("m1"), None), t0 + ms(20))
        .is_empty());

    let unkeyed1 = assistant_event("plain-1", None, None);
    assert_eq!(
        throttler.process_event(1, unkeyed1.clone(), t0 + ms(30)),
        vec![assistant_event("AB", Some("m1"), None), unkeyed1]
    );
    let unkeyed2 = assistant_event("plain-2", None, None);
    assert_eq!(
        throttler.process_event(1, unkeyed2.clone(), t0 + ms(40)),
        vec![unkeyed2]
    );
}

#[test]
fn switching_message_id_or_subagent_id_throttles_independently_and_flushes_in_order() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    // 主消息 m1 首帧发射、第二帧挂起
    assert_eq!(
        assistant_texts(&throttler.process_event(1, assistant_event("M1-1", Some("m1"), None), t0)),
        vec![("M1-1", Some("m1"), None)]
    );
    assert!(throttler
        .process_event(1, assistant_event("M1-2", Some("m1"), None), t0 + ms(20))
        .is_empty());

    // 切换到 m2：先 flush m1 挂起帧，再立即放行 m2 首帧（独立节流计时）
    let on_m2 = throttler.process_event(1, assistant_event("M2-1", Some("m2"), None), t0 + ms(30));
    assert_eq!(
        assistant_texts(&on_m2),
        vec![("M1-2", Some("m1"), None), ("M2-1", Some("m2"), None)]
    );

    // 切换到 subagent sub-1：m2 无挂起，sub-1 首帧立即放行；第二帧在 80ms 内挂起
    let on_sub = throttler.process_event(
        1,
        assistant_event("S1-1", Some("s1"), Some("sub-1")),
        t0 + ms(40),
    );
    assert_eq!(
        assistant_texts(&on_sub),
        vec![("S1-1", Some("s1"), Some("sub-1"))]
    );
    assert!(throttler
        .process_event(
            1,
            assistant_event("S1-2", Some("s1"), Some("sub-1")),
            t0 + ms(50)
        )
        .is_empty());

    // 切换到同 subagent 的 Reasoning：先 flush sub-1 挂起的 AssistantMessage，再放行 Reasoning 首帧
    let on_sub_reason =
        throttler.process_event(1, reasoning_event("SR-1", None, Some("sub-1")), t0 + ms(60));
    assert_eq!(
        on_sub_reason,
        vec![
            assistant_event("S1-2", Some("s1"), Some("sub-1")),
            reasoning_event("SR-1", None, Some("sub-1")),
        ]
    );
}

#[test]
fn flush_clear_and_cross_session_isolation_do_not_interfere() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(
        throttler
            .process_event(10, assistant_event("S10-1", Some("m"), None), t0)
            .len(),
        1
    );
    assert!(throttler
        .process_event(10, assistant_event("S10-2", Some("m"), None), t0 + ms(20))
        .is_empty());

    // session 20 不受 session 10 影响，首帧立即放行，第二帧独立挂起
    assert_eq!(
        assistant_texts(&throttler.process_event(
            20,
            assistant_event("S20-1", Some("m"), None),
            t0 + ms(25)
        )),
        vec![("S20-1", Some("m"), None)]
    );
    assert!(throttler
        .process_event(20, assistant_event("S20-2", Some("m"), None), t0 + ms(35))
        .is_empty());

    // flush_session(10) 只释放 session 10，不影响 session 20
    assert_eq!(
        assistant_texts(&throttler.flush_session(10)),
        vec![("S10-2", Some("m"), None)]
    );
    assert!(throttler.flush_session(10).is_empty());

    // clear_session(20) 丢弃挂起与窗口状态，重新到达同 key 首帧立即放行
    throttler.clear_session(20);
    assert!(throttler.flush_session(20).is_empty());
    assert_eq!(
        assistant_texts(&throttler.process_event(
            20,
            assistant_event("S20-new", Some("m"), None),
            t0 + ms(45)
        )),
        vec![("S20-new", Some("m"), None)]
    );
}

#[test]
fn next_due_deadline_and_flush_due_only_emit_expired_sessions() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(throttler.next_due_deadline(), None);
    assert_eq!(
        throttler
            .process_event(1, assistant_event("A1", Some("m1"), None), t0)
            .len(),
        1
    );
    assert_eq!(
        throttler
            .process_event(2, assistant_event("B1", Some("m1"), None), t0 + ms(20))
            .len(),
        1
    );

    assert!(throttler
        .process_event(1, assistant_event("A2", Some("m1"), None), t0 + ms(10))
        .is_empty());
    assert!(throttler
        .process_event(2, assistant_event("B2", Some("m1"), None), t0 + ms(30))
        .is_empty());

    assert_eq!(throttler.next_due_deadline(), Some(t0 + ms(80)));
    assert!(throttler.due_sessions(t0 + ms(79)).is_empty());
    assert!(throttler.flush_due(t0 + ms(79)).is_empty());
    assert_eq!(throttler.next_due_deadline(), Some(t0 + ms(80)));

    assert_eq!(throttler.due_sessions(t0 + ms(80)), vec![1]);
    let flushed_at_80 = throttler.flush_due(t0 + ms(80));
    assert_eq!(flushed_at_80.len(), 1);
    assert_eq!(flushed_at_80[0].0, 1);
    assert_eq!(
        assistant_texts(&flushed_at_80[0].1),
        vec![("A2", Some("m1"), None)]
    );

    // session 2 仍未到期，next_due_deadline 指向 t0 + 100ms
    assert_eq!(throttler.next_due_deadline(), Some(t0 + ms(100)));
    let flushed_at_100 = throttler.flush_due(t0 + ms(100));
    assert_eq!(flushed_at_100.len(), 1);
    assert_eq!(flushed_at_100[0].0, 2);
    assert_eq!(
        assistant_texts(&flushed_at_100[0].1),
        vec![("B2", Some("m1"), None)]
    );
    assert_eq!(throttler.next_due_deadline(), None);
}

#[test]
fn updating_pending_keeps_original_due_at_and_flush_due_advances_last_emit() {
    let mut throttler = StreamDeltaThrottler::default();
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    assert_eq!(
        throttler
            .process_event(1, assistant_event("A1", Some("m1"), None), t0)
            .len(),
        1
    );
    assert!(throttler
        .process_event(1, assistant_event("A2", Some("m1"), None), t0 + ms(10))
        .is_empty());
    // 窗口内再次覆盖 pending，不得推迟原始到期时间 t0 + 80ms
    assert!(throttler
        .process_event(1, assistant_event("A3", Some("m1"), None), t0 + ms(50))
        .is_empty());
    assert_eq!(throttler.next_due_deadline(), Some(t0 + ms(80)));

    // 未到期与未知 session 调用 flush_due_for_session 均返回空且不丢 pending
    assert!(throttler.flush_due_for_session(999, t0 + ms(80)).is_empty());
    assert!(throttler.flush_due_for_session(1, t0 + ms(79)).is_empty());

    let flushed = throttler.flush_due_for_session(1, t0 + ms(80));
    assert_eq!(assistant_texts(&flushed), vec![("A3", Some("m1"), None)]);
    assert_eq!(throttler.next_due_deadline(), None);

    // 刷出后 last_emit_at 推进至 t0 + 80ms，因此在 t0 + 100ms 再推仍被节流
    assert!(throttler
        .process_event(1, assistant_event("A4", Some("m1"), None), t0 + ms(100))
        .is_empty());
    assert_eq!(throttler.next_due_deadline(), Some(t0 + ms(160)));
}
