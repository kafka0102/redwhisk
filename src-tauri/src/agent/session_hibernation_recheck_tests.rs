use std::sync::Arc;
use std::time::{Duration, Instant};

use super::session_hibernation_tests::{register_at, test_config, ConfigurableResidentHandle};
use super::*;

#[test]
fn evict_recheck_aborts_on_replaced_handle_touched_activity_or_became_busy() {
    let base = Instant::now();
    let cfg = test_config(Duration::from_secs(10), 4);

    let reg_replace = AgentSessionRegistry::with_hibernation_config(cfg);
    let replacement = Arc::new(ConfigurableResidentHandle::resident(true));
    let replacement_dyn: Arc<dyn AgentSessionHandle> =
        Arc::clone(&replacement) as Arc<dyn AgentSessionHandle>;
    let reg_probe = reg_replace.clone();
    let replacement_clone = Arc::clone(&replacement_dyn);
    let old = Arc::new(
        ConfigurableResidentHandle::resident(true).with_on_idle_check(move |call| {
            if call == 2 {
                reg_probe.register(1, 1, Arc::clone(&replacement_clone));
                reg_probe.touch_activity_at(1, base);
            }
            Some(true)
        }),
    );
    register_at(&reg_replace, 1, 1, Arc::clone(&old), base);
    assert!(reg_replace
        .evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| Some("p".into()))
        .is_empty());
    assert_eq!(old.shutdown_count(), 0);
    assert_eq!(replacement.shutdown_count(), 0);
    assert!(!reg_replace.is_hibernated(1));
    assert!(reg_replace
        .get(1)
        .is_some_and(|cur| Arc::ptr_eq(&cur, &replacement_dyn)));

    let reg_touch = AgentSessionRegistry::with_hibernation_config(cfg);
    let reg_probe = reg_touch.clone();
    let touched = Arc::new(
        ConfigurableResidentHandle::resident(true).with_on_idle_check(move |call| {
            if call == 2 {
                reg_probe.touch_activity_at(2, base + Duration::from_secs(15));
            }
            Some(true)
        }),
    );
    register_at(&reg_touch, 1, 2, Arc::clone(&touched), base);
    assert!(reg_touch
        .evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| Some("p".into()))
        .is_empty());
    assert_eq!(touched.shutdown_count(), 0);
    assert!(!reg_touch.is_hibernated(2));
    assert!(reg_touch.get(2).is_some());

    let reg_busy = AgentSessionRegistry::with_hibernation_config(cfg);
    let became_busy = Arc::new(
        ConfigurableResidentHandle::resident(true).with_on_idle_check(|call| Some(call == 1)),
    );
    register_at(&reg_busy, 1, 3, Arc::clone(&became_busy), base);
    assert!(reg_busy
        .evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| Some("p".into()))
        .is_empty());
    assert_eq!(became_busy.idle_calls(), 2);
    assert_eq!(became_busy.shutdown_count(), 0);
    assert!(!reg_busy.is_hibernated(3));
    assert!(reg_busy.get(3).is_some());
}

#[test]
fn evict_counts_unresumable_resident_towards_slot_limit_and_breaks_ties_by_id() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(100), 2));
    let unresumable = Arc::new(ConfigurableResidentHandle::resident(true));
    let idle_b = Arc::new(ConfigurableResidentHandle::resident(true));
    let idle_a = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&registry, 1, 30, Arc::clone(&unresumable), base);
    register_at(
        &registry,
        1,
        32,
        Arc::clone(&idle_b),
        base + Duration::from_secs(10),
    );
    register_at(
        &registry,
        1,
        31,
        Arc::clone(&idle_a),
        base + Duration::from_secs(10),
    );

    let evicted = registry.evict_idle_and_overflow_at(base + Duration::from_secs(20), |id| {
        (id != 30).then(|| format!("prov-{id}"))
    });
    assert_eq!(evicted, vec![31]);
    assert_eq!(unresumable.shutdown_count(), 0);
    assert_eq!(idle_a.shutdown_count(), 1);
    assert_eq!(idle_b.shutdown_count(), 0);
}

