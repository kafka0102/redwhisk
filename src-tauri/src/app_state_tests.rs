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

#[test]
fn terminate_project_runtime_stops_language_hosts_without_sessions_and_preserves_return() {
    let temp = tempfile::tempdir().expect("temp dir");
    let state = empty_state();
    let host_7 = state.code_language_hosts.register_fake_host_for_test(
        7,
        "/tmp/project-7",
        &temp.path().join("p7"),
    );
    let host_9 = state.code_language_hosts.register_fake_host_for_test(
        9,
        "/tmp/project-9",
        &temp.path().join("p9"),
    );

    let terminated = state.terminate_project_runtime(7);

    assert!(
        terminated.is_empty(),
        "仅开语言宿主无会话时，返回 session id 列表应保持为空"
    );
    assert!(!host_7.is_alive(), "项目 7 的语言宿主必须随项目运行时停止");
    assert_eq!(state.code_language_hosts.project_slot_count_for_test(7), 0);
    assert!(host_9.is_alive(), "其他项目的语言宿主应保持存活");
    assert_eq!(state.code_language_hosts.project_slot_count_for_test(9), 1);

    state.code_language_hosts.stop_project(9);
}

#[test]
fn cleanup_on_window_destroyed_stops_language_hosts_only_for_main_window() {
    let temp = tempfile::tempdir().expect("temp dir");
    let state = empty_state();
    let handle_a = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    let host_7 = state.code_language_hosts.register_fake_host_for_test(
        7,
        "/tmp/project-7",
        &temp.path().join("p7"),
    );
    let host_lsp_only = state.code_language_hosts.register_fake_host_for_test(
        13,
        "/tmp/project-13",
        &temp.path().join("p13"),
    );

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert!(host_7.is_alive(), "非主窗口销毁不得停止语言宿主");
    assert!(host_lsp_only.is_alive(), "非主窗口销毁不得停止纯 LSP 项目");
    assert_eq!(state.code_language_hosts.slot_count_for_test(), 2);

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");
    assert_eq!(
        terminated,
        vec![(7, 1)],
        "主窗口销毁返回契约仅计入存在会话的 (project_id, session_count)"
    );
    assert_eq!(handle_a.shutdown_count(), 1);
    assert!(!host_7.is_alive(), "主窗口销毁应停止有会话项目的语言宿主");
    assert!(
        !host_lsp_only.is_alive(),
        "主窗口销毁应停止无会话的纯 LSP 项目语言宿主"
    );
    assert_eq!(state.code_language_hosts.slot_count_for_test(), 0);
}

#[test]
fn terminate_all_project_runtimes_stops_lsp_only_projects_and_preserves_return() {
    let temp = tempfile::tempdir().expect("temp dir");
    let state = empty_state();
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(11, 7, true);
    let host_lsp_only = state.code_language_hosts.register_fake_host_for_test(
        13,
        "/tmp/project-13",
        &temp.path().join("p13"),
    );

    let terminated = state.terminate_all_project_runtimes();

    assert_eq!(terminated, vec![7]);
    assert!(!host_lsp_only.is_alive());
    assert_eq!(state.code_language_hosts.slot_count_for_test(), 0);
}

#[test]
fn cleanup_on_window_destroyed_clears_project_terminals_only_for_main_window() {
    let state = empty_state();
    let handle_a = Arc::new(RecordingStubHandle::new());
    state
        .agent_sessions
        .register(7, 11, Arc::clone(&handle_a) as Arc<dyn AgentSessionHandle>);
    let t_active = state
        .project_terminals
        .register_for_test_session(7, 1, true);
    let t_inactive = state
        .project_terminals
        .register_for_test_session(9, -1, false);

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert_eq!(state.project_terminals.session_count(), 2);
    assert!(state.project_terminals.contains_session(t_active));
    assert!(state.project_terminals.contains_session(t_inactive));

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");
    assert_eq!(
        terminated,
        vec![(7, 1)],
        "清理 project_terminals 时必须保持原 (project_id, session_count) 返回契约"
    );
    assert_eq!(state.project_terminals.session_count(), 0);
    assert!(!state.project_terminals.contains_session(t_active));
    assert!(!state.project_terminals.contains_session(t_inactive));
}

