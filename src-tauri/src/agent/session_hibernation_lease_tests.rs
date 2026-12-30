use std::sync::Arc;
use std::time::{Duration, Instant};

use super::session_hibernation_tests::{register_at, ConfigurableResidentHandle};
use super::*;
use crate::agent::session_hibernation::{
    select_eviction_candidates, EvictionCandidate, EvictionReason, SelectedEviction,
    SessionHibernationConfig,
};

fn config_with_cooldown(
    idle_ttl: Duration,
    max_resident_sessions: usize,
    min_idle_before_overflow: Duration,
) -> SessionHibernationConfig {
    SessionHibernationConfig {
        idle_ttl,
        max_resident_sessions,
        min_idle_before_overflow,
        sweep_interval: Duration::from_secs(30),
    }
}

#[test]
fn overflow_respects_min_idle_cooldown_while_ttl_remains_independent() {
    let base = Instant::now();
    let cfg = config_with_cooldown(Duration::from_secs(120), 1, Duration::from_secs(60));
    let candidates = vec![
        EvictionCandidate {
            session_id: 1,
            last_active_at: base,
        },
        EvictionCandidate {
            session_id: 2,
            last_active_at: base + Duration::from_millis(1),
        },
        EvictionCandidate {
            session_id: 3,
            last_active_at: base + Duration::from_secs(55),
        },
    ];

    // session 1 idle = 60s (eligible for overflow), session 2 idle = 59.999s (protected), session 3 idle = 5s (protected).
    let selected = select_eviction_candidates(&candidates, 4, base + Duration::from_secs(60), cfg);
    assert_eq!(
        selected,
        vec![SelectedEviction {
            session_id: 1,
            reason: EvictionReason::Overflow,
        }]
    );

    // None reached cooldown -> zero overflow evictions even though resident_count > max.
    let none = select_eviction_candidates(&candidates[1..], 4, base + Duration::from_secs(60), cfg);
    assert!(none.is_empty());

    // TTL bypasses min_idle_before_overflow even when cooldown > idle_ttl.
    let ttl_cfg = config_with_cooldown(Duration::from_secs(30), 10, Duration::from_secs(90));
    let ttl_selected = select_eviction_candidates(
        &[EvictionCandidate {
            session_id: 9,
            last_active_at: base,
        }],
        1,
        base + Duration::from_secs(30),
        ttl_cfg,
    );
    assert_eq!(
        ttl_selected,
        vec![SelectedEviction {
            session_id: 9,
            reason: EvictionReason::Ttl,
        }]
    );
}

#[test]
fn checkout_lease_blocks_ttl_and_overflow_until_last_drop_and_refreshes_activity() {
    let base = Instant::now();
    let cfg = config_with_cooldown(Duration::from_secs(10), 0, Duration::ZERO);
    let registry = AgentSessionRegistry::with_hibernation_config(cfg);
    let handle = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&registry, 1, 10, Arc::clone(&handle), base);

    let lease_a = registry.checkout(10).expect("lease a");
    let lease_b = registry.checkout(10).expect("lease b");
    // Even far past TTL with max_resident_sessions=0, pinned session must not be evicted.
    let evicted = registry
        .evict_idle_and_overflow_at(base + Duration::from_secs(300), |_| Some("prov-10".into()));
    assert!(evicted.is_empty());
    assert_eq!(handle.shutdown_count(), 0);
    assert!(!registry.is_hibernated(10));

    // Dropping one of two nested leases still keeps the session pinned.
    drop(lease_a);
    let evicted_mid = registry
        .evict_idle_and_overflow_at(base + Duration::from_secs(300), |_| Some("prov-10".into()));
    assert!(evicted_mid.is_empty());
    assert_eq!(handle.shutdown_count(), 0);

    // Dropping the last lease releases the pin and enables overflow eviction again.
    drop(lease_b);
    let evicted_after_drop = registry
        .evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(1), |_| {
            Some("prov-10".into())
        });
    assert_eq!(evicted_after_drop, vec![10]);
    assert_eq!(handle.shutdown_count(), 1);

    // Dropping the last lease specifically refreshes last_active_at to Instant::now().
    let ttl_only_registry = AgentSessionRegistry::with_hibernation_config(config_with_cooldown(
        Duration::from_secs(10),
        10,
        Duration::from_secs(10),
    ));
    let ttl_handle = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&ttl_only_registry, 1, 11, Arc::clone(&ttl_handle), base);
    let ttl_lease = ttl_only_registry.checkout(11).expect("ttl lease");
    let before_drop = Instant::now();
    ttl_only_registry.touch_activity_at(11, before_drop - Duration::from_secs(20));
    drop(ttl_lease);
    let evicted_immediately = ttl_only_registry
        .evict_idle_and_overflow_at(before_drop + Duration::from_secs(5), |_| {
            Some("prov-11".into())
        });
    assert!(evicted_immediately.is_empty());
    let evicted_after_ttl = ttl_only_registry
        .evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(15), |_| {
            Some("prov-11".into())
        });
    assert_eq!(evicted_after_ttl, vec![11]);
    assert_eq!(ttl_handle.shutdown_count(), 1);
}

