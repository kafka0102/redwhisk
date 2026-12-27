use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

use super::{AcpFlushState, AcpSessionEmitter};
use crate::agent::acp_text_accumulator::{AcpTextAccumulator, AcpTextDelta};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

struct FakeFlushState {
    acc: AcpTextAccumulator<String>,
    closed: bool,
}

impl FakeFlushState {
    fn new() -> Self {
        Self {
            acc: AcpTextAccumulator::new(),
            closed: false,
        }
    }

    fn push(
        &mut self,
        key: &str,
        delta: &str,
        now: Instant,
    ) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let out = self.acc.push(key.to_string(), delta, now);
        (into_events(out.emit), out.next_due)
    }

    fn close_turn(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let mut events = self.flush_pending_events(now);
        self.closed = true;
        events.push(AgentStreamEvent::TurnCompleted {
            turn_id: Some("t-1".into()),
            usage: None,
            stop_reason: Some("end_turn".into()),
            subtype: None,
        });
        (events, self.acc.next_deadline())
    }
}

impl AcpFlushState for FakeFlushState {
    fn flush_due_events(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>) {
        let (flushed, next_due) = self.acc.flush_due(now);
        (into_events(flushed), next_due)
    }

    fn flush_pending_events(&mut self, now: Instant) -> Vec<AgentStreamEvent> {
        into_events(self.acc.flush_all(now))
    }
}

fn into_events(items: Vec<(String, AcpTextDelta)>) -> Vec<AgentStreamEvent> {
    items
        .into_iter()
        .map(|(id, chunk)| {
            if chunk.base_utf16_len == 0 {
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: chunk.delta.into(),
                        message_id: Some(id),
                        subagent_id: None,
                    },
                    turn_id: Some("t-1".into()),
                    seq: 0,
                    timestamp: 0,
                }
            } else {
                AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind: AgentTimelineDeltaKind::AssistantMessage,
                    message_id: Some(id),
                    subagent_id: None,
                    delta: chunk.delta,
                    base_utf16_len: chunk.base_utf16_len,
                    duration_ms: None,
                })
            }
        })
        .collect()
}

fn install_sink(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let sink_cb = Arc::clone(&sink);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            sink_cb.lock().expect("sink").push(env);
        }));
    broadcaster.register_session(session_id);
    sink
}

fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while !pred() {
        if start.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    true
}

#[test]
fn timer_flushes_due_events_and_reschedules_when_next_due_present() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let sink = install_sink(&broadcaster, 501);
    let event_log = Arc::new(Mutex::new(Vec::new()));
    let state = Arc::new(Mutex::new(FakeFlushState::new()));
    let emitter = AcpSessionEmitter::with_scheduler(
        Arc::clone(&state),
        broadcaster.clone(),
        1,
        501,
        Arc::clone(&scheduler),
        Some(Arc::clone(&event_log)),
    );

    let now = Instant::now();
    emitter.run_and_emit(|s| s.push("m1", "head-", now));
    emitter.run_and_emit(|s| s.push("m1", "tail", now + Duration::from_millis(5)));
    emitter.run_and_emit(|s| s.push("m2", "second-", now + Duration::from_millis(25)));
    // 上一句切 key 已把 m1 刷出；再推一次 m2 tail 测试调度器到窗唤醒
    emitter.run_and_emit(|s| s.push("m2", "tail2", now + Duration::from_millis(30)));
    assert_eq!(event_log.lock().unwrap().len(), 3);

    assert!(
        wait_until(Duration::from_millis(300), || {
            event_log.lock().unwrap().len() == 4 && sink.lock().unwrap().len() == 4
        }),
        "timer must flush tail delta to event_log and broadcaster sink"
    );

    let log_guard = event_log.lock().unwrap();
    assert!(matches!(
        &log_guard[3],
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::AssistantMessage,
            delta,
            base_utf16_len: 7,
            ..
        }) if delta == "tail2"
    ));
    drop(log_guard);

    emitter.stop_and_flush();
    broadcaster.unregister_session(501);
}

#[test]
fn weak_callbacks_do_not_retain_emitter_and_drop_unregisters_token() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let base_entries = scheduler.entry_count();
    let state = Arc::new(Mutex::new(FakeFlushState::new()));
    let weak_state = Arc::downgrade(&state);
    let emitter = AcpSessionEmitter::with_scheduler(
        state,
        broadcaster.clone(),
        1,
        502,
        Arc::clone(&scheduler),
        None,
    );
    assert_eq!(scheduler.entry_count(), base_entries + 1);
    let callbacks = scheduler.snapshot_callbacks();
    assert_eq!(callbacks.len(), base_entries + 1);

    drop(emitter);
    assert_eq!(scheduler.entry_count(), base_entries);
    assert!(
        weak_state.upgrade().is_none(),
        "scheduler callback must not keep state alive"
    );
    for cb in callbacks {
        cb();
    }
    drop(broadcaster);
    assert_eq!(scheduler.entry_count(), 0);
}

