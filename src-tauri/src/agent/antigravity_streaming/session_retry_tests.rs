//! Antigravity ACP 瞬时错误自动重试与重试耗尽集成测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::{AntigravitySessionConfig, AntigravitySessionHandle};
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use super::transient_retry::{RETRY_CONTINUATION_PROMPT, TRANSIENT_ERROR_EXHAUSTED_CODE};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, AgentUsage, SessionTokenMerge,
};

const RETRY_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading

log_path = "__LOG__"
io_lock = threading.Lock()
state_lock = threading.Lock()
remaining_steps = []
cancel_event = threading.Event()

def append_log(raw):
    with io_lock:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(raw + "\n")

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def emit_update(session_id, update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session_id, "update": update}})

def emit_msg(msg_id, text, session_id="ag-retry-1"):
    emit_update(session_id, {"sessionUpdate": "agent_message_chunk", "messageId": msg_id, "content": {"type": "text", "text": text}})

def finish_step(msg_id, step):
    if step == "404_with_partial":
        emit_msg("msg-1", "partial answer\n")
        emit_msg("msg-1", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 100, "outputTokens": 10, "cachedReadTokens": 20, "cachedWriteTokens": 5, "totalTokens": 115}}})
    elif step == "ok_after_partial":
        emit_msg("msg-1", "resumed answer")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "usage": {"inputTokens": 200, "outputTokens": 30, "cachedReadTokens": 40, "cachedWriteTokens": 0, "totalTokens": 230}}})
    elif step == "net_err":
        emit_msg("msg-1", "\n⚠ There was a network issue connecting to the server, please try again.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif step == "503_err":
        emit_msg("msg-1", "\n⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available)\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif step == "404_only":
        emit_msg("msg-1", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif step == "ok_recovered":
        emit_msg("msg-ok", "recovered ok")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

def handle_prompt(msg_id, prompt_text):
    global remaining_steps
    if "transient backend error" in prompt_text:
        with state_lock:
            step = remaining_steps.pop(0) if remaining_steps else "ok_recovered"
        finish_step(msg_id, step)
    elif prompt_text == "not_found_once":
        with state_lock:
            remaining_steps = ["ok_after_partial"]
        finish_step(msg_id, "404_with_partial")
    elif prompt_text == "flaky_net_then_503":
        with state_lock:
            remaining_steps = ["503_err", "ok_recovered"]
        finish_step(msg_id, "net_err")
    elif prompt_text == "always_404":
        with state_lock:
            remaining_steps = ["404_only", "404_only", "404_only"]
        finish_step(msg_id, "404_only")
    elif prompt_text == "quota_warning":
        emit_msg("msg-q", "\n⚠ Third-party quota reached. Please switch to Gemini models.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif prompt_text == "ask_question_404":
        emit_update("ag-retry-1", {
            "sessionUpdate": "tool_call",
            "toolCallId": "call-q-1",
            "name": "ask_question",
            "status": "pending",
            "rawInput": {"questions": [{"question": "pick?"}]},
        })
        finish_step(msg_id, "404_only")
    elif prompt_text == "subagent_404":
        emit_msg("msg-child", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n", session_id="child-sess-1")
        emit_msg("msg-parent", "parent finished normally", session_id="ag-retry-1")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif prompt_text == "backoff_404":
        with state_lock:
            remaining_steps = ["ok_recovered"]
        finish_step(msg_id, "404_only")
    elif prompt_text == "max_tokens_404":
        emit_msg("msg-1", "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "max_tokens"}})
    else:
        emit_msg("msg-final", f"echo:{prompt_text}")
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    append_log(raw)
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1, "agentCapabilities": {"promptCapabilities": {"image": True}}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "ag-retry-1"}})
    elif method == "session/cancel":
        cancel_event.set()
    elif method == "session/prompt":
        text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, text), daemon=True).start()
"#;

pub(super) fn start_retry_handle(
    dir: &Path,
    delays_ms: Vec<u64>,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (AntigravitySessionHandle, PathBuf) {
    let log_path = dir.join("retry-traffic.jsonl");
    let binary = write_script(
        dir,
        "fake-agy-retry.py",
        &RETRY_ACP_PY.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let mut cfg: AntigravitySessionConfig = base_config(&binary, dir, Arc::clone(event_log));
    cfg.transient_retry_delays_ms = Some(delays_ms);
    let handle = AntigravitySessionHandle::start(cfg).expect("start antigravity session");
    (handle, log_path)
}

pub(super) fn prompt_requests(log_path: &Path) -> Vec<String> {
    fs::read_to_string(log_path)
        .expect("read traffic")
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|val| val.get("method").and_then(|m| m.as_str()) == Some("session/prompt"))
        .filter_map(|val| {
            val.pointer("/params/prompt/0/text")
                .and_then(|t| t.as_str())
                .map(str::to_string)
        })
        .collect()
}

#[test]
fn retries_not_found_and_completes_single_turn_with_merged_usage() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 20], &event_log);

    handle
        .send_message("not_found_once".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert_eq!(turn_completed_count(&events), 1);
    assert!(!events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. })));

    let prompts = prompt_requests(&log_path);
    assert_eq!(
        prompts,
        vec![
            "not_found_once".to_string(),
            RETRY_CONTINUATION_PROMPT.to_string()
        ]
    );

    // 不向时间线发射伪 UserMessage，仅保留用户原始提问。
    let user_msgs: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { text, .. },
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(user_msgs, vec!["not_found_once"]);

    // 续跑文本因 begin_steer 分段带 `-s1` 后缀，避免粘进 `⚠ NOT_FOUND` 卡片。
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text,
                message_id: Some(id),
                subagent_id: None,
            },
            ..
        } if id == "msg-1-s1" && text.as_str() == "resumed answer"
    )));

    // 合并前后两次尝试的 Token 用量。
    let completed_usage = events.iter().rev().find_map(|e| match e {
        AgentStreamEvent::TurnCompleted { usage, .. } => usage.clone(),
        _ => None,
    });
    assert_eq!(
        completed_usage,
        Some(AgentUsage {
            input_tokens: Some(300),
            output_tokens: Some(40),
            context_window_max_tokens: None,
            context_window_used_tokens: Some(345),
            session_token_input: Some(305),
            session_token_output: Some(40),
            session_token_cache: Some(60),
            session_token_merge: SessionTokenMerge::TurnCommit,
        })
    );
    handle.shutdown();
}

