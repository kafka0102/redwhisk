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
