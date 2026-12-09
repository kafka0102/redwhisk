use std::fs;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::session_test_support::{grok_session_config, write_fake_template};
use super::*;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

const SKILL_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time
log_path = "__LOG__"
io_lock = threading.Lock()

def append_log(line):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def wait_file(path):
    while not os.path.exists(path):
        time.sleep(0.01)

def handle_prompt(msg_id, text):
    first_line = text.splitlines()[0] if text else ""
    if first_line.startswith("hold:"):
        gate = first_line.split(":", 1)[1].split()[0]
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "grok-skill-1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "part 1"}}, "_meta": {"promptId": "p1"}}})
        wait_file(gate)
    send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "_meta": {"promptId": "p1"}}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    append_log(raw)
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "grok-skill-1"}})
    elif method == "session/prompt":
        prompt_text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, prompt_text), daemon=True).start()
    elif method == "_x.ai/interject":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"status": "queued"}})
"#;

#[test]
fn send_and_steer_with_context_append_skill_instructions_while_keeping_raw_user_message() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log_path) = write_fake_template(temp.path(), "grok-skill.log", SKILL_ACP_PY);
    let config = grok_session_config(&binary, temp.path(), None);
    let events = Arc::clone(&config.event_log);
    let handle = GrokSessionHandle::start(config).expect("start grok");
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("grok-skill.gate");
    let send_raw = format!("hold:{} $tdd", gate.display());
    let send_ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.grok/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    h.send_message_with_context(send_raw.clone(), Vec::new(), send_ctx)
        .expect("send with context");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !events.lock().expect("log").iter().any(|e| {
        matches!(
            e,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { .. },
                ..
            }
        )
    }) {
        assert!(
            Instant::now() < deadline,
            "timed out waiting assistant part 1"
        );
        std::thread::sleep(Duration::from_millis(15));
    }

    let steer_raw = "apply $review too".to_string();
    let steer_ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "review".into(),
            path: "/repo/.grok/skills/review/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    h.steer_turn_with_context(steer_raw.clone(), Vec::new(), steer_ctx)
        .expect("steer with context");

    fs::write(&gate, b"go").expect("release gate");
    let done_deadline = Instant::now() + Duration::from_secs(5);
    while !events
        .lock()
        .expect("log")
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(
            Instant::now() < done_deadline,
            "timed out waiting turn completed"
        );
        std::thread::sleep(Duration::from_millis(15));
    }

    let traffic = fs::read_to_string(&log_path).expect("read log");
    let values: Vec<Value> = traffic
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect();
    let prompt_wire = values
        .iter()
        .find(|v| v["method"] == "session/prompt")
        .and_then(|v| v["params"]["prompt"][0]["text"].as_str())
        .expect("session/prompt text");
    assert!(prompt_wire.contains("[Explicitly invoked skills"));
    assert!(prompt_wire.contains("- $tdd: /repo/.grok/skills/tdd/SKILL.md"));

    let interject_wire = values
        .iter()
        .find(|v| v["method"] == "_x.ai/interject")
        .and_then(|v| v["params"]["text"].as_str())
        .expect("_x.ai/interject text");
    assert!(interject_wire.contains("[Explicitly invoked skills"));
    assert!(interject_wire.contains("- $review: /repo/.grok/skills/review/SKILL.md"));

    let user_texts: Vec<String> = events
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
    assert_eq!(user_texts, vec![send_raw, steer_raw]);

    handle.shutdown();
}
