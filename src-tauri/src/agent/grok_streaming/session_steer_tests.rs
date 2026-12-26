//! Grok ACP 运行中 Turn 插入（`_x.ai/interject`）端到端测试（AC-4、AC-5）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::session_test_support::*;
use super::*;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

const STEER_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time
log_path = "__LOG__"
io_lock, cancel_event = threading.Lock(), threading.Event()

def append_log(line):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f: f.write(line + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()

def send_batch(objs):
    with io_lock:
        sys.stdout.write("".join(json.dumps(o) + "\n" for o in objs)); sys.stdout.flush()

def update_msg(update, prompt_id="grok-prompt-1"):
    return {"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "grok-steer-1", "update": update, "_meta": {"promptId": prompt_id}}}

def emit_update(update, prompt_id="grok-prompt-1"):
    send(update_msg(update, prompt_id))

def wait_file(path):
    while not os.path.exists(path): time.sleep(0.01)

def handle_prompt(msg_id, text):
    if text.startswith("hold:"):
        emit_update({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "think 1"}})
        emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "part 1"}})
        wait_file(text.split(":", 1)[1])
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "_meta": {"promptId": "grok-prompt-1"}}})
    elif text.startswith("race:"):
        _, interject_gate, followup_gate = text.split(":", 2)
        emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "before"}})
        wait_file(interject_gate)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "_meta": {"promptId": "grok-prompt-1"}}})
        wait_file(followup_gate)
        emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "after race"}}, prompt_id="grok-followup-2")
        send({"jsonrpc": "2.0", "method": "_x.ai/session_notification", "params": {"update": {"sessionUpdate": "turn_completed", "prompt_id": "grok-followup-2", "usage": {"inputTokens": 50, "outputTokens": 10, "cachedReadTokens": 0}}}})
    elif text == "wait_cancel":
        emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}})
        cancel_event.wait(timeout=10)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "cancelled", "_meta": {"promptId": "grok-prompt-1"}}})
    else:
        emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "quick"}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "_meta": {"promptId": "grok-prompt-1"}}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    append_log(raw)
    msg = json.loads(raw); method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize": send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new": send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "grok-steer-1"}})
    elif method == "session/cancel": cancel_event.set()
    elif method == "session/prompt":
        prompt_text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, prompt_text), daemon=True).start()
    elif method == "_x.ai/interject":
        text = params.get("text", "")
        if text == "reject_32601":
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": "Method not found"}})
            emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": " still seg 0"}})
        elif text == "reject_server":
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32000, "message": "interject rejected"}})
        elif text == "burst_steer":
            send_batch([
                {"jsonrpc": "2.0", "id": msg_id, "result": {"status": "queued"}},
                update_msg({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "burst think"}}),
                update_msg({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "burst part"}}),
            ])
        else:
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"status": "queued"}})
            send({"jsonrpc": "2.0", "method": "_x.ai/session/interjection", "params": {"sessionId": params.get("sessionId"), "interjectionId": params.get("interjectionId"), "text": text}})
            if text == "seg1_steer":
                emit_update({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "think 2"}})
                emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "part 2"}})
            elif text.startswith("seg2_steer"):
                emit_update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "part 3"}})
"#;

fn start_steer_handle(
    dir: &Path,
) -> (
    GrokSessionHandle,
    PathBuf,
    Arc<Mutex<Vec<AgentStreamEvent>>>,
) {
    let (binary, log_path) = write_fake_template(dir, "steer.log", STEER_ACP_PY);
    let config = grok_session_config(&binary, dir, None);
    let events = Arc::clone(&config.event_log);
    let handle = GrokSessionHandle::start(config).expect("start grok session");
    (handle, log_path, events)
}

fn wait_until_events(
    events: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    predicate: impl Fn(&[AgentStreamEvent]) -> bool,
) -> Vec<AgentStreamEvent> {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let current = events.lock().expect("event log").clone();
        if predicate(&current) {
            return current;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for events; current: {current:?}"
        );
        std::thread::sleep(Duration::from_millis(15));
    }
}

