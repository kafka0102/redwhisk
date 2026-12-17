use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{global_stream_flush_scheduler, StreamFlushScheduler};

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
fn idle_scheduler_never_fires_callback_without_schedule() {
    let scheduler = StreamFlushScheduler::new();
    let count = Arc::new(AtomicUsize::new(0));
    let count_cb = Arc::clone(&count);
    let _token = scheduler.register(Arc::new(move || {
        count_cb.fetch_add(1, Ordering::SeqCst);
    }));

    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(count.load(Ordering::SeqCst), 0);
}

#[test]
fn schedule_at_fires_once_after_deadline() {
    let scheduler = StreamFlushScheduler::new();
    let count = Arc::new(AtomicUsize::new(0));
    let count_cb = Arc::clone(&count);
    let token = scheduler.register(Arc::new(move || {
        count_cb.fetch_add(1, Ordering::SeqCst);
    }));

    scheduler.schedule_at(token, Instant::now() + Duration::from_millis(30));
    assert!(
        wait_until(Duration::from_millis(300), || {
            count.load(Ordering::SeqCst) == 1
        }),
        "callback should fire once after 30ms deadline"
    );

    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(count.load(Ordering::SeqCst), 1);
}

#[test]
fn earlier_schedule_preempts_later_deadline() {
    let scheduler = StreamFlushScheduler::new();
    let fired_at = Arc::new(Mutex::new(None::<Instant>));
    let fired_cb = Arc::clone(&fired_at);
    let token = scheduler.register(Arc::new(move || {
        *fired_cb.lock().unwrap() = Some(Instant::now());
    }));

    let start = Instant::now();
    scheduler.schedule_at(token, start + Duration::from_millis(250));
    scheduler.schedule_at(token, start + Duration::from_millis(20));

    assert!(
        wait_until(Duration::from_millis(120), || {
            fired_at.lock().unwrap().is_some()
        }),
        "earlier 20ms deadline must preempt earlier 250ms deadline"
    );
    let elapsed = fired_at.lock().unwrap().unwrap().duration_since(start);
    assert!(
        elapsed < Duration::from_millis(150),
        "preempted callback fired too late: {elapsed:?}"
    );
}

#[test]
fn later_schedule_does_not_postpone_earlier_deadline() {
    let scheduler = StreamFlushScheduler::new();
    let fired_at = Arc::new(Mutex::new(None::<Instant>));
    let fired_cb = Arc::clone(&fired_at);
    let token = scheduler.register(Arc::new(move || {
        *fired_cb.lock().unwrap() = Some(Instant::now());
    }));

    let start = Instant::now();
    scheduler.schedule_at(token, start + Duration::from_millis(25));
    scheduler.schedule_at(token, start + Duration::from_millis(300));

    assert!(
        wait_until(Duration::from_millis(140), || {
            fired_at.lock().unwrap().is_some()
        }),
        "later 300ms schedule must not postpone earlier 25ms deadline"
    );
}

#[test]
fn cancel_and_unregister_prevent_pending_callbacks() {
    let scheduler = StreamFlushScheduler::new();
    let count_a = Arc::new(AtomicUsize::new(0));
    let count_b = Arc::new(AtomicUsize::new(0));

    let ca = Arc::clone(&count_a);
    let token_a = scheduler.register(Arc::new(move || {
        ca.fetch_add(1, Ordering::SeqCst);
    }));
    let cb = Arc::clone(&count_b);
    let token_b = scheduler.register(Arc::new(move || {
        cb.fetch_add(1, Ordering::SeqCst);
    }));

    let now = Instant::now();
    scheduler.schedule_at(token_a, now + Duration::from_millis(25));
    scheduler.cancel(token_a);
    scheduler.schedule_at(token_b, now + Duration::from_millis(25));
    scheduler.unregister(token_b);

    std::thread::sleep(Duration::from_millis(70));
    assert_eq!(count_a.load(Ordering::SeqCst), 0);
    assert_eq!(count_b.load(Ordering::SeqCst), 0);

    // cancel 后仍可再次调度；unregister 后再次调度无效
    scheduler.schedule_at(token_a, Instant::now() + Duration::from_millis(20));
    scheduler.schedule_at(token_b, Instant::now() + Duration::from_millis(20));
    assert!(
        wait_until(Duration::from_millis(250), || {
            count_a.load(Ordering::SeqCst) == 1
        }),
        "canceled token should fire again once rescheduled"
    );
    std::thread::sleep(Duration::from_millis(40));
    assert_eq!(count_b.load(Ordering::SeqCst), 0);
    assert_eq!(scheduler.entry_count(), 1);
}