#[test]
fn evict_shutdown_panic_still_releases_waiter() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(10), 4));
    let (entered_tx, entered_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let entered_tx = std::sync::Mutex::new(Some(entered_tx));
    let release_rx = std::sync::Mutex::new(Some(release_rx));
    let panicking = Arc::new(ConfigurableResidentHandle::resident(true).with_on_shutdown(
        move || {
            if let Some(tx) = entered_tx.lock().expect("entered_tx").take() {
                let _ = tx.send(());
            }
            if let Some(rx) = release_rx.lock().expect("release_rx").take() {
                let _ = rx.recv_timeout(Duration::from_secs(5));
            }
            panic!("simulated shutdown panic");
        },
    ));
    register_at(&registry, 1, 77, panicking, base);

    let evict_reg = registry.clone();
    let evict_thread = std::thread::spawn(move || {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            evict_reg.evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| {
                Some("prov-77".into())
            })
        }))
    });
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("entered panicking shutdown");

    let (wait_done_tx, wait_done_rx) = std::sync::mpsc::channel();
    let wait_reg = registry.clone();
    let waiter = std::thread::spawn(move || {
        wait_reg.wait_for_hibernated_shutdown(77);
        let _ = wait_done_tx.send(());
    });
    release_tx.send(()).expect("release panic");

    assert!(evict_thread.join().expect("join evict").is_err());
    wait_done_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("waiter must unblock even when shutdown panics");
    waiter.join().expect("join waiter");
}

#[test]
fn wait_for_hibernated_shutdown_blocks_after_take_hibernated_or_unregister() {
    for (session_id, remove_via_unregister) in [(88, false), (89, true)] {
        let base = Instant::now();
        let registry =
            AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(10), 4));
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let entered_tx = std::sync::Mutex::new(Some(entered_tx));
        let release_rx = std::sync::Mutex::new(Some(release_rx));
        let blocking = Arc::new(ConfigurableResidentHandle::resident(true).with_on_shutdown(
            move || {
                if let Some(tx) = entered_tx.lock().expect("entered_tx").take() {
                    let _ = tx.send(());
                }
                if let Some(rx) = release_rx.lock().expect("release_rx").take() {
                    let _ = rx.recv_timeout(Duration::from_secs(5));
                }
            },
        ));
        register_at(&registry, 1, session_id, blocking, base);

        let evict_reg = registry.clone();
        let evict_thread = std::thread::spawn(move || {
            evict_reg.evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| {
                Some(format!("prov-{session_id}"))
            })
        });
        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("entered blocking shutdown");

        if remove_via_unregister {
            assert!(registry.unregister(session_id).is_none());
        } else {
            assert!(registry.take_hibernated(session_id).is_some());
        }
        assert!(!registry.is_hibernated(session_id));
        assert!(registry.store.pending_shutdowns.contains(session_id));

        let (wait_done_tx, wait_done_rx) = std::sync::mpsc::channel();
        let wait_reg = registry.clone();
        let waiter = std::thread::spawn(move || {
            wait_reg.wait_for_hibernated_shutdown(session_id);
            let _ = wait_done_tx.send(());
        });
        let returned_early = wait_done_rx
            .recv_timeout(Duration::from_millis(200))
            .is_ok();
        release_tx.send(()).expect("release shutdown");
        let evicted = evict_thread.join().expect("join evict");
        if !returned_early {
            wait_done_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("waiter must unblock after shutdown completes");
        }
        waiter.join().expect("join waiter");

        assert_eq!(evicted, vec![session_id]);
        assert!(!registry.store.pending_shutdowns.contains(session_id));
        assert!(
            !returned_early,
            "wait_for_hibernated_shutdown must still block after removing hibernated entry (unregister={remove_via_unregister})"
        );

        let (second_tx, second_rx) = std::sync::mpsc::channel();
        let second_reg = registry.clone();
        let second_waiter = std::thread::spawn(move || {
            second_reg.wait_for_hibernated_shutdown(session_id);
            let _ = second_tx.send(());
        });
        second_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("subsequent wait must return immediately after cleanup");
        second_waiter.join().expect("join second waiter");
    }
}