fn wait_assistant(
    events: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    target: &str,
) -> Vec<AgentStreamEvent> {
    wait_until_events(events, |evts| {
        assistant_items(evts).iter().any(|(_, text)| text == target)
    })
}

fn wait_completed(events: &Arc<Mutex<Vec<AgentStreamEvent>>>, min: usize) -> Vec<AgentStreamEvent> {
    wait_until_events(events, |evts| {
        evts.iter()
            .filter(|event| matches!(event, AgentStreamEvent::TurnCompleted { .. }))
            .count()
            >= min
    })
}

fn assistant_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        text, message_id, ..
                    },
                ..
            } => Some((message_id.clone(), text.to_string())),
            _ => None,
        })
        .collect()
}

fn reasoning_texts(events: &[AgentStreamEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { text, .. },
                ..
            } => Some(text.to_string()),
            _ => None,
        })
        .collect()
}

fn user_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::UserMessage {
                        text, message_id, ..
                    },
                ..
            } => Some((message_id.clone(), text.clone())),
            _ => None,
        })
        .collect()
}

fn timeline_index(
    events: &[AgentStreamEvent],
    predicate: impl Fn(&AgentTimelineItem) -> bool,
) -> usize {
    events
        .iter()
        .position(|e| matches!(e, AgentStreamEvent::Timeline { item, .. } if predicate(item)))
        .expect("expected matching timeline event")
}

fn msg_idx(events: &[AgentStreamEvent], target_id: &str) -> usize {
    timeline_index(
        events,
        |item| matches!(item, AgentTimelineItem::AssistantMessage { message_id: Some(id), .. } if id == target_id),
    )
}

fn user_idx(events: &[AgentStreamEvent], target: &str) -> usize {
    timeline_index(
        events,
        |item| matches!(item, AgentTimelineItem::UserMessage { text, .. } if text == target),
    )
}

fn reason_idx(events: &[AgentStreamEvent], target: &str) -> usize {
    timeline_index(
        events,
        |item| matches!(item, AgentTimelineItem::Reasoning { text, .. } if text.as_ref() == target),
    )
}

fn interject_requests(log_path: &Path) -> Vec<Value> {
    fs::read_to_string(log_path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|value| value.get("method").and_then(Value::as_str) == Some("_x.ai/interject"))
        .collect()
}

