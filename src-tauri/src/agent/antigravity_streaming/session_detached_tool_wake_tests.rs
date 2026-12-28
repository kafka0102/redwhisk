//! Antigravity ACP 主会话已知运行中工具完成时重新激活 Detached Continuation 的端到端测试。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tempfile::tempdir;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, write_script};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, ToolCallStatus};

const TOOL_WAKE_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time

parent_id = "parent-tool-wake-1"
trigger_file = os.environ.get("FAKE_TRIGGER_FILE", "")
io_lock = threading.Lock()

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def emit_update(update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": parent_id, "update": update}})

def wait_trigger(timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if trigger_file and os.path.exists(trigger_file):
            return True
        time.sleep(0.01)
    return False

def handle_prompt(msg_id, text):
    if text == "running_shell_done":
        emit_update({"sessionUpdate": "tool_call", "toolCallId": "call-shell-1", "name": "shell", "status": "in_progress"})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        if wait_trigger():
            emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-shell-1", "status": "completed"})
    elif text == "running_shell_done_while_turn_open":
        emit_update({"sessionUpdate": "tool_call", "toolCallId": "call-open-1", "name": "shell", "status": "in_progress"})
        emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-open-1", "status": "completed"})
        if wait_trigger():
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif text == "unknown_or_repeat_done":
        emit_update({"sessionUpdate": "tool_call", "toolCallId": "call-done-1", "name": "shell", "status": "completed"})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        if wait_trigger():
            emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-unknown", "status": "completed"})
            emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-done-1", "status": "completed"})
    elif text == "ask_question_done":
        emit_update({"sessionUpdate": "tool_call", "toolCallId": "call-q-1", "name": "ask_question", "status": "pending"})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        if wait_trigger():
            emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-q-1", "status": "completed"})
    elif text == "collab_done":
        emit_update({"sessionUpdate": "tool_call", "toolCallId": "call-collab-1", "name": "invoke_subagent", "status": "in_progress"})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        if wait_trigger():
            emit_update({"sessionUpdate": "tool_call_update", "toolCallId": "call-collab-1", "status": "completed"})
    else:
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": parent_id}})
    elif method == "session/prompt":
        text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, text), daemon=True).start()
"#;

fn start_handle(
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (
    tempfile::TempDir,
    std::path::PathBuf,
    AntigravitySessionHandle,
) {
    let dir = tempdir().expect("tempdir");
    let trigger_file = dir.path().join("trigger.flag");
    let py = write_script(dir.path(), "fake-tool-wake.py", TOOL_WAKE_ACP_PY);
    let mut cfg = base_config(&py, dir.path(), Arc::clone(event_log));
    cfg.subagent_poll_interval_ms = Some(20);
    cfg.detached_quiet_window_ms = Some(5_000);
    cfg.spawn_overrides.extra_env.push((
        "FAKE_TRIGGER_FILE".into(),
        trigger_file.to_string_lossy().into_owned(),
    ));
    let handle = AntigravitySessionHandle::start(cfg).expect("start handle");
    (dir, trigger_file, handle)
}

fn wait_until_turn_settled(
    handle: &AntigravitySessionHandle,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) {
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        let completed = event_log
            .lock()
            .expect("log")
            .iter()
            .any(|ev| matches!(ev, AgentStreamEvent::TurnCompleted { .. }));
        if completed && !handle.is_turn_active() {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "turn did not settle");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn wait_for_tool_status(
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    call_id: &str,
    expected: ToolCallStatus,
    min_count: usize,
) {
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        let count = event_log
            .lock()
            .expect("log")
            .iter()
            .filter(|ev| {
                matches!(
                    ev,
                    AgentStreamEvent::Timeline {
                        item: AgentTimelineItem::ToolCall {
                            call_id: cid,
                            status,
                            ..
                        },
                        ..
                    } if cid == call_id && *status == expected
                )
            })
            .count();
        if count >= min_count {
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "tool {call_id} did not reach {expected:?} ({count}/{min_count})"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn completed_running_parent_tool_activates_detached_only_after_turn_closes() {
    let event_log = Arc::new(Mutex::new(Vec::new()));
    let (_dir, trigger_file, handle) = start_handle(&event_log);
    handle
        .send_message("running_shell_done".into())
        .expect("send");
    wait_until_turn_settled(&handle, &event_log);
    fs::write(&trigger_file, "go").expect("trigger");
    wait_for_tool_status(&event_log, "call-shell-1", ToolCallStatus::Completed, 1);
    assert!(!handle.is_turn_active());
    assert!(handle.is_detached_active());
    handle.shutdown();

    // Completing a running tool while the turn is still open must not activate detached state.
    let open_log = Arc::new(Mutex::new(Vec::new()));
    let (_open_dir, open_trigger, open_handle) = start_handle(&open_log);
    open_handle
        .send_message("running_shell_done_while_turn_open".into())
        .expect("send open");
    wait_for_tool_status(&open_log, "call-open-1", ToolCallStatus::Completed, 1);
    assert!(open_handle.is_turn_active());
    assert!(!open_handle.is_detached_active());
    fs::write(&open_trigger, "go").expect("trigger open");
    wait_until_turn_settled(&open_handle, &open_log);
    assert!(!open_handle.is_detached_active());
    open_handle.shutdown();
}

#[test]
fn non_qualifying_tool_updates_do_not_activate_detached_continuation() {
    let cases = [
        (
            "unknown_or_repeat_done",
            "call-done-1",
            ToolCallStatus::Completed,
            2,
        ),
        (
            "ask_question_done",
            "call-q-1",
            ToolCallStatus::Completed,
            1,
        ),
        ("collab_done", "call-collab-1", ToolCallStatus::Completed, 1),
    ];
    for (prompt, call_id, expected_status, min_count) in cases {
        let event_log = Arc::new(Mutex::new(Vec::new()));
        let (_dir, trigger_file, handle) = start_handle(&event_log);
        handle.send_message(prompt.into()).expect("send");
        wait_until_turn_settled(&handle, &event_log);
        fs::write(&trigger_file, "go").expect("trigger");
        wait_for_tool_status(&event_log, call_id, expected_status, min_count);
        assert!(
            !handle.is_detached_active(),
            "{prompt} must not activate detached continuation"
        );
        handle.shutdown();
    }
}
