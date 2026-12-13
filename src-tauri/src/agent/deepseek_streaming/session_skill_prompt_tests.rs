use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::session::{DeepSeekSessionConfig, DeepSeekSessionHandle};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn write_fake_dsh(dir: &std::path::Path) -> (PathBuf, PathBuf) {
    let log_path = dir.join("dsh-skill.log");
    let script_path = dir.join("fake-dsh-skill.sh");
    let script = format!(
        r#"#!/usr/bin/env bash
log="{}"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":1}}}}\n' "$id"
      ;;
    session/new)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"ds-skill-1"}}}}\n' "$id"
      ;;
    session/prompt)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id"
      ;;
  esac
done
"#,
        log_path.display()
    );
    fs::write(&script_path, script).expect("write");
    let mut permissions = fs::metadata(&script_path).expect("meta").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&script_path, permissions).expect("chmod");
    (script_path, log_path)
}

#[test]
fn send_message_with_context_appends_skill_instructions_while_keeping_raw_user_message() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log_path) = write_fake_dsh(temp.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
        project_id: 7,
        session_id: 9,
        binary: binary.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: None,
        resume_session_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log: Arc::clone(&event_log),
    })
    .expect("start deepseek");

    let raw_text = "check $tdd details".to_string();
    let ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.agents/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    let h: &dyn AgentSessionHandle = &handle;
    h.send_message_with_context(raw_text.clone(), Vec::new(), ctx)
        .expect("send with context");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !event_log
        .lock()
        .expect("log")
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(
            Instant::now() < deadline,
            "timed out waiting turn completed"
        );
        std::thread::sleep(Duration::from_millis(15));
    }

    let traffic = fs::read_to_string(&log_path).expect("log");
    let prompt_wire = traffic
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|v| v["method"] == "session/prompt")
        .and_then(|v| {
            v["params"]["prompt"][0]["text"]
                .as_str()
                .map(str::to_string)
        })
        .expect("session/prompt text");
    assert!(prompt_wire.contains("[Explicitly invoked skills"));
    assert!(prompt_wire.contains("- $tdd: /repo/.agents/skills/tdd/SKILL.md"));

    let user_texts: Vec<String> = event_log
        .lock()
        .expect("log")
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { text, .. },
                ..
            } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(user_texts, vec![raw_text]);

    handle.shutdown();
}
