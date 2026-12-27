use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::on_timer_flush;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

fn assistant_event(text: &str, message_id: &str, seq: u64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: Some(message_id.into()),
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq,
        timestamp: seq as i64 * 1_000,
    }
}

fn pending_reasoning_event(text: &str, timestamp: i64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 1,
        timestamp,
    }
}

fn completed_tool_call_event(timestamp: i64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "call-1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "ls".into(),
                output: None,
                exit_code: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 2,
        timestamp,
    }
}

fn is_assistant_delta(
    event: &AgentStreamEvent,
    expected_base: usize,
    expected_delta: &str,
) -> bool {
    matches!(
        event,
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::AssistantMessage,
            base_utf16_len,
            delta,
            ..
        }) if *base_utf16_len == expected_base && delta == expected_delta
    )
}

fn is_settled_reasoning(event: &AgentStreamEvent, expected_base: usize, expected_ms: u64) -> bool {
    matches!(
        event,
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::Reasoning,
            delta,
            base_utf16_len,
            duration_ms: Some(ms),
            ..
        }) if delta.is_empty() && *base_utf16_len == expected_base && *ms == expected_ms
    )
}

fn is_tool_call(event: &AgentStreamEvent) -> bool {
    matches!(
        event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { .. },
            ..
        }
    )
}

fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while !cond() {
        if start.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    true
}

fn install_sink_and_log(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
    log_path: Option<String>,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_cb = Arc::clone(&emitted);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            emitted_cb.lock().unwrap().push(env);
        }));
    broadcaster.register_session(session_id);
    if let Some(path) = log_path {
        broadcaster
            .persistence
            .lock()
            .unwrap()
            .get_mut(&session_id)
            .unwrap()
            .log_path = Some(path);
    }
    emitted
}

#[test]
fn tail_assistant_delta_is_flushed_to_sink_and_log_after_throttle_window() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir.path().join("tail.jsonl").to_string_lossy().into_owned();
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    assert_eq!(scheduler.entry_count(), 1);

    let emitted = install_sink_and_log(&broadcaster, 101, Some(log_path.clone()));
    broadcaster.emit_stream_event(1, 101, assistant_event("first", "m1", 1));
    assert_eq!(emitted.lock().unwrap().len(), 1);
    assert_eq!(emitted.lock().unwrap()[0].seq, 1);

    std::thread::sleep(Duration::from_millis(10));
    let tail = format!("first-{}", "x".repeat(17 * 1024));
    broadcaster.emit_stream_event(1, 101, assistant_event(&tail, "m1", 2));
    assert_eq!(emitted.lock().unwrap().len(), 1);

    assert!(
        wait_until(Duration::from_millis(350), || {
            emitted.lock().unwrap().len() == 2
        }),
        "scheduler timer must flush tail delta after 80ms window"
    );

    let guard = emitted.lock().unwrap();
    assert_eq!(guard[1].seq, 2);
    assert!(guard[1].log_offset.is_some());
    assert!(is_assistant_delta(&guard[1].event, 5, &tail[5..]));
    assert!(std::fs::read_to_string(&log_path)
        .expect("read disk log")
        .contains(&tail));
}

#[test]
fn reasoning_tail_followed_by_tool_call_settles_full_text_without_zombie_pending() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink_and_log(&broadcaster, 102, None);

    broadcaster.emit_stream_event(1, 102, pending_reasoning_event("step 1", 1_000));
    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(
        1,
        102,
        pending_reasoning_event("step 1 + step 2 tail", 1_010),
    );
    assert_eq!(emitted.lock().unwrap().len(), 1);

    broadcaster.emit_stream_event(1, 102, completed_tool_call_event(2_750));
    let count_after_tool = {
        let events = emitted.lock().unwrap();
        let tool_idx = events
            .iter()
            .position(|env| is_tool_call(&env.event))
            .expect("tool call emitted");
        assert!(
            events[..tool_idx].iter().any(|env| is_settled_reasoning(
                &env.event,
                "step 1 + step 2 tail".encode_utf16().count(),
                1_750
            )),
            "settled reasoning must contain tail text before ToolCall"
        );
        events.len()
    };

    std::thread::sleep(Duration::from_millis(130));
    assert_eq!(
        emitted.lock().unwrap().len(),
        count_after_tool,
        "no late zombie PendingReasoning may arrive after ToolCall"
    );
}

#[test]
fn unregister_session_cancels_and_skips_lagging_timer_flush_without_reviving_state() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir
        .path()
        .join("unregister.jsonl")
        .to_string_lossy()
        .into_owned();
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink_and_log(&broadcaster, 103, Some(log_path.clone()));

    broadcaster.emit_stream_event(1, 103, assistant_event("head", "m1", 1));
    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(1, 103, assistant_event("head + tail", "m1", 2));
    assert_eq!(emitted.lock().unwrap().len(), 1);

    broadcaster.unregister_session(103);
    assert_eq!(emitted.lock().unwrap().len(), 2);
    assert_eq!(emitted.lock().unwrap()[1].seq, 2);
    assert!(broadcaster
        .throttle_timer
        .emit_locks
        .existing_for(103)
        .is_none());
    assert!(std::fs::read_to_string(&log_path)
        .expect("read log")
        .contains("head + tail"));

    std::thread::sleep(Duration::from_millis(130));
    assert_eq!(emitted.lock().unwrap().len(), 2);
    assert!(broadcaster
        .throttle_timer
        .emit_locks
        .existing_for(103)
        .is_none());
}