#[test]
fn evict_recheck_aborts_when_session_is_pinned_or_checked_out_during_idle_check() {
    for use_checkout in [false, true] {
        let base = Instant::now();
        let cfg = config_with_cooldown(Duration::from_secs(10), 4, Duration::ZERO);
        let registry = AgentSessionRegistry::with_hibernation_config(cfg);
        let reg_probe = registry.clone();
        let held_pin = std::sync::Mutex::new(None::<SessionPinGuard>);
        let held_lease = std::sync::Mutex::new(None::<SessionLease>);
        let held_pin_ref = Arc::new(held_pin);
        let held_lease_ref = Arc::new(held_lease);
        let pin_clone = Arc::clone(&held_pin_ref);
        let lease_clone = Arc::clone(&held_lease_ref);

        let handle = Arc::new(
            ConfigurableResidentHandle::resident(true).with_on_idle_check(move |call| {
                if call == 2 {
                    if use_checkout {
                        *lease_clone.lock().expect("lease") = reg_probe.checkout(20);
                    } else {
                        *pin_clone.lock().expect("pin") = Some(reg_probe.pin(20));
                    }
                }
                Some(true)
            }),
        );
        register_at(&registry, 1, 20, Arc::clone(&handle), base);
        let evicted = registry
            .evict_idle_and_overflow_at(base + Duration::from_secs(20), |_| Some("prov-20".into()));
        assert!(evicted.is_empty(), "use_checkout={use_checkout}");
        assert_eq!(handle.shutdown_count(), 0);
        assert!(!registry.is_hibernated(20));
        drop(held_pin_ref.lock().expect("pin").take());
        drop(held_lease_ref.lock().expect("lease").take());
    }
}

#[test]
fn pin_before_register_blocks_zero_ttl_eviction() {
    let base = Instant::now();
    let cfg = config_with_cooldown(Duration::ZERO, 0, Duration::ZERO);
    let registry = AgentSessionRegistry::with_hibernation_config(cfg);
    let guard = registry.pin(30);
    let handle = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&registry, 1, 30, Arc::clone(&handle), base);

    let evicted = registry
        .evict_idle_and_overflow_at(base + Duration::from_secs(1), |_| Some("prov-30".into()));
    assert!(evicted.is_empty());
    assert_eq!(handle.shutdown_count(), 0);
    assert!(registry.get(30).is_some());

    drop(guard);
    let evicted_after = registry
        .evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(1), |_| {
            Some("prov-30".into())
        });
    assert_eq!(evicted_after, vec![30]);
    assert_eq!(handle.shutdown_count(), 1);
}

#[test]
fn take_dead_handle_for_recovery_requires_matching_instance() {
    let registry = AgentSessionRegistry::new();
    let dead: Arc<dyn AgentSessionHandle> = Arc::new(ConfigurableResidentHandle::resident(true));
    let live: Arc<dyn AgentSessionHandle> = Arc::new(ConfigurableResidentHandle::resident(true));
    registry.register(1, 40, Arc::clone(&live));

    // Mismatched instance leaves live handle untouched and does not mark starting.
    assert!(registry.take_dead_handle_for_recovery(40, &dead).is_none());
    assert!(!registry.is_starting(40));
    assert!(registry.get(40).is_some_and(|cur| Arc::ptr_eq(&cur, &live)));

    // Matching instance removes handle from sessions and marks starting (contains stays true).
    let removed = registry
        .take_dead_handle_for_recovery(40, &live)
        .expect("matching dead handle removed");
    assert!(Arc::ptr_eq(&removed, &live));
    assert!(registry.get(40).is_none());
    assert!(registry.is_starting(40));
    assert!(registry.contains(40));
}

#[test]
fn eviction_reason_strings_match_log_contract() {
    assert_eq!(EvictionReason::Ttl.as_str(), "ttl");
    assert_eq!(EvictionReason::Overflow.as_str(), "overflow");
}
