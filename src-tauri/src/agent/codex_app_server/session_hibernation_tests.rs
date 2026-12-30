use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::sync::mpsc;

use tempfile::tempdir;

use super::session::{CodexMode, CodexSessionConfig, CodexSessionHandle, PendingPermission};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};

fn start_mock_codex_handle(dir: &tempfile::TempDir) -> CodexSessionHandle {
    let script_path = dir.path().join("mock-codex-hib.sh");
    fs::write(
        &script_path,
        r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"serverInfo":{"name":"mock"}}}\n' "$id"
      ;;
    *'"method":"initialized"'*)
      ;;
    *'"method":"thread/start"'*)
      id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      printf '{"id":%s,"result":{"thread":{"id":"thr-hib"}}}\n' "$id"
      ;;
  esac
done
"#,
    )
    .expect("write mock codex");
    let mut permissions = fs::metadata(&script_path).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&script_path, permissions).expect("chmod");

    CodexSessionHandle::start(CodexSessionConfig {
        project_id: 1,
        session_id: 1,
        binary: script_path.to_string_lossy().into_owned(),
        cwd: "/tmp".into(),
        mode: CodexMode::ReadOnly,
        broadcaster: AgentEventBroadcaster::new(),
        resume_thread_id: None,
        model: Some("gpt-5".into()),
        effort: Some("high".into()),
        config_home: Some(dir.path().to_path_buf()),
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start codex handle")
}

#[test]
fn codex_reports_resident_and_isolates_every_busy_condition_and_snapshot() {
    let dir = tempdir().expect("tempdir");
    let handle = start_mock_codex_handle(&dir);
    let iface: &dyn AgentSessionHandle = &handle;

    assert!(iface.has_resident_process());
    assert!(iface.is_alive());
    assert!(iface.is_idle_for_hibernation());

    {
        let mut state = handle.state.lock().expect("state");
        state.current_turn_id = Some("turn-1".into());
    }
    assert!(!iface.is_idle_for_hibernation());
    handle.state.lock().expect("state").current_turn_id = None;
    assert!(iface.is_idle_for_hibernation());

    let (tx, _rx) = mpsc::channel();
    assert_eq!(iface.pending_permission_count(), 0);
    handle
        .state
        .lock()
        .expect("state")
        .pending_permissions
        .insert("perm-1".into(), PendingPermission { sender: tx });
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

    handle
        .state
        .lock()
        .expect("state")
        .active_child_turns
        .insert("child-thread".into(), "child-turn".into());
    assert!(!iface.is_idle_for_hibernation());
    handle
        .state
        .lock()
        .expect("state")
        .active_child_turns
        .clear();
    assert!(iface.is_idle_for_hibernation());

    handle.state.lock().expect("state").last_known_cwd = Some("/repo/worktree".into());
    assert_eq!(
        iface.hibernation_snapshot(),
        HibernatedRuntimeSnapshot {
            mode_id: Some("read-only".into()),
            model: Some("gpt-5".into()),
            effort: Some("high".into()),
            last_known_cwd: Some("/repo/worktree".into()),
        }
    );
    handle.shutdown();
    assert!(!iface.is_alive());
}
