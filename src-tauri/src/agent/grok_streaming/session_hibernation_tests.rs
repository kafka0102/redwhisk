use std::sync::mpsc;

use serde_json::json;
use tempfile::tempdir;

use super::session_test_support::{grok_session_config, write_fake_grok};
use super::GrokSessionHandle;
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};
use crate::types::agent_session_stream::AgentModel;

#[test]
fn grok_reports_resident_and_isolates_busy_conditions_and_snapshot_fallback() {
    let temp = tempdir().expect("tempdir");
    let (script, _) = write_fake_grok(temp.path(), "grok-hib.log", false);
    let handle =
        GrokSessionHandle::start(grok_session_config(&script, temp.path(), None)).expect("start");
    let iface: &dyn AgentSessionHandle = &handle;

    assert!(iface.has_resident_process());
    assert!(iface.is_alive());
    assert!(iface.is_idle_for_hibernation());

    // 1. mapper.is_turn_active()
    handle
        .state
        .lock()
        .expect("state")
        .mapper
        .begin_turn("turn-1".into());
    assert!(!iface.is_idle_for_hibernation());
    let _ = handle
        .state
        .lock()
        .expect("state")
        .mapper
        .on_prompt_result(&json!({ "stopReason": "end_turn" }));
    assert!(iface.is_idle_for_hibernation());

    // 2. permissions non-empty
    let (tx, _rx) = mpsc::channel();
    assert_eq!(iface.pending_permission_count(), 0);
    handle
        .permissions
        .insert_pending_for_test("perm-1".into(), tx);
    assert_eq!(iface.pending_permission_count(), 1);
    assert!(!iface.is_idle_for_hibernation());
    handle.permissions.clear_pending_for_test();
    assert_eq!(iface.pending_permission_count(), 0);
    assert!(iface.is_idle_for_hibernation());

    // Snapshot fallback to config.model when no available model is marked default
    assert_eq!(
        iface.hibernation_snapshot(),
        HibernatedRuntimeSnapshot {
            mode_id: Some("full-access".into()),
            model: Some("grok-4.7-build".into()),
            effort: None,
            last_known_cwd: None,
        }
    );

    // Snapshot prefers active default model in available_models
    handle.state.lock().expect("state").available_models = vec![
        AgentModel {
            model_id: "grok-4".into(),
            wire_model: None,
            display_name: None,
            is_default: Some(false),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
        AgentModel {
            model_id: "grok-4-fast".into(),
            wire_model: None,
            display_name: None,
            is_default: Some(true),
            default_reasoning_effort: None,
            supported_reasoning_efforts: Vec::new(),
            supports_reasoning_effort: None,
            cost_tier: None,
        },
    ];
    assert_eq!(
        iface.hibernation_snapshot(),
        HibernatedRuntimeSnapshot {
            mode_id: Some("full-access".into()),
            model: Some("grok-4-fast".into()),
            effort: None,
            last_known_cwd: None,
        }
    );
    handle
        .transport
        .lock()
        .expect("transport")
        .as_ref()
        .expect("transport present")
        .shutdown();
    assert!(!iface.is_alive());
    handle.shutdown();
    assert!(!iface.is_alive());
}

#[test]
fn grok_shutdown_releases_transport_lock_before_process_wait() {
    let temp = tempdir().expect("tempdir");
    let (script, _) = write_fake_grok(temp.path(), "grok-lock.log", false);
    let content = std::fs::read_to_string(&script).expect("read script");
    let mut lines = content.lines();
    let shebang = lines.next().expect("shebang");
    let rest: Vec<&str> = lines.collect();
    let patched = format!("{shebang}\ntrap '' TERM\n{}\nsleep 0.5\n", rest.join("\n"));
    std::fs::write(&script, patched).expect("patch trap");
    let handle = std::sync::Arc::new(
        GrokSessionHandle::start(grok_session_config(&script, temp.path(), None)).expect("start"),
    );
    let (done_tx, done_rx) = mpsc::channel();
    let h_shutdown = std::sync::Arc::clone(&handle);
    let t = std::thread::spawn(move || {
        h_shutdown.shutdown();
        let _ = done_tx.send(());
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if let Ok(guard) = handle.transport.try_lock() {
            if guard.is_none() {
                break;
            }
        }
        assert!(std::time::Instant::now() < deadline);
        std::thread::yield_now();
    }
    assert!(done_rx.try_recv().is_err());
    t.join().expect("shutdown thread");
    assert!(!handle.is_alive());
}
