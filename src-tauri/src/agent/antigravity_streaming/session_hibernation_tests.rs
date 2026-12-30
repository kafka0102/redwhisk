use std::sync::{mpsc, Arc, Mutex};
use std::time::Instant;

use serde_json::json;
use tempfile::tempdir;

use super::event_mapper::METHOD_SESSION_UPDATE;
use super::session::AntigravitySessionHandle;
use super::session_permission::PendingPermission;
use super::session_test_support::{base_config, write_script};
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};

const FAKE_ACP_SCRIPT: &str = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-hib-1"}}\n' "$id"
      ;;
    session/prompt)
      if printf '%s' "$line" | grep -q "hold_prompt" && [ -n "${FAKE_RELEASE_FILE:-}" ]; then
        while [ ! -f "$FAKE_RELEASE_FILE" ]; do
          sleep 0.01
        done
      fi
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      ;;
    *)
      if [ -n "$id" ]; then
        printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      fi
      ;;
  esac
done
"#;

#[test]
fn antigravity_reports_resident_and_isolates_every_busy_condition_and_snapshot() {
    let temp = tempdir().expect("tempdir");
    let script = write_script(temp.path(), "fake-ag-hib.sh", FAKE_ACP_SCRIPT);
    let cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    let handle = AntigravitySessionHandle::start(cfg).expect("start antigravity handle");
    let iface: &dyn AgentSessionHandle = &handle;

    assert!(iface.has_resident_process());
    assert!(iface.is_alive());
    assert!(iface.is_idle_for_hibernation());

    // 1. mapper.is_turn_active()
    let _ = handle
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
        .on_prompt_result("turn-1", &json!({ "stopReason": "end_turn" }));
    assert!(iface.is_idle_for_hibernation());

    // 2. mapper.has_pending_question() isolated from has_running_tool()
    {
        let mut state = handle.state.lock().expect("state");
        let _ = state.mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call_q",
                    "name": "ask_question",
                    "status": "pending",
                    "kind": "other",
                    "title": "Run ask_question"
                }
            }),
        );
        // Clear tools via begin_turn/on_prompt_result while keeping pending question intact.
        let _ = state.mapper.begin_turn("turn-q-clear".into());
        let _ = state
            .mapper
            .on_prompt_result("turn-q-clear", &json!({ "stopReason": "end_turn" }));
        assert!(!state.mapper.is_turn_active());
        assert!(state.mapper.has_pending_question());
    }
    assert!(!iface.is_idle_for_hibernation());
    {
        let mut state = handle.state.lock().expect("state");
        let _ = state.mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "call_q",
                    "name": "ask_question",
                    "status": "completed",
                    "title": "Run ask_question"
                }
            }),
        );
        assert!(!state.mapper.has_pending_question());
    }
    assert!(iface.is_idle_for_hibernation());

    // 3. pending_permissions
    let (tx, _rx) = mpsc::channel();
    assert_eq!(iface.pending_permission_count(), 0);
    handle
        .state
        .lock()
        .expect("state")
        .pending_permissions
        .insert(
            "perm-1".into(),
            PendingPermission {
                sender: tx,
                options: Vec::new(),
            },
        );
    assert_eq!(iface.pending_permission_count(), 1);
    assert!(!iface.is_idle_for_hibernation());
    handle
        .state
        .lock()
        .expect("state")
        .pending_permissions
        .clear();
    assert_eq!(iface.pending_permission_count(), 0);
    assert!(iface.is_idle_for_hibernation());

    // 4. subagents.active_count()
    handle
        .state
        .lock()
        .expect("state")
        .subagents
        .insert_active_for_test("sub-1".into());
    assert!(!iface.is_idle_for_hibernation());
    let _ = handle.state.lock().expect("state").subagents.drain_active();
    assert!(iface.is_idle_for_hibernation());

    // 5. detached.is_active()
    let _ = handle
        .state
        .lock()
        .expect("state")
        .detached
        .record_activity(Instant::now());
    assert!(!iface.is_idle_for_hibernation());
    handle.state.lock().expect("state").detached.clear();
    assert!(iface.is_idle_for_hibernation());

    // 6. retry.is_sleeping()
    let _ = handle.retry.enter_backoff("turn-retry", 1);
    assert!(!iface.is_idle_for_hibernation());
    handle.retry.clear_sleeping_if("turn-retry", 1);
    assert!(iface.is_idle_for_hibernation());

    {
        let mut state = handle.state.lock().expect("state");
        state.current_mode_id = Some("plan".into());
        state.catalog.set_current_model("gemini-4".into());
        state.catalog.set_current_effort(Some("high".into()));
    }
    assert_eq!(
        iface.hibernation_snapshot(),
        HibernatedRuntimeSnapshot {
            mode_id: Some("plan".into()),
            model: Some("gemini-4".into()),
            effort: Some("high".into()),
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
}

#[test]
fn blocks_hibernation_while_prompt_rpc_in_flight_even_after_synthetic_turn_close() {
    let temp = tempdir().expect("tempdir");
    let release_file = temp.path().join("release.flag");
    let script = write_script(temp.path(), "fake-ag-hib-rpc.sh", FAKE_ACP_SCRIPT);
    let mut cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    cfg.spawn_overrides.extra_env.push((
        "FAKE_RELEASE_FILE".into(),
        release_file.to_string_lossy().into_owned(),
    ));
    let handle = AntigravitySessionHandle::start(cfg).expect("start antigravity handle");
    let iface: &dyn AgentSessionHandle = &handle;

    handle
        .send_message("hold_prompt".into())
        .expect("send hold_prompt");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while !handle.is_turn_active() {
        assert!(std::time::Instant::now() < deadline, "turn did not start");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }

    // Simulate idle_turn_reconcile closing mapper.turn_open while session/prompt RPC is still in flight.
    handle.state.lock().expect("state").mapper.turn_open = false;
    assert!(!iface.is_idle_for_hibernation());

    std::fs::write(&release_file, "go").expect("write release flag");
    let rpc_deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while !iface.is_idle_for_hibernation() {
        assert!(
            std::time::Instant::now() < rpc_deadline,
            "session did not become idle after RPC finished"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }

    handle.shutdown();
    assert!(!iface.is_alive());
    assert!(!iface.is_idle_for_hibernation());
}

#[test]
fn antigravity_shutdown_releases_transport_lock_before_process_wait() {
    let temp = tempdir().expect("tempdir");
    let script = write_script(
        temp.path(),
        "fake-ag-ignore-term.sh",
        &format!(
            "{}\nsleep 0.5\n",
            FAKE_ACP_SCRIPT.replacen(
                "#!/usr/bin/env bash\n",
                "#!/usr/bin/env bash\ntrap '' TERM\n",
                1
            )
        ),
    );
    let cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    let handle = Arc::new(AntigravitySessionHandle::start(cfg).expect("start"));
    let (done_tx, done_rx) = mpsc::channel();
    let h_shutdown = Arc::clone(&handle);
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
        assert!(
            std::time::Instant::now() < deadline,
            "transport lock must not be held during shutdown wait"
        );
        std::thread::yield_now();
    }
    assert!(
        done_rx.try_recv().is_err(),
        "shutdown should still be waiting on child exit"
    );
    t.join().expect("shutdown thread");
    assert!(!handle.is_alive());
}

#[test]
fn blocks_hibernation_while_running_parent_tool_exists_without_active_turn() {
    let temp = tempdir().expect("tempdir");
    let script = write_script(temp.path(), "fake-ag-hib-tool.sh", FAKE_ACP_SCRIPT);
    let cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    let handle = AntigravitySessionHandle::start(cfg).expect("start antigravity handle");
    let iface: &dyn AgentSessionHandle = &handle;

    assert!(iface.is_idle_for_hibernation());
    {
        let mut state = handle.state.lock().expect("state");
        let _ = state.mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call_bg",
                    "name": "shell",
                    "status": "in_progress",
                    "kind": "execute",
                    "rawInput": { "command": "git commit" }
                }
            }),
        );
        assert!(!state.mapper.is_turn_active());
    }
    assert!(!iface.is_idle_for_hibernation());

    {
        let mut state = handle.state.lock().expect("state");
        let _ = state.mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "call_bg",
                    "status": "completed"
                }
            }),
        );
    }
    assert!(iface.is_idle_for_hibernation());
    handle
        .transport
        .lock()
        .expect("transport")
        .as_ref()
        .expect("transport present")
        .shutdown();
    assert!(!iface.is_alive());
    handle.shutdown();
}