#[test]
fn stop_and_flush_sets_stopped_unregisters_and_ignores_late_timer_callbacks() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let base_entries = scheduler.entry_count();
    let sink = install_sink(&broadcaster, 503);
    let event_log = Arc::new(Mutex::new(Vec::new()));
    let state = Arc::new(Mutex::new(FakeFlushState::new()));
    let emitter = AcpSessionEmitter::with_scheduler(
        Arc::clone(&state),
        broadcaster.clone(),
        1,
        503,
        Arc::clone(&scheduler),
        Some(Arc::clone(&event_log)),
    );
    assert_eq!(scheduler.entry_count(), base_entries + 1);

    let now = Instant::now();
    emitter.run_and_emit(|s| s.push("m1", "a", now));
    emitter.run_and_emit(|s| s.push("m1", "+b", now + Duration::from_millis(5)));
    let callbacks = scheduler.snapshot_callbacks();
    assert_eq!(event_log.lock().unwrap().len(), 1);

    emitter.stop_and_flush();
    assert_eq!(scheduler.entry_count(), base_entries);
    assert_eq!(event_log.lock().unwrap().len(), 2);

    // 停机后即使遗留回调被触发，也必须因 stopped == true / guard 已卸载而彻底跳过。
    for cb in callbacks {
        cb();
    }
    assert_eq!(event_log.lock().unwrap().len(), 2);
    broadcaster.unregister_session(503);
    assert_eq!(sink.lock().unwrap().len(), 2);
}

#[test]
fn concurrent_run_and_emit_and_timer_flush_preserve_order_without_backflow() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let sink = install_sink(&broadcaster, 504);

    for round in 0..8_i64 {
        let sid = 504 + round;
        broadcaster.register_session(sid);
        let event_log = Arc::new(Mutex::new(Vec::new()));
        let state = Arc::new(Mutex::new(FakeFlushState::new()));
        let emitter = AcpSessionEmitter::with_scheduler(
            Arc::clone(&state),
            broadcaster.clone(),
            1,
            sid,
            Arc::clone(&scheduler),
            Some(Arc::clone(&event_log)),
        );
        let past = Instant::now() - Duration::from_millis(120);
        emitter.run_and_emit(|s| s.push("m1", "part1", past));
        emitter.run_and_emit(|s| s.push("m1", "+tail", past + Duration::from_millis(5)));
        let callbacks = scheduler.snapshot_callbacks();

        let barrier = Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                emitter.run_and_emit(|s| s.close_turn(Instant::now()));
            });
            scope.spawn(|| {
                barrier.wait();
                for cb in &callbacks {
                    cb();
                }
            });
        });
        emitter.stop_and_flush();
        broadcaster.unregister_session(sid);

        let log = event_log.lock().unwrap();
        let completed_idx = log
            .iter()
            .position(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
            .expect("TurnCompleted emitted");
        assert_eq!(completed_idx + 1, log.len(), "终态后不得倒灌尾帧: {log:?}");
        assert!(log[..completed_idx].iter().any(|e| matches!(
            e,
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                delta,
                base_utf16_len: 5,
                ..
            }) if delta == "+tail"
        )));
    }
    assert!(!sink.lock().unwrap().is_empty());
}

#[test]
fn emit_event_batch_and_poisoned_state_handle_safely() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let event_log = Arc::new(Mutex::new(Vec::new()));
    let state = Arc::new(Mutex::new(FakeFlushState::new()));
    let emitter = AcpSessionEmitter::with_scheduler(
        Arc::clone(&state),
        broadcaster,
        1,
        520,
        Arc::clone(&scheduler),
        Some(Arc::clone(&event_log)),
    );
    emitter.emit_event(AgentStreamEvent::ThreadStarted {
        thread_id: "th".into(),
    });
    emitter.emit_events(Vec::new());
    emitter.emit_events(vec![AgentStreamEvent::ModelChanged {
        model_id: "m".into(),
    }]);
    assert_eq!(event_log.lock().unwrap().len(), 2);

    let poison_state = Arc::clone(&state);
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let _guard = poison_state.lock().unwrap();
        panic!("poison");
    }));
    assert!(emitter
        .run_and_emit_with(|_| (Vec::new(), None, 42))
        .is_none());
    emitter.stop_and_flush();
}
