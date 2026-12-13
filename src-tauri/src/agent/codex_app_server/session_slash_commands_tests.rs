use std::fs;
use std::os::unix::fs::PermissionsExt;

use tempfile::tempdir;

use super::session::{CodexMode, CodexSessionConfig, CodexSessionHandle};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionHandle;

fn mock_codex_binary(temp_dir: &tempfile::TempDir) -> String {
    let script_path = temp_dir.path().join("mock-codex-slash.sh");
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
      printf '{"id":%s,"result":{"thread":{"id":"thr-slash"}}}\n' "$id"
      ;;
  esac
done
"#,
    )
    .expect("write mock script");
    let mut permissions = fs::metadata(&script_path).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&script_path, permissions).expect("chmod");
    script_path.to_string_lossy().into_owned()
}

#[test]
fn codex_handle_available_slash_commands_returns_compact_and_review() {
    let temp_dir = tempdir().expect("temp dir");
    let home = tempdir().expect("config home");
    let binary = mock_codex_binary(&temp_dir);
    let handle = CodexSessionHandle::start(CodexSessionConfig {
        project_id: 1,
        session_id: 1,
        binary,
        cwd: "/tmp".into(),
        mode: CodexMode::FullAccess,
        broadcaster: AgentEventBroadcaster::new(),
        resume_thread_id: None,
        model: None,
        effort: None,
        config_home: Some(home.path().to_path_buf()),
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start mock codex handle");

    let trait_handle: &dyn AgentSessionHandle = &handle;
    let commands = trait_handle.available_slash_commands();
    let names: Vec<&str> = commands.iter().map(|cmd| cmd.name.as_str()).collect();
    assert_eq!(names, vec!["compact", "review"]);
    handle.shutdown();
}