#[test]
fn cleanup_on_window_destroyed_preserves_runtimes_while_recreating_main_window() {
    let temp = tempfile::tempdir().expect("temp dir");
    let state = empty_state();
    let script_cancel = state.workflow_runtime.register_script_cancel(1, "node-a");
    let agent_handle = Arc::new(RecordingStubHandle::new());
    state.agent_sessions.register(
        7,
        11,
        Arc::clone(&agent_handle) as Arc<dyn AgentSessionHandle>,
    );
    state
        .pty_sessions
        .insert_capturing_session_for_project_for_test(31, 9, true);
    let terminal_id = state
        .project_terminals
        .register_for_test_session(7, 1, true);
    let host = state.code_language_hosts.register_fake_host_for_test(
        7,
        "/tmp/project-7",
        &temp.path().join("p7"),
    );

    assert!(state.webview_recovery.begin_main_window_recreate());
    assert!(!state.should_cleanup_runtimes_on_window_destroyed("main"));
    assert!(state.should_prevent_exit_on_exit_requested(None));
    assert!(!state.should_prevent_exit_on_exit_requested(Some(0)));

    let terminated = state.cleanup_runtimes_on_window_destroyed("main");
    assert!(terminated.is_empty());
    assert!(!script_cancel.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(agent_handle.shutdown_count(), 0);
    assert!(state.agent_sessions.contains(11));
    assert!(state.project_terminals.contains_session(terminal_id));
    assert!(host.is_alive());

    state.webview_recovery.finish_main_window_recreate();
    assert!(state.should_cleanup_runtimes_on_window_destroyed("main"));
    assert!(!state.should_prevent_exit_on_exit_requested(None));
}

#[test]
fn cleanup_on_window_destroyed_releases_app_nap_guard_only_for_real_main_close() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::app_nap_guard::{AppNapBackend, AppNapGuard};

    struct CountingBackend {
        begins: AtomicUsize,
        ends: AtomicUsize,
    }

    impl AppNapBackend for CountingBackend {
        fn begin_activity(&self, _reason: &str) -> Option<Box<dyn Send + 'static>> {
            self.begins.fetch_add(1, Ordering::SeqCst);
            Some(Box::new(()))
        }

        fn end_activity(&self, _token: Box<dyn Send + 'static>) {
            self.ends.fetch_add(1, Ordering::SeqCst);
        }
    }

    let backend = Arc::new(CountingBackend {
        begins: AtomicUsize::new(0),
        ends: AtomicUsize::new(0),
    });
    let mut state = empty_state();
    state.app_nap_guard = AppNapGuard::with_backend(Arc::clone(&backend) as Arc<dyn AppNapBackend>);
    assert!(state.app_nap_guard.set_active(true));

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert!(state.app_nap_guard.is_active());
    assert_eq!(backend.ends.load(Ordering::SeqCst), 0);

    assert!(state.webview_recovery.begin_main_window_recreate());
    assert!(state
        .cleanup_runtimes_on_window_destroyed("main")
        .is_empty());
    assert!(state.app_nap_guard.is_active());
    assert_eq!(backend.ends.load(Ordering::SeqCst), 0);

    state.webview_recovery.finish_main_window_recreate();
    assert!(state
        .cleanup_runtimes_on_window_destroyed("main")
        .is_empty());
    assert!(!state.app_nap_guard.is_active());
    assert_eq!(backend.ends.load(Ordering::SeqCst), 1);
}

#[test]
fn cleanup_on_window_destroyed_resets_attention_hub_only_for_real_main_close() {
    use crate::types::attention::{
        AttentionItem, AttentionItemKind, AttentionScopeKind, AttentionSnapshot, AttentionUrgency,
        SyncAttentionSnapshotInput,
    };

    let state = empty_state();
    let item = AttentionItem {
        session_id: 42,
        project_id: 1,
        project_name: "RedWhisk".into(),
        title: "Approval needed".into(),
        kind: AttentionItemKind::PermissionRequested,
        urgency: AttentionUrgency::Urgent,
        summary: "Waiting".into(),
        updated_at: 100,
        is_synthetic_workflow: false,
    };
    let (synced, changed) = state
        .attention_hub
        .validate_and_sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(1),
            badge_count: 1,
            items: vec![item.clone()],
            global_badge_count: 1,
            global_items: vec![item],
        })
        .expect("sync attention hub");
    assert!(changed);
    assert_eq!(synced.revision, 1);

    assert!(state
        .cleanup_runtimes_on_window_destroyed("session-monitor")
        .is_empty());
    assert_eq!(
        state
            .attention_hub
            .get_snapshot()
            .expect("snapshot")
            .revision,
        1
    );

    assert!(state.webview_recovery.begin_main_window_recreate());
    assert!(state
        .cleanup_runtimes_on_window_destroyed("main")
        .is_empty());
    assert_eq!(
        state
            .attention_hub
            .get_snapshot()
            .expect("snapshot")
            .revision,
        1
    );

    state.webview_recovery.finish_main_window_recreate();
    assert!(state
        .cleanup_runtimes_on_window_destroyed("main")
        .is_empty());
    assert_eq!(
        state.attention_hub.get_snapshot().expect("snapshot"),
        AttentionSnapshot::default()
    );
}