#[test]
fn steer_active_turn_sends_interject_emits_user_message_and_isolates_segments() {
    let temp = tempfile::tempdir().expect("temp");
    let (handle, log_path, events) = start_steer_handle(temp.path());
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("hold.gate");
    h.send_message(format!("hold:{}", gate.display()), Vec::new())
        .expect("send prompt");
    wait_assistant(&events, "part 1");

    h.steer_turn("seg1_steer".into(), Vec::new())
        .expect("first steer");
    let imm1 = user_items(&events.lock().expect("event log"));
    assert!(matches!(imm1.as_slice(), [_, (Some(_), t)] if t == "seg1_steer"));
    wait_assistant(&events, "part 2");

    let att_file = temp.path().join("note.txt");
    fs::write(&att_file, b"attachment body").expect("write attachment");
    let attachment = AgentMessageAttachment {
        path: att_file.to_string_lossy().into_owned(),
        display_name: "note.txt".into(),
        kind: AgentAttachmentKind::Text,
    };
    h.steer_turn("seg2_steer".into(), vec![attachment])
        .expect("second steer with attachment");
    let imm2 = user_items(&events.lock().expect("event log"));
    assert_eq!(imm2.len(), 3);
    assert_eq!(imm2[2].1, "seg2_steer");
    let mid_events = wait_assistant(&events, "part 3");

    let turn_started_count = mid_events
        .iter()
        .filter(|event| matches!(event, AgentStreamEvent::TurnStarted { .. }))
        .count();
    assert_eq!(
        turn_started_count, 1,
        "steer must not emit extra TurnStarted"
    );

    let users = user_items(&mid_events);
    assert_eq!(
        users.len(),
        3,
        "expected 1 initial + 2 steered user messages: {users:?}"
    );
    let id1 = users[1].0.as_ref().expect("first steer message_id");
    let id2 = users[2].0.as_ref().expect("second steer message_id");
    assert_ne!(
        id1, id2,
        "consecutive steers must have distinct message_ids"
    );
    assert!(!users[2].1.contains("Attachments:"));

    assert_eq!(
        assistant_items(&mid_events),
        vec![
            (Some("grok-msg-grok-prompt-1".into()), "part 1".into()),
            (Some("grok-msg-grok-prompt-1-s1".into()), "part 2".into()),
            (Some("grok-msg-grok-prompt-1-s2".into()), "part 3".into()),
        ]
    );
    assert_eq!(reasoning_texts(&mid_events), vec!["think 1", "think 2"]);
    let (a0, u1, r2, a1, u2, a2) = (
        msg_idx(&mid_events, "grok-msg-grok-prompt-1"),
        user_idx(&mid_events, "seg1_steer"),
        reason_idx(&mid_events, "think 2"),
        msg_idx(&mid_events, "grok-msg-grok-prompt-1-s1"),
        user_idx(&mid_events, "seg2_steer"),
        msg_idx(&mid_events, "grok-msg-grok-prompt-1-s2"),
    );
    assert!(a0 < u1 && u1 < r2 && u1 < a1 && a1 < u2 && u2 < a2);

    let sent = interject_requests(&log_path);
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0]["params"]["sessionId"], "grok-steer-1");
    assert_eq!(sent[0]["params"]["text"], "seg1_steer");
    assert_eq!(sent[0]["params"]["interjectionId"], json!(id1));
    assert_eq!(sent[1]["params"]["sessionId"], "grok-steer-1");
    assert_eq!(sent[1]["params"]["interjectionId"], json!(id2));
    let wire_text = sent[1]["params"]["text"].as_str().unwrap_or("");
    assert!(wire_text.starts_with("seg2_steer"));
    assert!(wire_text.contains("Attachments:"));
    assert!(wire_text.contains("note.txt"));

    fs::write(&gate, b"go").expect("release gate");
    wait_completed(&events, 1);
    assert!(matches!(
        h.steer_turn("after close".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));
    handle.shutdown();
}