#[test]
fn callback_runs_after_scheduler_lock_release_and_global_is_singleton() {
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let scheduler_for_cb = Arc::downgrade(&scheduler);
    let count = Arc::new(AtomicUsize::new(0));
    let count_cb = Arc::clone(&count);
    let token_slot = Arc::new(Mutex::new(None));
    let token_for_cb = Arc::clone(&token_slot);

    let token = scheduler.register(Arc::new(move || {
        let current = count_cb.fetch_add(1, Ordering::SeqCst) + 1;
        if current == 1 {
            if let (Some(sched), Some(tok)) =
                (scheduler_for_cb.upgrade(), *token_for_cb.lock().unwrap())
            {
                // 若调度器持锁调用回调，这里会死锁超时
                sched.schedule_at(tok, Instant::now() + Duration::from_millis(15));
            }
        }
    }));
    *token_slot.lock().unwrap() = Some(token);

    scheduler.schedule_at(token, Instant::now() + Duration::from_millis(15));
    assert!(
        wait_until(Duration::from_millis(400), || {
            count.load(Ordering::SeqCst) == 2
        }),
        "rescheduling from inside callback must not deadlock"
    );

    drop(scheduler);
    assert!(Arc::ptr_eq(
        global_stream_flush_scheduler(),
        global_stream_flush_scheduler()
    ));
}

#[test]
fn earlier_different_token_preempts_later_token_and_preserves_later_deadline() {
    let scheduler = StreamFlushScheduler::new();
    let fired_a = Arc::new(Mutex::new(None::<Instant>));
    let fired_b = Arc::new(Mutex::new(None::<Instant>));
    let fired_a_cb = Arc::clone(&fired_a);
    let fired_b_cb = Arc::clone(&fired_b);

    let token_a = scheduler.register(Arc::new(move || {
        *fired_a_cb.lock().unwrap() = Some(Instant::now());
    }));
    let token_b = scheduler.register(Arc::new(move || {
        *fired_b_cb.lock().unwrap() = Some(Instant::now());
    }));

    let start = Instant::now();
    scheduler.schedule_at(token_a, start + Duration::from_millis(250));
    // 等待 worker 进入 wait_timeout(250ms) 后再注入更早的 token_b，锁定跨 token 抢占唤醒
    std::thread::sleep(Duration::from_millis(10));
    scheduler.schedule_at(token_b, start + Duration::from_millis(20));

    assert!(
        wait_until(Duration::from_millis(150), || {
            fired_b.lock().unwrap().is_some()
        }),
        "token_b (+20ms) must preempt token_a (+250ms)"
    );
    assert!(
        fired_a.lock().unwrap().is_none(),
        "token_a must not fire prematurely when token_b fires"
    );

    assert!(
        wait_until(Duration::from_millis(450), || {
            fired_a.lock().unwrap().is_some()
        }),
        "token_a must still fire on schedule after token_b preemption"
    );
    let ta = fired_a.lock().unwrap().unwrap();
    let tb = fired_b.lock().unwrap().unwrap();
    assert!(tb < ta);
    assert!(ta.duration_since(start) >= Duration::from_millis(220));
}

#[test]
fn scheduler_recovers_from_poisoned_state_mutex_across_wait_and_wait_timeout() {
    let scheduler = StreamFlushScheduler::new();
    let count = Arc::new(AtomicUsize::new(0));
    let count_cb = Arc::clone(&count);
    let token = scheduler.register(Arc::new(move || {
        count_cb.fetch_add(1, Ordering::SeqCst);
    }));
    let cancel_count = Arc::new(AtomicUsize::new(0));
    let cancel_cb = Arc::clone(&cancel_count);
    let cancel_token = scheduler.register(Arc::new(move || {
        cancel_cb.fetch_add(1, Ordering::SeqCst);
    }));

    // 先触发一次确保 worker 线程已启动并回落到 Condvar::wait（L163）
    scheduler.schedule_at(token, Instant::now() + Duration::from_millis(5));
    assert!(wait_until(Duration::from_millis(250), || {
        count.load(Ordering::SeqCst) == 1
    }));
    std::thread::sleep(Duration::from_millis(10));

    // 在 worker 处于 Condvar::wait 时毒化 shared.state，随后唤醒验证 L163 恢复
    let shared_for_poison = Arc::clone(&scheduler.shared);
    let _ = std::thread::spawn(move || {
        let _guard = shared_for_poison.state.lock().unwrap();
        panic!("intentional poison during Condvar::wait");
    })
    .join();

    scheduler.schedule_at(token, Instant::now() + Duration::from_millis(15));
    assert!(
        wait_until(Duration::from_millis(250), || {
            count.load(Ordering::SeqCst) == 2
        }),
        "scheduler must recover from poisoned mutex across Condvar::wait"
    );

    // 再让 worker 进入 Condvar::wait_timeout(+300ms)（L169），毒化后通过 cancel + schedule_at 唤醒恢复
    scheduler.schedule_at(cancel_token, Instant::now() + Duration::from_millis(300));
    std::thread::sleep(Duration::from_millis(15));
    let shared_for_timeout_poison = Arc::clone(&scheduler.shared);
    let _ = std::thread::spawn(move || {
        let _guard = shared_for_timeout_poison
            .state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        panic!("intentional poison during Condvar::wait_timeout");
    })
    .join();

    scheduler.cancel(cancel_token);
    scheduler.schedule_at(token, Instant::now() + Duration::from_millis(15));
    assert!(
        wait_until(Duration::from_millis(250), || {
            count.load(Ordering::SeqCst) == 3
        }),
        "scheduler must recover from poisoned mutex across Condvar::wait_timeout"
    );
    std::thread::sleep(Duration::from_millis(40));
    assert_eq!(cancel_count.load(Ordering::SeqCst), 0);
    drop(scheduler);
}
