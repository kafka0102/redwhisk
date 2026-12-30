use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::sync::{mpsc, Arc, Mutex};

use serde_json::json;
use tempfile::tempdir;

use super::session::{DeepSeekSessionConfig, DeepSeekSessionHandle};
use super::session_permission::PendingPermission;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};

const FAKE_DSH_SCRIPT: &str = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ds-hib-1"}}\n' "$id"
      ;;
  esac
done
"#;

#[test]
fn deepseek_reports_resident_and_isolates_busy_conditions_and_snapshot() {
    let temp = tempdir().expect("tempdir");
    let script = temp.path().join("fake-dsh-hib.sh");
    fs::write(&script, FAKE_DSH_SCRIPT).expect("write script");
    let mut perms = fs::metadata(&script).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script, perms).expect("chmod");

    let handle = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: script.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: Some("auto".into()),
        resume_session_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log: Arc::new(Mutex::new(Vec::new())),
    })
    .expect("start deepseek handle");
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

    // 2. pending_permissions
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

    assert_eq!(
        iface.hibernation_snapshot(),
        HibernatedRuntimeSnapshot {
            mode_id: Some("auto".into()),
            model: None,
            effort: None,
            last_known_cwd: None,
        }
    );
    handle.shutdown();
}