#[test]
fn retries_network_issue_and_503_across_multiple_attempts() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![5, 5, 5], &event_log);

    handle
        .send_message("flaky_net_then_503".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert_eq!(turn_completed_count(&events), 1);
    assert_eq!(prompt_requests(&log_path).len(), 3);
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        } if text.as_str() == "recovered ok"
    )));
    handle.shutdown();
}

#[test]
fn exhausted_retries_emit_turn_failed_and_allow_next_turn() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 10], &event_log);

    handle
        .send_message("always_404".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });

    assert_eq!(turn_completed_count(&events), 0);
    assert_eq!(prompt_requests(&log_path).len(), 3);
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::TurnFailed {
            error,
            code: Some(code),
            ..
        } if code == TRANSIENT_ERROR_EXHAUSTED_CODE
            && error.contains("2 automatic retries")
            && error.contains("NOT_FOUND (code 404)")
    )));

    // 重试耗尽后不关闭长驻进程，用户仍可继续发送下一轮消息。
    handle.send_message("recover_ok".into()).expect("next turn");
    let after = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });
    assert_eq!(turn_completed_count(&after), 1);
    handle.shutdown();
}

#[test]
fn non_retryable_quota_warning_does_not_retry() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 10], &event_log);

    handle
        .send_message("quota_warning".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert_eq!(turn_completed_count(&events), 1);
    assert_eq!(
        prompt_requests(&log_path),
        vec!["quota_warning".to_string()]
    );
    handle.shutdown();
}
