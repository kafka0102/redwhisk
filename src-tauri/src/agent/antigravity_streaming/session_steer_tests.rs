//! Antigravity ACP 运行中 Turn 插入（steer）端到端测试（AC-1 ~ AC-3）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionHandle;
use super::session_subagent_test_support::{
    has_roster_status, init_cli_db, upsert_child, write_flex_acp_wrapper,
};
use super::session_test_support::{
    base_config, timeline_texts, turn_completed_count, wait_until, write_script,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, AgentUsage, SessionTokenMerge, SubagentRosterStatus,
};

const STEER_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time
log_path, done_path, image_cap = "__LOG__", "__DONE__", __IMAGE_CAP__
cancel_event, keep_alive, io_lock = threading.Event(), threading.Event(), threading.Lock()
has_pending_pipe_close = False

def append_file(path, text):
    with io_lock:
        with open(path, "a", encoding="utf-8") as f: f.write(text + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()

def emit_update(update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-steer-1", "update": update}})

def wait_file(path):
    while not os.path.exists(path): time.sleep(0.01)

def handle_prompt(msg_id, text):
    if text.startswith("hold_step1:"):
        _, gate, with_win = text.split(":", 2)
        if with_win == "win": emit_update({"sessionUpdate": "usage_update", "used": 12000, "size": 200000})
        emit_update({"sessionUpdate": "agent_thought_chunk", "messageId": "th-1", "content": {"type": "text", "text": "think 1"}})
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-1", "content": {"type": "text", "text": "part 1"}})
        wait_file(gate)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 1000, "outputTokens": 40, "cachedReadTokens": 200, "cachedWriteTokens": 50, "totalTokens": 1090}}})
        append_file(done_path, f"done:{msg_id}")
    elif text.startswith("steer_step2:"):
        emit_update({"sessionUpdate": "agent_thought_chunk", "messageId": "th-1", "content": {"type": "text", "text": "think 2"}})
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-1", "content": {"type": "text", "text": "part 2"}})
        wait_file(text.split(":", 1)[1])
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 2000, "outputTokens": 60, "cachedReadTokens": 500, "cachedWriteTokens": 0, "totalTokens": 2060}}})
        append_file(done_path, f"done:{msg_id}")
    elif text.startswith("steer_final:"):
        _, gate, mode = text.split(":", 2)
        wait_file(gate)
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-1", "content": {"type": "text", "text": "final part"}})
        res = {"stopReason": "end_turn"}
        if mode == "with_usage": res["usage"] = {"inputTokens": 500, "outputTokens": 25, "cachedReadTokens": 100, "cachedWriteTokens": 0, "totalTokens": 525}
        send({"jsonrpc": "2.0", "id": msg_id, "result": res})
    elif text.startswith("steer_error:"):
        wait_file(text.split(":", 1)[1])
        send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32000, "message": "steer upstream failed"}})
    elif text == "wait_cancel":
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-c", "content": {"type": "text", "text": "working"}})
        cancel_event.wait(timeout=10)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "cancelled"}})
    elif text.startswith("close_stdin:"):
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-pipe", "content": {"type": "text", "text": "pipe ready"}})
        os.close(0)
        wait_file(text.split(":", 1)[1])
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        keep_alive.set()
    else:
        emit_update({"sessionUpdate": "agent_message_chunk", "messageId": "msg-q", "content": {"type": "text", "text": "quick"}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

try:
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw: continue
        msg = json.loads(raw); append_file(log_path, raw)
        method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
        if method == "initialize":
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1, "agentCapabilities": {"promptCapabilities": {"image": image_cap}}}})
        elif method == "session/new":
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "ag-steer-1"}})
        elif method == "session/cancel": cancel_event.set()
        elif method == "session/prompt":
            prompt_text = ((params.get("prompt") or [{}])[0]).get("text", "")
            if prompt_text.startswith("close_stdin:"): has_pending_pipe_close = True
            threading.Thread(target=handle_prompt, args=(msg_id, prompt_text), daemon=True).start()
except (OSError, ValueError):
    pass
if has_pending_pipe_close: keep_alive.wait(timeout=10)
"#;

