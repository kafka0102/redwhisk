use std::sync::{mpsc, Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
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

fn install_sink(broadcaster: &AgentEventBroadcaster) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let emitted = Arc::new(Mutex::new(Vec::new()));
    let emitted_cb = Arc::clone(&emitted);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            emitted_cb.lock().unwrap().push(env);
        }));
    emitted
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

#[test]
fn on_timer_flush_consumes_due_entries_for_unregistered_and_missing_project_without_spin() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let emitted = install_sink(&broadcaster);

    // 501: registered == false 且故意带 project_id = Some(1)，锁定 .filter(|cur| cur.registered)
    broadcaster.register_session(501);
    if let Ok(mut cursors) = broadcaster.cursors.lock() {
        if let Some(cur) = cursors.get_mut(&501) {
            cur.registered = false;
            cur.project_id = Some(1);
        }
    }
    // 502: registered == true 但缺失 project_id
    broadcaster.register_session(502);

    let past = Instant::now() - Duration::from_millis(200);
    {
        let mut throttler = broadcaster.delta_throttler.lock().unwrap();
        for sid in [501_i64, 502] {
            throttler.process_event(sid, assistant_event("head", "m1", 1), past);
            throttler.process_event(
                sid,
                assistant_event("tail", "m1", 2),
                past + Duration::from_millis(10),
            );
        }
    }

    broadcaster
        .throttle_timer
        .sync_from(&broadcaster.delta_throttler);

    assert!(
        wait_until(Duration::from_millis(250), || {
            scheduler.callback_runs() >= 1
                && broadcaster
                    .delta_throttler
                    .lock()
                    .unwrap()
                    .next_due_deadline()
                    .is_none()
        }),
        "on_timer_flush must consume expired due_at for unregistered and missing-project sessions"
    );

    std::thread::sleep(Duration::from_millis(10));
    let settled_runs = scheduler.callback_runs();
    std::thread::sleep(Duration::from_millis(120));
    assert_eq!(
        scheduler.callback_runs(),
        settled_runs,
        "scheduler callback count must not spin upward once due entries are consumed"
    );
    assert!(emitted.lock().unwrap().is_empty());
}

#[test]
fn default_broadcaster_lazily_binds_global_scheduler_and_flushes_tail_delta() {
    let broadcaster = AgentEventBroadcaster::default();
    let emitted = install_sink(&broadcaster);
    broadcaster.register_session(601);

    broadcaster.emit_stream_event(1, 601, assistant_event("head", "m1", 1));
    assert_eq!(emitted.lock().unwrap().len(), 1);

    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(1, 601, assistant_event("head + tail", "m1", 2));
    assert_eq!(emitted.lock().unwrap().len(), 1);

    assert!(
        wait_until(Duration::from_millis(350), || {
            emitted.lock().unwrap().len() == 2
        }),
        "AgentEventBroadcaster::default() must lazily bind global scheduler and flush tail"
    );
    let guard = emitted.lock().unwrap();
    assert!(matches!(
        &guard[1].event,
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::AssistantMessage,
            base_utf16_len: 4,
            delta,
            ..
        }) if delta == " + tail"
    ));
}

