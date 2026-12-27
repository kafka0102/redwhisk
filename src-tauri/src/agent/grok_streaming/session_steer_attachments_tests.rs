//! Grok send and steer attachment emission tests.

use std::fs;
use std::time::{Duration, Instant};

use serde_json::Value;
use tempfile::tempdir;

use super::session_test_support::{grok_session_config, write_script};
use super::*;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

const FAKE_GROK_ATT_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time
log_path, gate_path = "__LOG__", "__GATE__"
io_lock = threading.Lock()

def log(raw):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(raw + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def run_prompt(msg_id):
    while not os.path.exists(gate_path):
        time.sleep(0.01)
    send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    log(raw)
    msg = json.loads(raw)
    method, msg_id = msg.get("method"), msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "grok-att-1"}})
    elif method == "session/prompt":
        threading.Thread(target=run_prompt, args=(msg_id,), daemon=True).start()
    elif method == "_x.ai/interject":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"accepted": True}})
"#;

#[test]
fn send_and_steer_emit_user_message_attachments_and_omit_leading_blank_lines() {
    let temp = tempdir().expect("temp");
    let log_path = temp.path().join("grok-att.jsonl");
    let gate_path = temp.path().join("grok-att.gate");
    let script_path = temp.path().join("fake-grok-att.py");
    write_script(
        &script_path,
        &FAKE_GROK_ATT_PY
            .replace("__LOG__", &log_path.to_string_lossy())
            .replace("__GATE__", &gate_path.to_string_lossy()),
    );

    let config = grok_session_config(&script_path, temp.path(), None);
    let event_log = Arc::clone(&config.event_log);
    let handle = GrokSessionHandle::start(config).expect("start");
    let h: &dyn AgentSessionHandle = &handle;

    let first_att = AgentMessageAttachment {
        path: "/tmp/first.pdf".into(),
        display_name: "first.pdf".into(),
        kind: AgentAttachmentKind::Pdf,
    };
    let steer_att = AgentMessageAttachment {
        path: "/tmp/second.png".into(),
        display_name: "second.png".into(),
        kind: AgentAttachmentKind::Image,
    };

    h.send_message("   ".into(), vec![first_att.clone()])
        .expect("send with attachment");
    h.steer_turn("".into(), vec![steer_att.clone()])
        .expect("steer with attachment");
    fs::write(&gate_path, b"go").expect("release gate");

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let done = event_log
            .lock()
            .expect("events")
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::TurnCompleted { .. }));
        if done {
            break;
        }
        assert!(Instant::now() < deadline, "turn did not complete");
        std::thread::sleep(Duration::from_millis(15));
    }

    let traffic: Vec<Value> = fs::read_to_string(&log_path)
        .expect("log")
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect();
    let prompt_req = traffic
        .iter()
        .find(|value| value["method"] == "session/prompt")
        .expect("session/prompt");
    assert!(prompt_req["params"]["prompt"][0]["text"]
        .as_str()
        .unwrap()
        .starts_with("Attachments:\n- first.pdf: /tmp/first.pdf\n"));

    let interject_req = traffic
        .iter()
        .find(|value| value["method"] == "_x.ai/interject")
        .expect("_x.ai/interject");
    assert!(interject_req["params"]["text"]
        .as_str()
        .unwrap()
        .starts_with("Attachments:\n- second.png: /tmp/second.png\n"));

    let user_messages: Vec<(String, Vec<AgentMessageAttachment>)> = event_log
        .lock()
        .expect("events")
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::UserMessage {
                        text, attachments, ..
                    },
                ..
            } => Some((text.clone(), attachments.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(
        user_messages,
        vec![
            ("   ".into(), vec![first_att]),
            ("".into(), vec![steer_att]),
        ]
    );
    handle.shutdown();
}
