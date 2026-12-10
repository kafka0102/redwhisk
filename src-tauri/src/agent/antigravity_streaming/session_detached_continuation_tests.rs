//! Antigravity ACP 无在途 RPC 后台续跑（Detached Continuation）端到端集成测试。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::{AntigravitySessionConfig, AntigravitySessionHandle};
use super::session_subagent_test_support::{
    has_roster_status, init_cli_db, upsert_child, wait_for_rpc_method,
};
use super::session_test_support::{
    base_config, timeline_texts, turn_completed_count, wait_until, write_script,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::{AgentStreamEvent, SubagentRosterStatus};

const DETACHED_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time

log_path = "__LOG__"
io_lock = threading.Lock()
parent_id = os.environ.get("FAKE_PARENT_ID", "parent-det-1")
trigger_file = os.environ.get("FAKE_TRIGGER_FILE", "")
crash_file = os.environ.get("FAKE_CRASH_FILE", "")

def append_log(obj):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(obj) + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def emit_update(sess_id, update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sess_id, "update": update}})

def emit_msg(sess_id, msg_id, text):
    emit_update(sess_id, {"sessionUpdate": "agent_message_chunk", "messageId": msg_id, "content": {"type": "text", "text": text}})

def wait_file(path, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if path and os.path.exists(path):
            return True
        time.sleep(0.015)
    return False

def handle_prompt(msg_id, prompt_text):
    if prompt_text == "detached_bg":
        emit_msg(parent_id, "m-1", "started bg\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        time.sleep(0.05)
        emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "bg-shell-1", "name": "shell", "status": "in_progress"})
        emit_update(parent_id, {"sessionUpdate": "tool_call_update", "toolCallId": "bg-shell-1", "status": "completed"})
        emit_update(parent_id, {"sessionUpdate": "agent_thought_chunk", "messageId": "th-1", "content": {"type": "text", "text": "bg finished"}})
        emit_msg(parent_id, "m-1", "bg done")
    elif prompt_text == "detached_crash":
        emit_msg(parent_id, "m-1", "before\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        time.sleep(0.05)
        emit_msg(parent_id, "m-1", "continuing detached")
        if wait_file(crash_file):
            sys.stderr.write("detached crash boom\n")
            sys.stderr.flush()
            os._exit(1)
    elif prompt_text == "backoff_self_recover":
        emit_msg(parent_id, "m-404", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 100, "outputTokens": 10, "cachedReadTokens": 20}}})
        if wait_file(trigger_file):
            emit_update(parent_id, {"sessionUpdate": "tool_call_update", "toolCallId": "bg-1", "status": "completed"})
            emit_update(parent_id, {"sessionUpdate": "agent_thought_chunk", "messageId": "th-rec", "content": {"type": "text", "text": "resuming"}})
            emit_msg(parent_id, "m-rec", "self recovered!")
    elif prompt_text == "backoff_with_noise":
        emit_msg(parent_id, "m-404", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        time.sleep(0.02)
        emit_msg("child-noise", "c-1", "child chatter")
        emit_update(parent_id, {"sessionUpdate": "usage_update", "used": 200, "size": 1000})
        emit_msg(parent_id, "m-404", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
    elif "transient backend error" in prompt_text:
        emit_msg(parent_id, "m-retry", "retried ok")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    else:
        emit_msg(parent_id, "m-ok", f"echo:{prompt_text}")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    append_log(msg)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": parent_id}})
    elif method in ("session/load", "session/resume"):
        sid = params.get("sessionId")
        emit_msg(sid, f"m-load-{sid}", f"loaded:{sid}")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": sid}})
    elif method == "session/prompt":
        text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, text), daemon=True).start()
"#;