#[test]
fn session_emit_locks_weak_reclaims_unregistered_and_serializes_reregister() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let _emitted = install_sink(&broadcaster);

    // 1. 注销及滞后未注册事件退出后，Weak 表在下一次 lock_for 后自动回收不泄漏
    broadcaster.register_session(701);
    broadcaster.unregister_session(701);
    for sid in [701_i64, 702, 703] {
        broadcaster.emit_stream_event(1, sid, assistant_event("lag", "m1", 1));
        assert!(broadcaster
            .throttle_timer
            .emit_locks
            .existing_for(sid)
            .is_none());
    }
    let active_704 = broadcaster.throttle_timer.emit_locks.lock_for(704);
    assert_eq!(broadcaster.throttle_timer.emit_locks.entry_count(), 1);
    drop(active_704);
    broadcaster.unregister_session(704);
    assert_eq!(broadcaster.throttle_timer.emit_locks.entry_count(), 0);

    // 2. 注销过程中仍有滞后持有者且立即重注册同 session_id 时，仍指向同一把底层 Mutex
    let lagging_holder = broadcaster.throttle_timer.emit_locks.lock_for(705);
    broadcaster.unregister_session(705);
    let reregistered = broadcaster.throttle_timer.emit_locks.lock_for(705);
    assert!(
        Arc::ptr_eq(&lagging_holder, &reregistered),
        "concurrent unregister + register on same session_id must share the live Mutex"
    );
    drop(lagging_holder);
    drop(reregistered);
    let tmp = broadcaster.throttle_timer.emit_locks.lock_for(706);
    assert_eq!(broadcaster.throttle_timer.emit_locks.entry_count(), 1);
    drop(tmp);
    broadcaster.unregister_session(706);
    assert_eq!(broadcaster.throttle_timer.emit_locks.entry_count(), 0);

    // 3. 并发交错 unregister + register 复用同 sid 无死锁/无泄漏
    let barrier = Barrier::new(2);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            barrier.wait();
            for _ in 0..20 {
                broadcaster.unregister_session(710);
            }
        });
        scope.spawn(|| {
            barrier.wait();
            for seq in 1..=20 {
                broadcaster.register_session(710);
                broadcaster.emit_stream_event(1, 710, assistant_event("burst", "m1", seq));
            }
        });
    });
    broadcaster.unregister_session(710);
    assert_eq!(broadcaster.throttle_timer.emit_locks.entry_count(), 0);
}

#[test]
fn dropping_broadcaster_and_scheduler_around_callback_avoids_self_join_and_skips_stale_callback() {
    // 场景 A：回调已出队但执行前 broadcaster 与 scheduler 均已析构，
    // 回调不得强持 scheduler（不泄漏）且 guard_weak 失效后安全跳过 on_timer_flush。
    {
        let scheduler = Arc::new(StreamFlushScheduler::new());
        let sched_weak = Arc::downgrade(&scheduler);
        let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
        let emitted = install_sink(&broadcaster);
        broadcaster.register_session(801);
        broadcaster.emit_stream_event(1, 801, assistant_event("head", "m1", 1));
        assert_eq!(emitted.lock().unwrap().len(), 1);

        let past = Instant::now() - Duration::from_millis(200);
        {
            let mut throttler = broadcaster.delta_throttler.lock().unwrap();
            throttler.process_event(801, assistant_event("stale-tail", "m1", 2), past);
        }

        let dequeued_callbacks = scheduler.snapshot_callbacks();
        assert_eq!(dequeued_callbacks.len(), 1);

        drop(broadcaster);
        drop(scheduler);
        assert!(
            sched_weak.upgrade().is_none(),
            "scheduler callback must only hold Weak<StreamFlushScheduler>"
        );

        for cb in dequeued_callbacks {
            cb();
        }
        assert_eq!(
            emitted.lock().unwrap().len(),
            1,
            "stale dequeued callback must skip on_timer_flush after broadcaster drop"
        );
    }

    // 场景 B：回调执行临界点（worker 线程已进入 callback）同时 drop 外部 broadcaster 与 scheduler，
    // worker 线程释放最后的 Arc<StreamFlushScheduler> 时不得自 join 死锁并正常退出。
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let sched_weak = Arc::downgrade(&scheduler);
    let worker_exited = scheduler.worker_exited_flag();
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));

    let (started_tx, started_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel();
    let proceed_rx = Arc::new(Mutex::new(proceed_rx));
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            if matches!(
                &env.event,
                AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind: AgentTimelineDeltaKind::AssistantMessage,
                    base_utf16_len: 4,
                    delta,
                    ..
                }) if delta == " + tail"
            ) {
                let _ = started_tx.send(());
                let _ = proceed_rx
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(2));
            }
        }));

    broadcaster.register_session(802);
    broadcaster.emit_stream_event(1, 802, assistant_event("head", "m1", 1));
    std::thread::sleep(Duration::from_millis(10));
    broadcaster.emit_stream_event(1, 802, assistant_event("head + tail", "m1", 2));

    started_rx
        .recv_timeout(Duration::from_millis(1000))
        .expect("worker must enter tail callback");

    drop(broadcaster);
    drop(scheduler);
    let _ = proceed_tx.send(());

    assert!(
        wait_until(Duration::from_millis(500), || {
            worker_exited.load(std::sync::atomic::Ordering::SeqCst)
                && sched_weak.upgrade().is_none()
        }),
        "worker thread must drop last scheduler without self-join deadlock and exit cleanly"
    );
}
