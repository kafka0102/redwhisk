use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use serde_json::{json, Value};
use tempfile::tempdir;

use super::super::session::{CodexMode, CodexSessionConfig, CodexSessionHandle};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn start_mock_handle(temp_dir: &tempfile::TempDir) -> (CodexSessionHandle, PathBuf) {
    let log_path = temp_dir.path().join("codex-rpc.log");
    let script_path = temp_dir.path().join("mock-codex-rpc.sh");
    let script = format!(
        r#"#!/bin/sh
log="{}"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{{"id":%s,"result":{{"serverInfo":{{"name":"mock"}}}}}}\n' "$id"
      ;;
    *'"method":"initialized"'*)
      ;;
    *'"method":"thread/start"'*)
      printf '{{"id":%s,"result":{{"thread":{{"id":"thr-rpc-1"}}}}}}\n' "$id"
      ;;
    *'"method":"thread/compact/start"'*|*'"method":"review/start"'*|*'"method":"turn/start"'*|*'"method":"turn/steer"'*)
      printf '{{"id":%s,"result":{{}}}}\n' "$id"
      ;;
  esac
done
"#,
        log_path.display()
    );
    fs::write(&script_path, script).expect("write mock script");
    let mut permissions = fs::metadata(&script_path).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&script_path, permissions).expect("chmod");

    let home = temp_dir.path().join("home");
    fs::create_dir_all(&home).expect("home");
    let handle = CodexSessionHandle::start(CodexSessionConfig {
        project_id: 11,
        session_id: 22,
        binary: script_path.to_string_lossy().into_owned(),
        cwd: "/tmp".into(),
        mode: CodexMode::FullAccess,
        broadcaster: AgentEventBroadcaster::new(),
        resume_thread_id: None,
        model: None,
        effort: None,
        config_home: Some(home),
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start mock handle");
    (handle, log_path)
}

fn read_rpc_requests(log_path: &PathBuf) -> Vec<Value> {
    fs::read_to_string(log_path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect()
}

#[test]
fn compact_and_review_commands_dispatch_dedicated_rpcs_and_emit_raw_user_messages() {
    let temp_dir = tempdir().expect("temp dir");
    let (handle, log_path) = start_mock_handle(&temp_dir);
    let h: &dyn AgentSessionHandle = &handle;

    h.send_message_with_context(
        "/compact".into(),
        Vec::new(),
        AgentMessageDispatchContext::default(),
    )
    .expect("compact");
    h.send_message_with_context(
        "/review".into(),
        Vec::new(),
        AgentMessageDispatchContext::default(),
    )
    .expect("review default");
    h.send_message_with_context(
        "/review check error paths".into(),
        Vec::new(),
        AgentMessageDispatchContext::default(),
    )
    .expect("review custom");

    let requests = read_rpc_requests(&log_path);
    assert!(
        !requests.iter().any(|r| r["method"] == "turn/start"),
        "slash commands must not invoke turn/start: {requests:?}"
    );

    let compact_req = requests
        .iter()
        .find(|r| r["method"] == "thread/compact/start")
        .expect("thread/compact/start request");
    assert_eq!(compact_req["params"]["threadId"], "thr-rpc-1");

    let review_reqs: Vec<&Value> = requests
        .iter()
        .filter(|r| r["method"] == "review/start")
        .collect();
    assert_eq!(review_reqs.len(), 2);
    assert_eq!(review_reqs[0]["params"]["threadId"], "thr-rpc-1");
    assert_eq!(review_reqs[0]["params"]["delivery"], "inline");
    assert_eq!(
        review_reqs[0]["params"]["target"],
        json!({ "type": "uncommittedChanges" })
    );
    assert_eq!(
        review_reqs[1]["params"]["target"],
        json!({ "type": "custom", "instructions": "check error paths" })
    );

    let emitted = handle.emitted_events.lock().expect("events");
    let user_texts: Vec<&str> = emitted
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::UserMessage {
                        text, message_id, ..
                    },
                ..
            } => {
                assert!(message_id.is_none());
                Some(text.as_str())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        user_texts,
        vec!["/compact", "/review", "/review check error paths"]
    );
    drop(emitted);
    handle.shutdown();
}

#[test]
fn send_and_steer_with_context_attach_skill_blocks_and_reject_steering_slash_commands() {
    let temp_dir = tempdir().expect("temp dir");
    let (handle, log_path) = start_mock_handle(&temp_dir);
    let h: &dyn AgentSessionHandle = &handle;
    let ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.agents/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };

    h.send_message_with_context("implement using $tdd".into(), Vec::new(), ctx.clone())
        .expect("send with skill");

    {
        let mut state = handle.state.lock().expect("state");
        state.current_turn_id = Some("turn-active-1".into());
    }

    let compact_steer = h
        .steer_turn_with_context(
            "/compact".into(),
            Vec::new(),
            AgentMessageDispatchContext::default(),
        )
        .expect_err("compact cannot be steered");
    assert!(matches!(compact_steer, AgentSessionError::SteerRejected(_)));

    let review_steer = h
        .steer_turn_with_context(
            "/review check".into(),
            Vec::new(),
            AgentMessageDispatchContext::default(),
        )
        .expect_err("review cannot be steered");
    assert!(matches!(review_steer, AgentSessionError::SteerRejected(_)));

    h.steer_turn_with_context("also apply $tdd".into(), Vec::new(), ctx)
        .expect("steer with skill");

    let requests = read_rpc_requests(&log_path);
    let turn_start = requests
        .iter()
        .find(|r| r["method"] == "turn/start")
        .expect("turn/start");
    assert_eq!(
        turn_start["params"]["input"][0]["text"],
        "implement using $tdd"
    );
    assert_eq!(
        turn_start["params"]["input"][1],
        json!({ "type": "skill", "name": "tdd", "path": "/repo/.agents/skills/tdd/SKILL.md" })
    );

    let turn_steers: Vec<&Value> = requests
        .iter()
        .filter(|r| r["method"] == "turn/steer")
        .collect();
    assert_eq!(turn_steers.len(), 1);
    assert_eq!(
        turn_steers[0]["params"]["input"][0]["text"],
        "also apply $tdd"
    );
    assert_eq!(
        turn_steers[0]["params"]["input"][1],
        json!({ "type": "skill", "name": "tdd", "path": "/repo/.agents/skills/tdd/SKILL.md" })
    );

    handle.shutdown();
}