#[test]
fn drop_broadcaster_unregisters_scheduler_entry_and_default_works() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    assert_eq!(scheduler.entry_count(), 1);

    let cloned = broadcaster.clone();
    drop(broadcaster);
    assert_eq!(scheduler.entry_count(), 1);

    drop(cloned);
    assert_eq!(scheduler.entry_count(), 0);

    let default_broadcaster = AgentEventBroadcaster::default();
    default_broadcaster.register_session(104);
    default_broadcaster.emit_stream_event(1, 104, assistant_event("orphan", "m1", 1));
    default_broadcaster.unregister_session(104);
}

#[test]
fn multi_session_staggered_tails_reschedule_and_skip_unregistered_session() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink_and_log(&broadcaster, 201, None);
    broadcaster.register_session(202);
    broadcaster.register_session(203);

    broadcaster.emit_stream_event(1, 201, assistant_event("s201-1", "m1", 1));
    broadcaster.emit_stream_event(1, 202, assistant_event("s202-1", "m1", 1));
    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(1, 201, assistant_event("s201-tail", "m1", 2));

    std::thread::sleep(Duration::from_millis(40));
    broadcaster.emit_stream_event(1, 203, assistant_event("s203-1", "m1", 1));
    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(1, 202, assistant_event("s202-tail", "m1", 2));
    broadcaster.emit_stream_event(1, 203, assistant_event("s203-tail", "m1", 2));
    broadcaster.unregister_session(203);

    assert!(
        wait_until(Duration::from_millis(450), || {
            let guard = emitted.lock().unwrap();
            let ok_201 = guard.iter().any(|e| {
                e.session_id == 201
                    && matches!(
                        &e.event,
                        AgentStreamEvent::Timeline {
                            item: AgentTimelineItem::AssistantMessage { text, .. },
                            ..
                        } if text.as_ref() == "s201-tail"
                    )
            });
            let ok_202 = guard.iter().any(|e| {
                e.session_id == 202
                    && matches!(
                        &e.event,
                        AgentStreamEvent::Timeline {
                            item: AgentTimelineItem::AssistantMessage { text, .. },
                            ..
                        } if text.as_ref() == "s202-tail"
                    )
            });
            ok_201 && ok_202
        }),
        "staggered sessions 201 and 202 must both flush via rescheduled timer"
    );
}

#[test]
fn on_timer_flush_skips_missing_lock_and_missing_project_sessions() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink_and_log(&broadcaster, 302, None);

    let past = Instant::now() - Duration::from_millis(200);
    {
        let mut throttler = broadcaster.delta_throttler.lock().unwrap();
        for sid in [301_i64, 302] {
            throttler.process_event(sid, assistant_event("first", "m1", 1), past);
            throttler.process_event(
                sid,
                assistant_event("tail", "m1", 2),
                past + Duration::from_millis(10),
            );
        }
    }

    on_timer_flush(&broadcaster);
    assert!(emitted.lock().unwrap().is_empty());
    assert!(broadcaster
        .throttle_timer
        .emit_locks
        .existing_for(301)
        .is_none());
}

#[test]
fn concurrent_tool_call_and_timer_flush_preserve_order_without_zombie_reasoning() {
    use std::sync::Barrier;

    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink_and_log(&broadcaster, 401, None);

    for round in 0..10_u64 {
        let sid = 401 + round as i64;
        broadcaster.register_session(sid);
        let base_ts = 1_000 + round as i64 * 5_000;
        broadcaster.emit_stream_event(1, sid, pending_reasoning_event("part-1", base_ts));
        broadcaster.emit_stream_event(
            1,
            sid,
            pending_reasoning_event("part-1 + tail", base_ts + 10),
        );
        std::thread::sleep(Duration::from_millis(82));

        let barrier = Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                broadcaster.emit_stream_event(1, sid, completed_tool_call_event(base_ts + 1_500));
            });
            scope.spawn(|| {
                barrier.wait();
                on_timer_flush(&broadcaster);
            });
        });

        let session_events: Vec<AgentStreamEventEnvelope> = emitted
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.session_id == sid)
            .cloned()
            .collect();
        let seqs: Vec<u64> = session_events.iter().map(|e| e.seq).collect();
        let expected_seqs: Vec<u64> = (1..=session_events.len() as u64).collect();
        assert_eq!(seqs, expected_seqs);

        let tool_idx = session_events
            .iter()
            .position(|e| is_tool_call(&e.event))
            .expect("tool call must be emitted");
        assert_eq!(tool_idx + 1, session_events.len());
        assert!(session_events[..tool_idx]
            .iter()
            .any(|e| is_settled_reasoning(
                &e.event,
                "part-1 + tail".encode_utf16().count(),
                1_500
            )));
    }
}
