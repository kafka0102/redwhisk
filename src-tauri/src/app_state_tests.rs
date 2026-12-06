use super::AppState;
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::features::agent_session::TuiHookSocketIdentity;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandErrorCode;
use crate::types::window_mode::WindowMode;
use std::sync::Arc;

fn empty_state() -> AppState {
    AppState::new(LocalDataService::new())
}

#[test]
fn records_and_finds_project_window() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());

    assert_eq!(
        state.find_project_window(7).as_deref(),
        Some("main"),
        "project should map to recorded window"
    );
    assert_eq!(
        state.find_window_project("main"),
        Some(7),
        "window should reverse-map to recorded project"
    );
}

#[test]
fn recording_again_overwrites_previous_window() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());
    state.record_project_window(7, "project-7".to_string());

    assert_eq!(
        state.find_project_window(7).as_deref(),
        Some("project-7"),
        "moving project to another window should update mapping"
    );
    assert_eq!(state.find_window_project("main"), None);
    assert_eq!(state.find_window_project("project-7"), Some(7));
}

#[test]
fn recording_project_clears_other_projects_on_same_window() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());
    state.record_project_window(9, "main".to_string());

    assert!(
        state.find_project_window(7).is_none(),
        "old project should be cleared when window switches"
    );
    assert_eq!(
        state.find_project_window(9).as_deref(),
        Some("main"),
        "new project should be recorded on main"
    );
    assert_eq!(state.find_window_project("main"), Some(9));
}

#[test]
fn record_project_window_reports_displaced_project() {
    let state = empty_state();

    assert!(
        state
            .record_project_window(7, "main".to_string())
            .is_empty(),
        "first registration displaces no project"
    );
    assert_eq!(
        state.record_project_window(9, "main".to_string()),
        vec![7],
        "switching project on same window reports displaced project"
    );
    assert!(
        state
            .record_project_window(9, "main".to_string())
            .is_empty(),
        "re-recording same project displaces nothing"
    );
}

#[test]
fn recording_project_on_one_window_does_not_displace_project_on_another_window() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());

    assert!(
        state
            .record_project_window(9, "project-9".to_string())
            .is_empty(),
        "different window should not displace main window project"
    );
    assert_eq!(
        state.find_project_window(7).as_deref(),
        Some("main"),
        "project on another window stays mapped"
    );
}

#[test]
fn take_projects_for_window_returns_owned_and_leaves_other_windows() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());
    state.record_project_window(9, "project-9".to_string());

    let orphaned = state.take_projects_for_window("main");

    assert_eq!(orphaned, vec![7]);
    assert!(state.find_project_window(7).is_none());
    assert_eq!(state.find_project_window(9).as_deref(), Some("project-9"));
}

#[test]
fn take_projects_for_window_without_projects_is_empty() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());

    assert!(state.take_projects_for_window("empty-window").is_empty());
    assert_eq!(state.find_project_window(7).as_deref(), Some("main"));
}

#[test]
fn forget_project_window_is_scoped() {
    let state = empty_state();
    state.record_project_window(7, "main".to_string());
    state.record_project_window(9, "project-9".to_string());

    state.forget_project_window(7);

    assert!(state.find_project_window(7).is_none());
    assert_eq!(state.find_project_window(9).as_deref(), Some("project-9"));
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
fn app_state_defaults_running_window_mode_to_single() {
    let state = empty_state();
    assert_eq!(state.running_window_mode(), WindowMode::Single);
}

#[test]
fn verify_window_project_scope_allows_matching_window_in_multi_mode() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Multi);
    state.record_project_window(7, "main".to_string());

    assert_eq!(state.running_window_mode(), WindowMode::Multi);
    state
        .verify_window_project_scope("main", 7)
        .expect("matching window binding must be allowed in multi mode");
}

#[test]
fn verify_window_project_scope_rejects_mismatch_in_multi_and_allows_in_single() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Multi);
    state.record_project_window(7, "main".to_string());

    let err = state
        .verify_window_project_scope("main", 9)
        .expect_err("multi mode must reject mismatched project window scope");
    assert_eq!(err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("projectWindowScopeMismatch"));

    state.set_running_window_mode_on_startup(WindowMode::Single);
    state
        .verify_window_project_scope("main", 9)
        .expect("single mode must allow cross-project save");
}

#[test]
fn verify_window_project_scope_rejects_unbound_window_in_multi_mode() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Multi);
    state.record_project_window(7, "main".to_string());

    let err = state
        .verify_window_project_scope("project-9", 7)
        .expect_err("unbound window must be rejected in multi mode");
    assert_eq!(err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("projectWindowScopeMismatch"));
}

#[test]
fn cleanup_on_window_destroyed_in_single_mode_ignores_non_main_window() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Single);
    state.record_project_window(7, "main".to_string());
    state.record_project_window(9, "project-9".to_string());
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
        .cleanup_runtimes_on_window_destroyed("project-9")
        .is_empty());
    assert_eq!(handle_a.shutdown_count(), 0);
    assert_eq!(handle_b.shutdown_count(), 0);
}

#[test]
fn cleanup_on_window_destroyed_in_single_mode_terminates_all_projects_for_main_window() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Single);
    state.record_project_window(7, "main".to_string());
    let handle_a = Arc::new(RecordingStubHandle::new());
    let handle_b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&handle_b) as Arc<dyn AgentSessionHandle>);

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");

    assert_eq!(
        terminated.iter().map(|(id, _)| *id).collect::<Vec<_>>(),
        vec![7, 9]
    );
    assert_eq!(handle_a.shutdown_count(), 1);
    assert_eq!(handle_b.shutdown_count(), 1);
    assert!(state.find_project_window(7).is_none());
}

#[test]
fn cleanup_on_window_destroyed_in_multi_mode_terminates_only_owned_projects() {
    let state = empty_state();
    state.set_running_window_mode_on_startup(WindowMode::Multi);
    state.record_project_window(7, "main".to_string());
    state.record_project_window(9, "project-9".to_string());
    let handle_a = Arc::new(RecordingStubHandle::new());
    let handle_b = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    state
        .agent_sessions
        .register(9, 22, Arc::clone(&handle_b) as Arc<dyn AgentSessionHandle>);

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");

    assert_eq!(terminated, vec![(7, 1)]);
    assert_eq!(handle_a.shutdown_count(), 1);
    assert_eq!(handle_b.shutdown_count(), 0);
    assert!(state.find_project_window(7).is_none());
    assert_eq!(state.find_project_window(9).as_deref(), Some("project-9"));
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
