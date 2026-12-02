//! Grok ACP 运行中 Turn 插入与取消并发竞态测试。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session_test_support::*;
use super::*;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

const STEER_CANCEL_RACE_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading
log_path = "__LOG__"
io_lock, cancel_event = threading.Lock(), threading.Event()
pending_interject_id = None

def append_log(line):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def handle_prompt(msg_id):
    send({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": "grok-race-1",
            "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}},
            "_meta": {"promptId": "grok-prompt-1"},
        },
    })
    cancel_event.wait(timeout=10)
    send({
        "jsonrpc": "2.0",
        "id": msg_id,
        "result": {"stopReason": "cancelled", "_meta": {"promptId": "grok-prompt-1"}},
    })

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method, msg_id = msg.get("method"), msg.get("id")
    if method == "_x.ai/interject":
        pending_interject_id = msg_id
        append_log(raw)
    elif method == "session/cancel":
        append_log(raw)
        if pending_interject_id is not None:
            send({"jsonrpc": "2.0", "id": pending_interject_id, "result": {"status": "queued"}})
            pending_interject_id = None
        cancel_event.set()
    else:
        append_log(raw)
        if method == "initialize":
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
        elif method == "session/new":
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "grok-race-1"}})
        elif method == "session/prompt":
            threading.Thread(target=handle_prompt, args=(msg_id,), daemon=True).start()
"#;

fn wait_for_working(events: &Arc<Mutex<Vec<AgentStreamEvent>>>) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let current = events.lock().expect("event log").clone();
        let ready = current.iter().any(|event| {
            matches!(
                event,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage { text, .. },
                    ..
                } if text.as_ref() == "working"
            )
        });
        if ready {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for working assistant chunk; current: {current:?}"
        );
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[test]
fn steer_in_flight_when_turn_canceled_rejects_without_committing_segment_or_user_message() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log_path) =
        write_fake_template(temp.path(), "steer-cancel-race.log", STEER_CANCEL_RACE_PY);
    let config = grok_session_config(&binary, temp.path(), None);
    let events = Arc::clone(&config.event_log);
    let handle = Arc::new(GrokSessionHandle::start(config).expect("start grok session"));

    handle
        .send_message("start race turn".into(), Vec::new())
        .expect("send prompt");
    wait_for_working(&events);

    let steer_handle = Arc::clone(&handle);
    let steer_thread = std::thread::spawn(move || {
        (&*steer_handle as &dyn AgentSessionHandle).steer_turn("race msg".into(), vec![])
    });

    wait_for_log(&log_path, "_x.ai/interject");
    handle.cancel_turn().expect("cancel turn");

    let steer_result = steer_thread.join().expect("join steer thread");
    assert!(
        matches!(steer_result, Err(AgentSessionError::SteerRejected(_))),
        "in-flight steer resolved after cancel must return SteerRejected, got: {steer_result:?}"
    );

    let has_race_user_message = events.lock().expect("event log").iter().any(|event| {
        matches!(
            event,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { text, .. },
                ..
            } if text == "race msg"
        )
    });
    assert!(
        !has_race_user_message,
        "canceled in-flight steer must not emit UserMessage"
    );
    assert_eq!(
        handle.state.lock().expect("state").mapper.steer_segment(),
        0
    );

    handle.shutdown();
}