#[test]
fn steer_race_with_prompt_result_still_closes_on_followup_turn_completed() {
    let temp = tempfile::tempdir().expect("temp");
    let (handle, _log_path, events) = start_steer_handle(temp.path());
    let h: &dyn AgentSessionHandle = &handle;

    let interject_gate = temp.path().join("race-interject.gate");
    let followup_gate = temp.path().join("race-followup.gate");
    h.send_message(
        format!(
            "race:{}:{}",
            interject_gate.display(),
            followup_gate.display()
        ),
        Vec::new(),
    )
    .expect("send race prompt");
    wait_assistant(&events, "before");

    h.steer_turn("race_steer".into(), Vec::new())
        .expect("steer before prompt returns");
    fs::write(&interject_gate, b"go").expect("release prompt result");
    wait_completed(&events, 1);

    fs::write(&followup_gate, b"go").expect("release followup");
    let settled = wait_completed(&events, 2);
    assert!(assistant_items(&settled).contains(&(
        Some("grok-msg-grok-prompt-1-s1".into()),
        "after race".into()
    )));
    assert!(matches!(
        h.steer_turn("after followup completed".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));
    handle.shutdown();
}

#[test]
fn steer_without_active_turn_returns_no_steerable_turn_and_never_sends_interject() {
    let temp = tempfile::tempdir().expect("temp");
    let (handle, log_path, events) = start_steer_handle(temp.path());
    let h: &dyn AgentSessionHandle = &handle;

    assert!(matches!(
        h.steer_turn("idle steer".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    h.send_message("quick".into(), Vec::new())
        .expect("quick turn");
    wait_completed(&events, 1);
    assert!(matches!(
        h.steer_turn("after completed".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    h.send_message("wait_cancel".into(), Vec::new())
        .expect("cancelable turn");
    wait_assistant(&events, "working");
    h.cancel_turn().expect("cancel turn");
    wait_until_events(&events, |evts| {
        evts.iter()
            .any(|event| matches!(event, AgentStreamEvent::TurnCanceled { .. }))
    });
    assert!(matches!(
        h.steer_turn("after cancel".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    assert!(
        interject_requests(&log_path).is_empty(),
        "no _x.ai/interject should be sent when no turn is active"
    );
    assert_eq!(user_items(&events.lock().expect("lock")).len(), 2);
    handle.shutdown();
}

#[test]
fn steer_rejected_on_server_errors_and_closed_transport_without_advancing_segment() {
    let temp = tempfile::tempdir().expect("temp");
    let (handle, _log_path, events) = start_steer_handle(temp.path());
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("reject.gate");
    h.send_message(format!("hold:{}", gate.display()), Vec::new())
        .expect("start turn");
    wait_assistant(&events, "part 1");

    let err_32601 = h
        .steer_turn("reject_32601".into(), Vec::new())
        .expect_err("-32601 must be rejected");
    assert!(matches!(
        err_32601,
        AgentSessionError::SteerRejected(ref msg) if msg.contains("Method not found")
    ));

    let err_server = h
        .steer_turn("reject_server".into(), Vec::new())
        .expect_err("server error must be rejected");
    assert!(matches!(err_server, AgentSessionError::SteerRejected(_)));

    let after_reject = wait_assistant(&events, "part 1 still seg 0");
    assert!(assistant_items(&after_reject).contains(&(
        Some("grok-msg-grok-prompt-1".into()),
        "part 1 still seg 0".into()
    )));
    assert_eq!(user_items(&after_reject).len(), 1);

    fs::write(&gate, b"go").expect("release gate");
    wait_completed(&events, 1);

    // 闭合传输边界：活跃 Turn 下传输已关闭或已取走均返回 SteerRejected 且不污染状态。
    {
        let mut state = handle.state.lock().expect("state");
        state.mapper.begin_turn("local-closed".into());
    }
    {
        let guard = handle.transport.lock().expect("transport");
        guard.as_ref().expect("transport present").shutdown();
    }
    let closed_err = h
        .steer_turn("closed transport".into(), Vec::new())
        .expect_err("closed transport must reject");
    assert!(matches!(closed_err, AgentSessionError::SteerRejected(_)));

    handle.shutdown();
    let missing_err = h
        .steer_turn("missing transport".into(), Vec::new())
        .expect_err("missing transport must reject");
    assert!(matches!(missing_err, AgentSessionError::SteerRejected(_)));

    let chunk = handle.state.lock().expect("state").mapper.on_notification(
        "session/update",
        &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"unchanged seg"}}}),
    );
    assert!(assistant_items(&chunk)
        .contains(&(Some("grok-msg-local-closed".into()), "unchanged seg".into())));
    assert_eq!(user_items(&events.lock().expect("lock")).len(), 1);
}

#[test]
fn steer_burst_response_and_updates_in_single_flush_preserves_order_and_segments() {
    let temp = tempfile::tempdir().expect("temp");
    let (handle, _log_path, events) = start_steer_handle(temp.path());
    let h: &dyn AgentSessionHandle = &handle;
    let gate = temp.path().join("burst.gate");
    h.send_message(format!("hold:{}", gate.display()), Vec::new())
        .expect("send prompt");
    wait_assistant(&events, "part 1");

    h.steer_turn("burst_steer".into(), Vec::new())
        .expect("burst steer");
    let settled = wait_assistant(&events, "burst part");
    assert_eq!(
        assistant_items(&settled),
        vec![
            (Some("grok-msg-grok-prompt-1".into()), "part 1".into()),
            (
                Some("grok-msg-grok-prompt-1-s1".into()),
                "burst part".into()
            ),
        ]
    );
    let (u, r, a) = (
        user_idx(&settled, "burst_steer"),
        reason_idx(&settled, "burst think"),
        msg_idx(&settled, "grok-msg-grok-prompt-1-s1"),
    );
    assert!(u < r && r < a);

    fs::write(&gate, b"go").expect("release gate");
    wait_completed(&events, 1);
    handle.shutdown();
}
