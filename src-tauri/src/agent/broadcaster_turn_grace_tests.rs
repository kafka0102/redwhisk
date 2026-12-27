use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use super::{finalize_turn_after_grace_with_result, BroadcasterTurnGrace, TurnGraceTask};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::types::agent_session_stream::AgentStreamEvent;

#[test]
fn multi_session_out_of_order_deadlines_fire_in_order_using_single_scheduler_entry() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let (tx, rx) = mpsc::channel::<TurnGraceTask>();
    let grace = BroadcasterTurnGrace::new_with_runtime(
        Arc::clone(&scheduler),
        Duration::from_millis(40),
        Arc::new(|task| task()),
        Arc::new(move |task| {
            let _ = tx.send(task);
        }),
    );

    let t0 = Instant::now();
    grace.schedule(2, 10, 200, t0 + Duration::from_millis(60));
    grace.schedule(1, 10, 100, t0);
    assert_eq!(scheduler.entry_count(), 1);

    let first = rx
        .recv_timeout(Duration::from_millis(400))
        .expect("first grace task should fire");
    let second = rx
        .recv_timeout(Duration::from_millis(400))
        .expect("second grace task should fire");
    assert_eq!(
        vec![first, second],
        vec![
            TurnGraceTask {
                project_id: 10,
                session_id: 1,
                expected_turn_ended_at: 100,
            },
            TurnGraceTask {
                project_id: 10,
                session_id: 2,
                expected_turn_ended_at: 200,
            },
        ]
    );
    drop(grace);
    assert_eq!(scheduler.entry_count(), 0);
}

#[test]
fn duplicate_turn_completed_overwrites_expected_timestamp_and_reschedules_deadline() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let (tx, rx) = mpsc::channel::<(TurnGraceTask, Instant)>();
    let grace = BroadcasterTurnGrace::new_with_runtime(
        Arc::clone(&scheduler),
        Duration::from_millis(80),
        Arc::new(|task| task()),
        Arc::new(move |task| {
            let _ = tx.send((task, Instant::now()));
        }),
    );

    let start = Instant::now();
    grace.schedule(7, 1, 1000, start);
    grace.schedule(7, 1, 2000, start + Duration::from_millis(70));

    let (task, fired_at) = rx
        .recv_timeout(Duration::from_millis(450))
        .expect("rescheduled grace task should fire");
    assert_eq!(task.expected_turn_ended_at, 2000);
    assert!(
        fired_at.duration_since(start) >= Duration::from_millis(130),
        "overwritten task must respect new later deadline"
    );
    assert_eq!(
        rx.recv_timeout(Duration::from_millis(140)),
        Err(RecvTimeoutError::Timeout),
        "overwritten task must only fire once"
    );
}

#[test]
fn cancel_removes_pending_session_and_preserves_remaining_session() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let (tx, rx) = mpsc::channel::<TurnGraceTask>();
    let grace = BroadcasterTurnGrace::new_with_runtime(
        Arc::clone(&scheduler),
        Duration::from_millis(35),
        Arc::new(|task| task()),
        Arc::new(move |task| {
            let _ = tx.send(task);
        }),
    );

    let t0 = Instant::now();
    grace.schedule(1, 1, 111, t0);
    grace.schedule(2, 1, 222, t0 + Duration::from_millis(35));
    grace.cancel(1);

    let task = rx
        .recv_timeout(Duration::from_millis(400))
        .expect("remaining session 2 should still fire after session 1 is canceled");
    assert_eq!(
        task,
        TurnGraceTask {
            project_id: 1,
            session_id: 2,
            expected_turn_ended_at: 222,
        }
    );
    assert_eq!(
        rx.recv_timeout(Duration::from_millis(80)),
        Err(RecvTimeoutError::Timeout),
        "canceled session 1 must never fire"
    );
}

#[test]
fn cancel_all_prevents_any_callback_execution() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let (tx, rx) = mpsc::channel::<TurnGraceTask>();
    let grace = BroadcasterTurnGrace::new_with_runtime(
        Arc::clone(&scheduler),
        Duration::from_millis(30),
        Arc::new(|task| task()),
        Arc::new(move |task| {
            let _ = tx.send(task);
        }),
    );

    grace.schedule(9, 1, 900, Instant::now());
    grace.cancel(9);
    assert_eq!(
        rx.recv_timeout(Duration::from_millis(100)),
        Err(RecvTimeoutError::Timeout)
    );
}