pub(super) fn start_handle(
    dir: &Path,
    image_cap: bool,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (AntigravitySessionHandle, PathBuf, PathBuf) {
    let (log_path, done_path) = (dir.join("traffic.jsonl"), dir.join("done.log"));
    let script = STEER_ACP_PY
        .replace("__LOG__", &log_path.to_string_lossy())
        .replace("__DONE__", &done_path.to_string_lossy())
        .replace("__IMAGE_CAP__", if image_cap { "True" } else { "False" });
    let binary = write_script(dir, "fake-agy-steer.py", &script);
    let handle = AntigravitySessionHandle::start(base_config(&binary, dir, Arc::clone(event_log)))
        .expect("start antigravity session");
    (handle, log_path, done_path)
}

pub(super) fn send_ok(h: &dyn AgentSessionHandle, text: impl Into<String>) {
    h.send_message(text.into(), Vec::new()).expect("send ok");
}

pub(super) fn steer_ok(h: &dyn AgentSessionHandle, text: impl Into<String>) {
    h.steer_turn(text.into(), Vec::new()).expect("steer ok");
}

pub(super) fn wait_file_lines(path: &Path, expected: usize) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while fs::read_to_string(path).map_or(0, |s| s.lines().count()) < expected {
        assert!(Instant::now() < deadline, "file {path:?} timeout");
        std::thread::sleep(Duration::from_millis(15));
    }
}

pub(super) fn wait_assistant(
    events: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    target: &str,
    min_count: usize,
) {
    wait_until(Duration::from_secs(5), events, |evts| {
        timeline_texts(evts, "assistant")
            .iter()
            .filter(|t| *t == target)
            .count()
            >= min_count
    });
}

pub(super) fn wait_completed(
    events: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    min: usize,
) -> Vec<AgentStreamEvent> {
    wait_until(Duration::from_secs(5), events, |evts| {
        turn_completed_count(evts) >= min
    })
}

pub(super) fn last_completed_usage(events: &[AgentStreamEvent]) -> Option<AgentUsage> {
    events.iter().rev().find_map(|e| match e {
        AgentStreamEvent::TurnCompleted { usage, .. } => usage.clone(),
        _ => None,
    })
}

