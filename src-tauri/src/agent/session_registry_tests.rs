use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::*;
use crate::agent::session_registry::test_support::RecordingStubHandle;

#[test]
fn empty_registry_returns_none_and_does_not_contain() {
    let registry = AgentSessionRegistry::new();
    assert!(!registry.contains(1));
    assert!(registry.get(1).is_none());
    assert!(registry.unregister(1).is_none());
}

#[test]
fn register_then_get_and_unregister() {
    let registry = AgentSessionRegistry::new();
    let handle: Arc<dyn AgentSessionHandle> = Arc::new(RecordingStubHandle::new());
    registry.register(0, 7, Arc::clone(&handle));
    assert!(registry.contains(7));
    assert!(registry.get(7).is_some());
    assert!(registry.unregister(7).is_some());
    assert!(!registry.contains(7));
}

#[test]
fn clone_shares_underlying_state() {
    let registry = AgentSessionRegistry::new();
    let cloned = registry.clone();
    assert_eq!(registry.contains(99), cloned.contains(99));
    assert!(registry.get(99).is_none());
    assert!(cloned.get(99).is_none());
}

#[test]
fn mark_starting_makes_contains_true_without_real_handle() {
    let registry = AgentSessionRegistry::new();
    assert!(!registry.contains(7));
    registry.mark_starting(7);
    assert!(registry.contains(7));
    assert!(registry.get(7).is_none());
}

#[test]
fn register_clears_starting_marker() {
    let registry = AgentSessionRegistry::new();
    registry.mark_starting(7);
    let handle: Arc<dyn AgentSessionHandle> = Arc::new(RecordingStubHandle::new());
    registry.register(0, 7, Arc::clone(&handle));
    assert!(registry.contains(7));
    assert!(registry.get(7).is_some());
    assert!(registry.unregister(7).is_some());
    assert!(!registry.contains(7));
}

#[test]
fn unmark_starting_restores_contains_to_false() {
    let registry = AgentSessionRegistry::new();
    registry.mark_starting(7);
    assert!(registry.contains(7));
    registry.unmark_starting(7);
    assert!(!registry.contains(7));
}

#[test]
fn unregister_also_clears_starting_marker() {
    let registry = AgentSessionRegistry::new();
    registry.mark_starting(7);
    assert!(registry.unregister(7).is_none());
    assert!(!registry.contains(7));
}

#[test]
fn session_ids_excludes_starting_only_sessions() {
    let registry = AgentSessionRegistry::new();
    registry.mark_starting(7);
    registry.register(0, 9, Arc::new(RecordingStubHandle::new()));
    let ids = registry.session_ids();
    assert!(ids.contains(&9));
    assert!(!ids.contains(&7));
}

#[test]
fn clone_shares_starting_state() {
    let registry = AgentSessionRegistry::new();
    let cloned = registry.clone();
    registry.mark_starting(7);
    assert!(cloned.contains(7));
    cloned.unmark_starting(7);
    assert!(!registry.contains(7));
}

#[test]
fn shutdown_project_closes_only_target_project_handles() {
    let registry = AgentSessionRegistry::new();
    let target_a = Arc::new(RecordingStubHandle::new());
    let target_b = Arc::new(RecordingStubHandle::new());
    let other = Arc::new(RecordingStubHandle::new());
    registry.register(7, 11, Arc::clone(&target_a) as Arc<dyn AgentSessionHandle>);
    registry.register(7, 22, Arc::clone(&target_b) as Arc<dyn AgentSessionHandle>);
    registry.register(9, 33, Arc::clone(&other) as Arc<dyn AgentSessionHandle>);

    let closed = registry.shutdown_project(7);
    assert_eq!(closed, vec![11, 22]);
    assert_eq!(target_a.shutdown_count(), 1);
    assert_eq!(target_b.shutdown_count(), 1);
    assert_eq!(other.shutdown_count(), 0);
    assert!(!registry.contains(11));
    assert!(!registry.contains(22));
    assert!(registry.contains(33));
    assert!(registry.get(33).is_some());
}

#[test]
fn shutdown_project_without_handles_is_noop() {
    let registry = AgentSessionRegistry::new();
    registry.register(7, 11, Arc::new(RecordingStubHandle::new()));
    assert!(registry.shutdown_project(404).is_empty());
    assert!(registry.shutdown_project(404).is_empty());
    assert!(registry.contains(11));
}

#[test]
fn registered_project_ids_lists_each_project_once() {
    let registry = AgentSessionRegistry::new();
    assert!(registry.registered_project_ids().is_empty());
    registry.register(7, 11, Arc::new(RecordingStubHandle::new()));
    registry.register(7, 22, Arc::new(RecordingStubHandle::new()));
    registry.register(9, 33, Arc::new(RecordingStubHandle::new()));
    assert_eq!(registry.registered_project_ids(), vec![7, 9]);
}

#[test]
fn register_returns_replaced_handle_without_holding_sessions_lock() {
    let registry = AgentSessionRegistry::new();
    let new_handle: Arc<dyn AgentSessionHandle> = Arc::new(RecordingStubHandle::new());
    let saw_new = Arc::new(AtomicBool::new(false));
    let reg_probe = registry.clone();
    let expected_new = Arc::clone(&new_handle);
    let saw_new_probe = Arc::clone(&saw_new);
    let old_handle = Arc::new(RecordingStubHandle::with_on_shutdown(move || {
        if let Some(current) = reg_probe.get(7) {
            saw_new_probe.store(Arc::ptr_eq(&current, &expected_new), Ordering::Release);
        }
    }));
    registry.register(1, 7, Arc::clone(&old_handle) as Arc<dyn AgentSessionHandle>);
    let replaced = registry
        .register(1, 7, Arc::clone(&new_handle))
        .expect("replacing distinct handle should return old handle");
    let old_dyn: Arc<dyn AgentSessionHandle> =
        Arc::clone(&old_handle) as Arc<dyn AgentSessionHandle>;
    assert!(Arc::ptr_eq(&replaced, &old_dyn));
    replaced.shutdown();
    assert_eq!(old_handle.shutdown_count(), 1);
    assert!(saw_new.load(Ordering::Acquire));
}

#[test]
fn register_same_arc_returns_none_without_replacing_handle() {
    let registry = AgentSessionRegistry::new();
    let handle: Arc<dyn AgentSessionHandle> = Arc::new(RecordingStubHandle::new());
    registry.register(1, 7, Arc::clone(&handle));
    assert!(registry.register(1, 7, Arc::clone(&handle)).is_none());
    assert!(registry
        .get(7)
        .is_some_and(|current| Arc::ptr_eq(&current, &handle)));
}
