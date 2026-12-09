use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::session::AntigravitySessionHandle;
use super::session_steer_tests::{wait_assistant, wait_completed, wait_file_lines};
use super::session_test_support::{base_config, timeline_texts, write_script};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session_stream::AgentStreamEvent;

const SKILL_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time
log_path, done_path = "__LOG__", "__DONE__"
io_lock = threading.Lock()

def append_file(path, text):
    with io_lock:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def emit_update(update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-skill-1", "update": update}})

def wait_file(path):
    while not os.path.exists(path):
        time.sleep(0.01)

def handle_prompt(msg_id, text):
    first_line = text.splitlines()[0] if text else ""
    if first_line.startswith("hold_step1:"):
        gate = first_line.split(":", 1)[1].split()[0]
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-1", "content": {"type": "text", "text": "part 1"}})
        wait_file(gate)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        append_file(done_path, f"done:{msg_id}")
    elif first_line.startswith("steer_step2:"):
        gate = first_line.split(":", 1)[1].split()[0]
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-1", "content": {"type": "text", "text": "part 2"}})
        wait_file(gate)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        append_file(done_path, f"done:{msg_id}")
    else:
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-q", "content": {"type": "text", "text": "quick"}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    append_file(log_path, raw)
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1, "agentCapabilities": {"promptCapabilities": {"image": True}}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "ag-skill-1"}})
    elif method == "session/prompt":
        prompt_text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, prompt_text), daemon=True).start()
"#;

fn start_skill_handle(
    dir: &Path,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (
    AntigravitySessionHandle,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let (log_path, done_path) = (dir.join("traffic.jsonl"), dir.join("done.log"));
    let script = SKILL_ACP_PY
        .replace("__LOG__", &log_path.to_string_lossy())
        .replace("__DONE__", &done_path.to_string_lossy());
    let binary = write_script(dir, "fake-agy-skill.py", &script);
    let handle = AntigravitySessionHandle::start(base_config(&binary, dir, Arc::clone(event_log)))
        .expect("start antigravity session");
    (handle, log_path, done_path)
}

#[test]
fn send_and_steer_with_context_append_skill_instructions_to_wire_while_preserving_raw_user_message()
{
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, done_path) = start_skill_handle(temp.path(), &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    let gate_1 = temp.path().join("skill-step1.gate");
    let gate_2 = temp.path().join("skill-step2.gate");
    let send_raw = format!("hold_step1:{} $tdd", gate_1.display());
    let send_ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.gemini/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    h.send_message_with_context(send_raw.clone(), Vec::new(), send_ctx)
        .expect("send with context");
    wait_assistant(&event_log, "part 1", 1);

    let steer_raw = format!("steer_step2:{} $review", gate_2.display());
    let steer_ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "review".into(),
            path: "/repo/.gemini/skills/review/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    h.steer_turn_with_context(steer_raw.clone(), Vec::new(), steer_ctx)
        .expect("steer with context");
    wait_assistant(&event_log, "part 2", 1);

    fs::write(&gate_1, b"go").expect("release gate 1");
    fs::write(&gate_2, b"go").expect("release gate 2");
    wait_file_lines(&done_path, 2);
    wait_completed(&event_log, 1);

    let traffic = fs::read_to_string(&log_path).expect("read traffic");
    let prompt_texts: Vec<String> = traffic
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|msg| msg["method"] == "session/prompt")
        .filter_map(|msg| {
            msg["params"]["prompt"][0]["text"]
                .as_str()
                .map(str::to_string)
        })
        .collect();
    assert_eq!(prompt_texts.len(), 2);
    assert!(prompt_texts[0].contains("[Explicitly invoked skills"));
    assert!(prompt_texts[0].contains("- $tdd: /repo/.gemini/skills/tdd/SKILL.md"));
    assert!(prompt_texts[1].contains("[Explicitly invoked skills"));
    assert!(prompt_texts[1].contains("- $review: /repo/.gemini/skills/review/SKILL.md"));

    let emitted_users = timeline_texts(&event_log.lock().expect("log"), "user");
    assert_eq!(emitted_users, vec![send_raw, steer_raw]);

    handle.shutdown();
}

#[test]
fn send_message_without_skills_keeps_wire_text_identical_to_raw_text() {
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _) = start_skill_handle(temp.path(), &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    h.send_message_with_context(
        "quick $unknown check".into(),
        Vec::new(),
        AgentMessageDispatchContext::default(),
    )
    .expect("send plain");
    wait_completed(&event_log, 1);

    let traffic = fs::read_to_string(&log_path).expect("read traffic");
    let prompt_text = traffic
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|msg| msg["method"] == "session/prompt")
        .and_then(|msg| {
            msg["params"]["prompt"][0]["text"]
                .as_str()
                .map(str::to_string)
        })
        .expect("prompt text");
    assert_eq!(prompt_text, "quick $unknown check");

    handle.shutdown();
}