fn assistant_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|e| match e {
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

fn user_items(events: &[AgentStreamEvent]) -> Vec<(Option<String>, String)> {
    events
        .iter()
        .filter_map(|e| match e {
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

#[test]
fn consecutive_steers_emit_user_messages_keep_active_accumulate_usage_and_isolate_segments() {
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, done_path) = start_handle(temp.path(), true, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    // Turn 1：无 usage_update 且最终请求也携带 usage，校验与旧请求累加（含 totalTokens）。
    let (both_old, both_final) = (
        temp.path().join("both-old.gate"),
        temp.path().join("both-final.gate"),
    );
    send_ok(h, format!("hold_step1:{}:nowin", both_old.display()));
    wait_assistant(&event_log, "part 1", 1);
    steer_ok(
        h,
        format!("steer_final:{}:with_usage", both_final.display()),
    );
    fs::write(&both_old, b"go").expect("release both old");
    wait_file_lines(&done_path, 1);
    std::thread::sleep(Duration::from_millis(80));
    assert!(handle.is_turn_active());
    fs::write(&both_final, b"go").expect("release both final");
    let merged = last_completed_usage(&wait_completed(&event_log, 1)).expect("merged usage");
    assert_eq!(
        (merged.input_tokens, merged.output_tokens),
        (Some(1500), Some(65))
    );
    assert_eq!(
        (
            merged.session_token_input,
            merged.session_token_output,
            merged.session_token_cache
        ),
        (Some(1550), Some(65), Some(300))
    );
    assert_eq!(merged.context_window_used_tokens, Some(1615));

    // Turn 2：连续插入 2 条，旧请求返回不收口，最终无 usage 时保留旧累加与 usage_update 窗口占用。
    let (old_gate, final_gate) = (temp.path().join("old.gate"), temp.path().join("final.gate"));
    send_ok(h, format!("hold_step1:{}:win", old_gate.display()));
    wait_assistant(&event_log, "part 1", 2);
    steer_ok(h, format!("steer_step2:{}", old_gate.display()));
    wait_assistant(&event_log, "part 2", 1);
    steer_ok(h, format!("steer_final:{}:no_usage", final_gate.display()));

    let mid = wait_until(Duration::from_secs(5), &event_log, |evts| {
        user_items(evts).len() == 5
    });
    let ids: Vec<String> = user_items(&mid)[2..]
        .iter()
        .map(|(id, _)| id.clone().expect("id"))
        .collect();
    assert!(ids[0] != ids[1] && ids[1] != ids[2] && ids[0] != ids[2]);
    assert_eq!(
        mid.iter()
            .filter(|e| matches!(e, AgentStreamEvent::TurnStarted { .. }))
            .count(),
        2
    );

    fs::write(&old_gate, b"go").expect("release old gate");
    wait_file_lines(&done_path, 3);
    std::thread::sleep(Duration::from_millis(80));
    assert!(handle.is_turn_active());
    assert!(h.send_message("busy".into(), Vec::new()).is_err());
    {
        let cur = event_log.lock().expect("lock");
        assert_eq!(turn_completed_count(&cur), 1);
        assert!(!cur.iter().any(|e| matches!(
            e,
            AgentStreamEvent::TurnCanceled { .. } | AgentStreamEvent::TurnFailed { .. }
        )));
    }

    fs::write(&final_gate, b"go").expect("release final gate");
    let final_events = wait_completed(&event_log, 2);
    assert!(!handle.is_turn_active());
    assert_eq!(turn_completed_count(&final_events), 2);
    assert_eq!(
        &assistant_items(&final_events)[2..],
        &[
            (Some("msg-1".into()), "part 1".into()),
            (Some("msg-1-s1".into()), "part 2".into()),
            (Some("msg-1-s2".into()), "final part".into()),
        ]
    );
    assert_eq!(
        &timeline_texts(&final_events, "reasoning")[1..],
        &["think 1", "think 2"]
    );

    let u = last_completed_usage(&final_events).expect("TurnCompleted usage");
    assert_eq!((u.input_tokens, u.output_tokens), (Some(3000), Some(100)));
    assert_eq!(
        (
            u.session_token_input,
            u.session_token_output,
            u.session_token_cache
        ),
        (Some(3050), Some(100), Some(700))
    );
    assert_eq!(
        (u.context_window_used_tokens, u.context_window_max_tokens),
        (Some(12000), Some(200000))
    );
    assert_eq!(u.session_token_merge, SessionTokenMerge::TurnCommit);

    let prompt_count = fs::read_to_string(&log_path)
        .expect("traffic")
        .lines()
        .filter(|l| {
            l.contains("\"method\":\"session/prompt\"")
                && l.contains("\"sessionId\":\"ag-steer-1\"")
        })
        .count();
    assert_eq!(prompt_count, 5);
    handle.shutdown();
}

#[test]
fn steer_without_active_parent_turn_returns_no_steerable_turn() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("subagent-idle.jsonl");
    let binary = write_flex_acp_wrapper(temp.path(), "fake-sub.sh", &log_path, &[]);
    let (_, conn) = init_cli_db(temp.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");
    let h: &dyn AgentSessionHandle = &handle;

    // 1. 初始空闲 & 普通 Turn 已完成后均返回 NoSteerableTurn
    assert!(matches!(
        h.steer_turn("idle steer".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));
    send_ok(h, "done turn");
    wait_completed(&event_log, 1);
    assert!(matches!(
        h.steer_turn("after done".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    // 2. 主 Turn 已结束但仍有子智能体在跑，同样返回 NoSteerableTurn
    send_ok(h, "start solo");
    upsert_child(
        &conn,
        "child-running",
        "parent-sess-1",
        Some("Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    let settled = wait_until(Duration::from_secs(5), &event_log, |evts| {
        has_roster_status(evts, "child-running", SubagentRosterStatus::Running)
            && turn_completed_count(evts) >= 2
    });
    let user_count_before = user_items(&settled).len();
    assert!(matches!(
        h.steer_turn("after parent done".into(), Vec::new()),
        Err(AgentSessionError::NoSteerableTurn)
    ));

    let traffic = fs::read_to_string(&log_path).expect("traffic");
    assert!(
        !traffic.contains("idle steer")
            && !traffic.contains("after done")
            && !traffic.contains("after parent done")
    );
    assert_eq!(
        user_items(&event_log.lock().expect("lock")).len(),
        user_count_before
    );
    handle.shutdown();
}

#[test]
fn steer_with_unsupported_image_and_write_failure_do_not_pollute_turn() {
    let temp = tempfile::tempdir().expect("temp");
    let png = temp.path().join("shot.png");
    fs::write(&png, b"\x89PNG").expect("png");
    let img_att = AgentMessageAttachment {
        path: png.to_string_lossy().into_owned(),
        display_name: "shot.png".into(),
        kind: AgentAttachmentKind::Image,
    };

    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _) = start_handle(temp.path(), false, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    // 空闲状态优先 NoSteerableTurn；活跃状态拒发 SteerRejected 且不推进代际。
    assert!(matches!(
        h.steer_turn("idle img".into(), vec![img_att.clone()]),
        Err(AgentSessionError::NoSteerableTurn)
    ));
    let gate = temp.path().join("img.gate");
    send_ok(h, format!("hold_step1:{}:nowin", gate.display()));
    wait_assistant(&event_log, "part 1", 1);
    let err = h
        .steer_turn("active img".into(), vec![img_att])
        .expect_err("reject unsupported image");
    assert!(
        matches!(err, AgentSessionError::SteerRejected(_)),
        "{err:?}"
    );

    steer_ok(h, format!("steer_final:{}:no_usage", gate.display()));
    fs::write(&gate, b"go").expect("release");
    let events = wait_completed(&event_log, 1);
    assert!(!timeline_texts(&events, "user")
        .iter()
        .any(|t| t == "active img"));
    assert!(assistant_items(&events).contains(&(Some("msg-1-s1".into()), "final part".into())));
    assert!(!fs::read_to_string(&log_path)
        .expect("log")
        .contains("active img"));
    handle.shutdown();

    // 写入失败（stdin 关闭但主 Turn 仍活跃）：返回 SteerRejected，不发 UserMessage、不污染代际。
    let temp2 = tempfile::tempdir().expect("temp2");
    let log2 = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle2, _, _) = start_handle(temp2.path(), true, &log2);
    let h2: &dyn AgentSessionHandle = &handle2;
    let pipe_gate = temp2.path().join("pipe.gate");
    send_ok(h2, format!("close_stdin:{}", pipe_gate.display()));
    wait_assistant(&log2, "pipe ready", 1);

    let write_err = h2
        .steer_turn("lost steer".into(), Vec::new())
        .expect_err("broken stdin must fail");
    assert!(
        matches!(write_err, AgentSessionError::SteerRejected(_)),
        "{write_err:?}"
    );
    assert!(!timeline_texts(&log2.lock().expect("lock"), "user")
        .iter()
        .any(|t| t == "lost steer"));

    fs::write(&pipe_gate, b"go").expect("release pipe");
    wait_completed(&log2, 1);
    handle2.shutdown();
}

#[test]
fn steer_then_cancel_and_steer_error_settle_properly() {
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, done_path) = start_handle(temp.path(), true, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("cancel.gate");
    send_ok(h, format!("hold_step1:{}:nowin", gate.display()));
    wait_assistant(&event_log, "part 1", 1);
    steer_ok(h, "wait_cancel");
    wait_assistant(&event_log, "working", 1);
    fs::write(&gate, b"go").expect("release superseded prompt");

    h.cancel_turn().expect("cancel after steer");
    let cancelled = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. }))
    });
    assert_eq!(turn_completed_count(&cancelled), 0);
    assert!(fs::read_to_string(&log_path)
        .expect("log")
        .contains("\"method\":\"session/cancel\""));

    let (err_gate1, err_gate2) = (temp.path().join("err1.gate"), temp.path().join("err2.gate"));
    send_ok(h, format!("hold_step1:{}:nowin", err_gate1.display()));
    wait_assistant(&event_log, "part 1", 2);
    steer_ok(h, format!("steer_error:{}", err_gate2.display()));
    fs::write(&err_gate1, b"go").expect("release superseded step1");
    wait_file_lines(&done_path, 2);
    fs::write(&err_gate2, b"go").expect("release steer error");
    let failed = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });
    assert!(failed.iter().any(|e| matches!(
        e, AgentStreamEvent::TurnFailed { error, .. } if error.contains("steer upstream failed")
    )));
    assert_eq!(turn_completed_count(&failed), 0);

    // 后续新轮无 usage 时，不会继承被失败打断的 carried usage。
    send_ok(h, "quick");
    assert!(last_completed_usage(&wait_completed(&event_log, 1)).is_none());
    handle.shutdown();
}