pub(super) fn start_detached_handle(
    dir: &Path,
    envs: &[(&str, &str)],
    delays_ms: Option<Vec<u64>>,
    quiet_window_ms: Option<u64>,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (
    AntigravitySessionHandle,
    PathBuf,
    PathBuf,
    rusqlite::Connection,
) {
    let (cli_dir, conn) = init_cli_db(dir);
    upsert_child(
        &conn,
        "parent-det-1",
        "",
        Some("Root"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    let log_path = dir.join("detached-traffic.jsonl");
    let py_path = write_script(
        dir,
        "fake-agy-detached.py",
        &DETACHED_ACP_PY.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let mut lines = vec!["#!/usr/bin/env bash".to_string()];
    for (k, v) in envs {
        lines.push(format!("export {k}='{v}'"));
    }
    lines.push(format!("exec python3 '{}'", py_path.to_string_lossy()));
    let binary = write_script(dir, "fake-agy-detached.sh", &lines.join("\n"));

    let mut cfg: AntigravitySessionConfig = base_config(&binary, dir, Arc::clone(event_log));
    cfg.subagent_poll_interval_ms = Some(20);
    cfg.transient_retry_delays_ms = delays_ms;
    cfg.detached_quiet_window_ms = quiet_window_ms;
    let handle = AntigravitySessionHandle::start(cfg).expect("start handle");
    (handle, log_path, cli_dir, conn)
}

pub(super) fn append_transcript_usage(
    cli_dir: &Path,
    conv_id: &str,
    input: u64,
    output: u64,
    cache: u64,
) {
    let logs_dir = cli_dir
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&logs_dir).expect("create transcript logs dir");
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs_dir.join("transcript.jsonl"))
        .expect("open transcript.jsonl");
    writeln!(
        file,
        "{}",
        serde_json::json!({
            "input_tokens": input,
            "output_tokens": output,
            "cache_read_tokens": cache,
        })
    )
    .expect("write usage line");
}

pub(super) fn detached_completion_events(events: &[AgentStreamEvent]) -> Vec<&AgentStreamEvent> {
    events
        .iter()
        .filter(|e| {
            matches!(
                e,
                AgentStreamEvent::TurnCompleted {
                    stop_reason: None,
                    ..
                }
            )
        })
        .collect()
}

pub(super) fn wait_detached_active(handle: &AntigravitySessionHandle) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !handle.is_detached_active() {
        assert!(
            Instant::now() < deadline,
            "detached continuation did not activate in time"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn detached_continuation_waits_for_tree_idle_and_settles_with_subagent_and_usage() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, cli_dir, conn) =
        start_detached_handle(dir.path(), &[], None, Some(40), &event_log);

    handle.send_message("detached_bg".into()).expect("prompt");
    wait_detached_active(&handle);

    // 续跑期新增子智能体并写入整树用量，验证重新唤醒了 watcher。
    upsert_child(
        &conn,
        "det-child-1",
        "parent-det-1",
        Some("Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "02",
    );
    append_transcript_usage(&cli_dir, "parent-det-1", 300, 40, 50);
    append_transcript_usage(&cli_dir, "det-child-1", 120, 20, 10);

    wait_for_rpc_method(&log_path, "det-child-1", "session/load");
    let before_idle = wait_until(Duration::from_secs(2), &event_log, |evts| {
        has_roster_status(evts, "det-child-1", SubagentRosterStatus::Running)
    });
    // 父/子树仍 RUNNING 时，绝不能提前发第二个 TurnCompleted。
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(detached_completion_events(&before_idle).len(), 0);
    assert_eq!(
        detached_completion_events(&event_log.lock().expect("lock")).len(),
        0
    );

    upsert_child(
        &conn,
        "det-child-1",
        "parent-det-1",
        Some("Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "03",
    );
    upsert_child(
        &conn,
        "parent-det-1",
        "",
        Some("Root"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "04",
    );

    let after_idle = wait_until(Duration::from_secs(3), &event_log, |evts| {
        !detached_completion_events(evts).is_empty()
    });
    assert_eq!(turn_completed_count(&after_idle), 1);
    let synthetic = detached_completion_events(&after_idle);
    assert_eq!(synthetic.len(), 1);
    match synthetic[0] {
        AgentStreamEvent::TurnCompleted {
            usage: Some(usage), ..
        } => {
            assert_eq!(usage.session_token_input, Some(420));
            assert_eq!(usage.session_token_output, Some(60));
            assert_eq!(usage.session_token_cache, Some(60));
        }
        other => panic!("expected TurnCompleted with usage, got {other:?}"),
    }
    assert!(!handle.is_detached_active());
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(
        detached_completion_events(&event_log.lock().expect("lock")).len(),
        1
    );
    handle.shutdown();
}

#[test]
fn detached_continuation_does_not_settle_while_child_still_running() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, _, _, conn) = start_detached_handle(dir.path(), &[], None, Some(40), &event_log);

    upsert_child(
        &conn,
        "det-child-2",
        "parent-det-1",
        Some("Schedule Watcher"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        "02",
    );
    handle.send_message("detached_bg".into()).expect("prompt");
    wait_detached_active(&handle);

    // 根会话变成 IDLE，但子会话仍 not_fully_idle = 1 → 必须保持运行不收口。
    upsert_child(
        &conn,
        "parent-det-1",
        "",
        Some("Root"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "03",
    );
    std::thread::sleep(Duration::from_millis(200));
    assert!(handle.is_detached_active());
    assert_eq!(
        detached_completion_events(&event_log.lock().expect("lock")).len(),
        0
    );

    upsert_child(
        &conn,
        "det-child-2",
        "parent-det-1",
        Some("Schedule Watcher"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "04",
    );
    wait_until(Duration::from_secs(3), &event_log, |evts| {
        !detached_completion_events(evts).is_empty()
    });
    handle.shutdown();
}

#[test]
fn cancel_turn_during_detached_continuation_cancels_parent_and_allows_next_turn() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _, _) =
        start_detached_handle(dir.path(), &[], None, Some(5_000), &event_log);

    handle.send_message("detached_bg".into()).expect("prompt");
    wait_detached_active(&handle);

    AgentSessionHandle::cancel_turn(&handle).expect("cancel detached continuation");
    assert!(!handle.is_detached_active());
    wait_for_rpc_method(&log_path, "parent-det-1", "session/cancel");
    let canceled = wait_until(Duration::from_secs(2), &event_log, |evts| {
        evts.iter().any(|e| {
            matches!(
                e,
                AgentStreamEvent::TurnCanceled {
                    turn_id: Some(_),
                    reason,
                } if reason == "user_canceled"
            )
        })
    });
    assert_eq!(detached_completion_events(&canceled).len(), 0);

    handle.send_message("recover_ok".into()).expect("next turn");
    let after = wait_until(Duration::from_secs(2), &event_log, |evts| {
        turn_completed_count(evts) >= 2
    });
    assert!(timeline_texts(&after, "assistant")
        .iter()
        .any(|text| text.contains("echo:recover_ok")));
    handle.shutdown();
}

#[test]
fn new_send_message_during_detached_continuation_clears_old_detached_state() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, _, _, _) = start_detached_handle(dir.path(), &[], None, Some(20), &event_log);

    handle.send_message("detached_bg".into()).expect("prompt");
    wait_detached_active(&handle);

    assert!(matches!(
        AgentSessionHandle::steer_turn(&handle, "steer".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    handle
        .send_message("new_turn_msg".into())
        .expect("start new turn");
    assert!(!handle.is_detached_active());
    let events = wait_until(Duration::from_secs(2), &event_log, |evts| {
        turn_completed_count(evts) >= 2
    });
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(detached_completion_events(&events).len(), 0);
    assert!(timeline_texts(&events, "assistant")
        .iter()
        .any(|text| text.contains("echo:new_turn_msg")));
    handle.shutdown();
}

#[test]
fn process_exit_during_detached_continuation_emits_turn_failed() {
    let dir = tempfile::tempdir().expect("temp");
    let crash_file = dir.path().join("crash.flag");
    let crash_str = crash_file.to_string_lossy().into_owned();
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, _, _, _) = start_detached_handle(
        dir.path(),
        &[("FAKE_CRASH_FILE", &crash_str)],
        None,
        Some(5_000),
        &event_log,
    );

    handle
        .send_message("detached_crash".into())
        .expect("prompt");
    wait_detached_active(&handle);

    fs::write(&crash_file, "boom").expect("trigger crash");
    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::TurnFailed {
            turn_id: Some(_),
            error,
            ..
        } if error.contains("detached crash boom")
    )));
    handle.shutdown();
}
