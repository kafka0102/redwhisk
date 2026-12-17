use super::{
    cleanup_runtimes_on_app_exit, ensure_resizable_window_with, AppState, MAIN_WINDOW_LABEL,
};
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::local_data_service::LocalDataService;
use std::sync::atomic::Ordering;
use std::sync::Arc;

#[test]
fn tauri_conf_main_window_is_resizable_with_expected_bounds() {
    let conf: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tauri.conf.json"
    )))
    .expect("parse tauri.conf.json");

    let main_window = conf
        .get("app")
        .and_then(|app| app.get("windows"))
        .and_then(|windows| windows.as_array())
        .and_then(|windows| windows.first())
        .expect("app.windows[0]");

    assert_eq!(
        main_window.get("resizable").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window.get("decorations").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window.get("width").and_then(|v| v.as_u64()),
        Some(1200)
    );
    assert_eq!(
        main_window.get("height").and_then(|v| v.as_u64()),
        Some(780)
    );
    assert_eq!(
        main_window.get("minWidth").and_then(|v| v.as_u64()),
        Some(840)
    );
    assert_eq!(
        main_window.get("minHeight").and_then(|v| v.as_u64()),
        Some(560)
    );
    assert_eq!(
        main_window.get("titleBarStyle").and_then(|v| v.as_str()),
        Some("Overlay")
    );
    assert_eq!(
        main_window.get("hiddenTitle").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window
            .get("trafficLightPosition")
            .and_then(|pos| pos.get("x"))
            .and_then(|v| v.as_u64()),
        Some(16)
    );
    assert_eq!(
        main_window
            .get("trafficLightPosition")
            .and_then(|pos| pos.get("y"))
            .and_then(|v| v.as_u64()),
        Some(22)
    );
}

#[test]
fn ensure_resizable_window_with_targets_main_label_and_propagates_outcome() {
    let mut observed_label = String::new();
    let applied = ensure_resizable_window_with(MAIN_WINDOW_LABEL, |label| {
        observed_label = label.to_string();
        true
    });
    assert!(applied);
    assert_eq!(observed_label, "main");

    let missing = ensure_resizable_window_with(MAIN_WINDOW_LABEL, |_| false);
    assert!(!missing);
}

#[test]
fn cleanup_runtimes_on_app_exit_stops_sessions_workflows_and_lsp_only_hosts() {
    let temp = tempfile::tempdir().expect("temp dir");
    let state = AppState::new(LocalDataService::new());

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

    let terminated = cleanup_runtimes_on_app_exit(&state);

    assert_eq!(terminated, vec![7, 9]);
    assert!(script_cancel.load(Ordering::Acquire));
    assert_eq!(agent_handle.shutdown_count(), 1);
    assert!(!state.agent_sessions.contains(11));
    assert!(!host_7.is_alive());
    assert!(!host_lsp_only.is_alive());
    assert_eq!(state.code_language_hosts.slot_count_for_test(), 0);
}
