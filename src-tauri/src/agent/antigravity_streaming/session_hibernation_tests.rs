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

    // 2. mapper.has_pending_question()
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
    assert!(!iface.is_idle_for_hibernation());
    handle
        .state
        .lock()
        .expect("state")
        .pending_permissions
        .clear();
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
    handle.shutdown();
}