#[test]
fn due_callback_dispatches_asynchronously_off_scheduler_thread() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let (dispatch_tx, dispatch_rx) = mpsc::channel::<ThreadId>();
    let (finalizer_tx, finalizer_rx) = mpsc::channel::<ThreadId>();

    let grace = BroadcasterTurnGrace::new_with_runtime(
        Arc::clone(&scheduler),
        Duration::from_millis(20),
        Arc::new(move |task| {
            let _ = dispatch_tx.send(std::thread::current().id());
            std::thread::spawn(task);
        }),
        Arc::new(move |_task| {
            let _ = finalizer_tx.send(std::thread::current().id());
        }),
    );

    grace.schedule(3, 1, 300, Instant::now());
    let sched_tid = dispatch_rx
        .recv_timeout(Duration::from_millis(300))
        .expect("dispatcher should be invoked");
    let fin_tid = finalizer_rx
        .recv_timeout(Duration::from_millis(300))
        .expect("finalizer should execute via injected dispatcher");
    assert_ne!(
        sched_tid, fin_tid,
        "finalizer must not execute synchronously on the scheduler thread"
    );
}

fn setup_broadcaster_with_pending_grace(
    session_id: i64,
) -> (tempfile::TempDir, AgentEventBroadcaster) {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir
        .path()
        .join(format!("grace-{session_id}.jsonl"))
        .to_string_lossy()
        .into_owned();
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(scheduler);
    let _ = broadcaster.throttle_timer.test_sink.set(Arc::new(|_| {}));
    broadcaster.register_session(session_id);
    broadcaster
        .persistence
        .lock()
        .unwrap()
        .get_mut(&session_id)
        .unwrap()
        .log_path = Some(log_path);
    // 单元测试无 Tauri AppHandle，直接播种挂起条目（schedule 生产路径位于 DB 写入之后）。
    broadcaster
        .turn_grace
        .schedule(session_id, 1, 1_000, Instant::now());
    assert!(broadcaster.turn_grace.has_pending(session_id));
    (dir, broadcaster)
}

#[test]
fn broadcaster_emit_turn_started_cancels_pending_turn_grace() {
    let (_dir, broadcaster) = setup_broadcaster_with_pending_grace(501);
    broadcaster.emit_stream_event(
        1,
        501,
        AgentStreamEvent::TurnStarted {
            turn_id: Some("next-turn".into()),
        },
    );
    assert!(!broadcaster.turn_grace.has_pending(501));
}

#[test]
fn broadcaster_emit_ended_immediately_cancels_pending_turn_grace() {
    let (_dir_failed, broadcaster_failed) = setup_broadcaster_with_pending_grace(502);
    broadcaster_failed.emit_stream_event(
        1,
        502,
        AgentStreamEvent::TurnFailed {
            turn_id: Some("t-fail".into()),
            error: "fatal error".into(),
            code: None,
        },
    );
    assert!(!broadcaster_failed.turn_grace.has_pending(502));

    let (_dir_canceled, broadcaster_canceled) = setup_broadcaster_with_pending_grace(503);
    broadcaster_canceled.emit_stream_event(
        1,
        503,
        AgentStreamEvent::TurnCanceled {
            turn_id: Some("t-cancel".into()),
            reason: "user".into(),
        },
    );
    assert!(!broadcaster_canceled.turn_grace.has_pending(503));

    // 反例：空 error 的 TurnFailed（EndedWithGrace）与非 turn 事件不得误取消挂起。
    let (_dir_grace, broadcaster_grace) = setup_broadcaster_with_pending_grace(504);
    broadcaster_grace.emit_stream_event(
        1,
        504,
        AgentStreamEvent::TurnFailed {
            turn_id: Some("t-empty".into()),
            error: "   ".into(),
            code: None,
        },
    );
    broadcaster_grace.emit_stream_event(
        1,
        504,
        AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".into(),
        },
    );
    assert!(broadcaster_grace.turn_grace.has_pending(504));
}

#[test]
fn broadcaster_unregister_session_cancels_pending_turn_grace() {
    let (_dir, broadcaster) = setup_broadcaster_with_pending_grace(505);
    broadcaster.unregister_session(505);
    assert!(!broadcaster.turn_grace.has_pending(505));
}

#[test]
fn finalize_turn_after_grace_with_result_emits_only_on_ok_true_and_handles_err() {
    let task = TurnGraceTask {
        project_id: 12,
        session_id: 34,
        expected_turn_ended_at: 5_678,
    };

    let mut emitted = Vec::new();
    finalize_turn_after_grace_with_result(Ok::<bool, &str>(true), task, |payload| {
        emitted.push(payload);
    });
    assert_eq!(emitted.len(), 1);
    assert_eq!(emitted[0].project_id, 12);
    assert_eq!(emitted[0].session_id, Some(34));
    assert_eq!(emitted[0].reason, "turn_grace_finalized");

    let mut emitted_false = false;
    finalize_turn_after_grace_with_result(Ok::<bool, &str>(false), task, |_| {
        emitted_false = true;
    });
    assert!(!emitted_false);

    let mut emitted_err = false;
    finalize_turn_after_grace_with_result(Err("db locked"), task, |_| {
        emitted_err = true;
    });
    assert!(!emitted_err);
}
