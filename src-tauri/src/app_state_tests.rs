use super::AppState;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::features::agent_session::TuiHookSocketIdentity;
use crate::local_data_service::LocalDataService;
use std::sync::Arc;

fn empty_state() -> AppState {
    AppState::new(LocalDataService::new())
}

#[test]
fn terminate_project_runtime_terminates_only_target_project_sessions() {
    let state = empty_state();
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(11, 7, true);
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(22, 9, true);

    assert_eq!(state.terminate_project_runtime(7), vec![11]);
    assert_eq!(state.terminate_project_runtime(9), vec![22]);
}

#[test]
fn terminate_all_project_runtimes_covers_every_project_with_sessions() {
    let state = empty_state();
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(11, 7, true);
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(22, 7, true);
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(33, 9, true);

    assert_eq!(state.terminate_all_project_runtimes(), vec![7, 9]);
}

#[test]
fn terminate_all_project_runtimes_without_sessions_is_noop() {
    let state = empty_state();
    assert!(state.terminate_all_project_runtimes().is_empty());
}

#[test]
fn terminate_project_runtime_closes_structured_sessions_of_target_project() {
    let state = empty_state();
    let target = Arc::new(RecordingStubHandle::new());
    let other = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&target) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&other) as Arc<dyn AgentSessionHandle>);

    let terminated = state.terminate_project_runtime(7);

    assert_eq!(terminated, vec![11]);
    assert_eq!(target.shutdown_count(), 1);
    assert!(!state.agent_sessions.contains(11));
    assert_eq!(other.shutdown_count(), 0);
    assert!(state.agent_sessions.contains(22));
}

#[test]
fn terminate_project_runtime_closes_both_pty_and_structured_sessions() {
    let state = empty_state();
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(11, 7, true);
    let handle = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 44, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

    let terminated = state.terminate_project_runtime(7);

    assert_eq!(terminated, vec![11, 44]);
    assert_eq!(handle.shutdown_count(), 1);
}

#[test]
fn terminate_all_project_runtimes_covers_structured_only_projects() {
    let state = empty_state();
    let a = Arc::new(RecordingStubHandle::new());
    let b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&b) as Arc<dyn AgentSessionHandle>);

    assert_eq!(state.terminate_all_project_runtimes(), vec![7, 9]);
    assert_eq!(a.shutdown_count(), 1);
    assert_eq!(b.shutdown_count(), 1);
}

#[test]
fn cleanup_on_window_destroyed_ignores_non_main_window() {
    let state = empty_state();
    let handle_a = Arc::new(RecordingStubHandle::new());
    let handle_b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&handle_b) as Arc<dyn AgentSessionHandle>);

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert!(state
        .cleanup_runtimes_on_window_destroyed("other-window")
        .is_empty());
    assert_eq!(handle_a.shutdown_count(), 0);
    assert_eq!(handle_b.shutdown_count(), 0);
}

#[test]
fn cleanup_on_window_destroyed_terminates_all_projects_for_main_window() {
    let state = empty_state();
    let handle_a = Arc::new(RecordingStubHandle::new());
    let handle_b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&handle_b) as Arc<dyn AgentSessionHandle>);

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");

    assert_eq!(terminated, vec![(7, 1), (9, 1)]);
    assert_eq!(handle_a.shutdown_count(), 1);
    assert_eq!(handle_b.shutdown_count(), 1);
}

#[test]
fn tui_hook_socket_identity_defaults_to_none_and_updates() {
    let state = empty_state();
    assert_eq!(state.tui_hook_socket_identity(), None);

    let first = TuiHookSocketIdentity { dev: 1, ino: 42 };
    state.set_tui_hook_socket_identity(Some(first));
    assert_eq!(state.tui_hook_socket_identity(), Some(first));

    let second = TuiHookSocketIdentity { dev: 2, ino: 99 };
    state.set_tui_hook_socket_identity(Some(second));
    assert_eq!(state.tui_hook_socket_identity(), Some(second));

    state.set_tui_hook_socket_identity(None);
    assert_eq!(state.tui_hook_socket_identity(), None);
}

#[test]
fn app_state_tests_single_window_cleanup_ignores_non_main_and_cleans_main() {
    let state = empty_state();
    let handle_a = Arc::new(RecordingStubHandle::new());
    let handle_b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&handle_b) as Arc<dyn AgentSessionHandle>);

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert_eq!(handle_a.shutdown_count(), 0);
    assert_eq!(handle_b.shutdown_count(), 0);

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");
    assert_eq!(terminated, vec![(7, 1), (9, 1)]);
    assert_eq!(handle_a.shutdown_count(), 1);
    assert_eq!(handle_b.shutdown_count(), 1);
}
