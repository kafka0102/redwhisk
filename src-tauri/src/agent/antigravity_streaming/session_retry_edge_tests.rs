//! Antigravity ACP 瞬时错误退避期门控与并发控制边界测试。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionHandle;
use super::session_retry_tests::{prompt_requests, start_retry_handle};
use super::session_test_support::{turn_completed_count, wait_until};
use super::transient_retry::{RETRY_CONTINUATION_PROMPT, TRANSIENT_ERROR_EXHAUSTED_CODE};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn wait_backoff_active(handle: &AntigravitySessionHandle) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !handle.is_retry_backoff_active() {
        assert!(
            Instant::now() < deadline,
            "retry backoff did not become active in time"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn pending_ask_question_blocks_auto_retry() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 10], &event_log);

    handle
        .send_message("ask_question_404".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert_eq!(turn_completed_count(&events), 1);
    assert_eq!(
        prompt_requests(&log_path),
        vec!["ask_question_404".to_string()]
    );
    handle.shutdown();
}

#[test]
fn subagent_not_found_does_not_retry_parent_turn() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 10], &event_log);

    handle
        .send_message("subagent_404".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert_eq!(turn_completed_count(&events), 1);
    assert_eq!(prompt_requests(&log_path), vec!["subagent_404".to_string()]);
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                subagent_id: Some(id),
                ..
            },
            ..
        } if id == "child-sess-1"
    )));
    handle.shutdown();
}

#[test]
fn cancel_turn_during_retry_backoff_immediately_cancels() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10_000], &event_log);

    handle
        .send_message("backoff_404".into())
        .expect("send prompt");
    wait_backoff_active(&handle);

    let start = Instant::now();
    AgentSessionHandle::cancel_turn(&handle).expect("cancel during backoff");
    let events = wait_until(Duration::from_secs(2), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. }))
    });
    assert!(start.elapsed() < Duration::from_secs(2));
    assert_eq!(turn_completed_count(&events), 0);
    assert_eq!(prompt_requests(&log_path), vec!["backoff_404".to_string()]);

    handle.send_message("recover_ok".into()).expect("next turn");
    let after = wait_until(Duration::from_secs(5), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });
    assert_eq!(turn_completed_count(&after), 1);
    handle.shutdown();
}

#[test]
fn steer_turn_during_retry_backoff_takes_over_without_retry_prompt() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10_000], &event_log);

    handle
        .send_message("backoff_404".into())
        .expect("send prompt");
    wait_backoff_active(&handle);

    let start = Instant::now();
    AgentSessionHandle::steer_turn(&handle, "user override".into(), Vec::new())
        .expect("steer during backoff");
    let events = wait_until(Duration::from_secs(2), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });
    assert!(start.elapsed() < Duration::from_secs(2));
    assert_eq!(turn_completed_count(&events), 1);
    assert!(!events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. })));

    let prompts = prompt_requests(&log_path);
    assert_eq!(
        prompts,
        vec!["backoff_404".to_string(), "user override".to_string()]
    );
    assert!(!prompts.iter().any(|p| p == RETRY_CONTINUATION_PROMPT));
    handle.shutdown();
}

#[test]
fn shutdown_during_retry_backoff_exits_promptly_without_turn_failed() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10_000], &event_log);

    handle
        .send_message("backoff_404".into())
        .expect("send prompt");
    wait_backoff_active(&handle);

    let start = Instant::now();
    handle.shutdown();
    std::thread::sleep(Duration::from_millis(80));
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(!handle.is_retry_backoff_active());
    assert_eq!(prompt_requests(&log_path), vec!["backoff_404".to_string()]);

    let events = event_log.lock().expect("events").clone();
    assert!(!events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. })));
    assert_eq!(turn_completed_count(&events), 0);
}

#[test]
fn non_end_turn_stop_reason_does_not_retry() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![10, 10], &event_log);

    handle
        .send_message("max_tokens_404".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
    });

    assert_eq!(
        prompt_requests(&log_path),
        vec!["max_tokens_404".to_string()]
    );
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::TurnCompleted {
            stop_reason: Some(reason),
            ..
        } if reason == "max_tokens"
    )));
    handle.shutdown();
}

#[test]
fn zero_retry_budget_fails_immediately_with_exhausted_code() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path) = start_retry_handle(dir.path(), vec![], &event_log);

    handle
        .send_message("always_404".into())
        .expect("send prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });

    assert_eq!(turn_completed_count(&events), 0);
    assert_eq!(prompt_requests(&log_path), vec!["always_404".to_string()]);
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::TurnFailed {
            error,
            code: Some(code),
            ..
        } if code == TRANSIENT_ERROR_EXHAUSTED_CODE
            && error.contains("antigravity transient error:")
            && !error.contains("automatic retries")
    )));
    handle.shutdown();
}

const ACTIVE_PROMPT_ERROR_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading

marker_path = "__MARKER__"
hold_event = threading.Event()

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1, "agentCapabilities": {}}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": "ag-err-1"}})
    elif method == "session/prompt":
        text = ((params.get("prompt") or [{}])[0]).get("text", "")
        if text == "hang_for_shutdown":
            with open(marker_path, "w", encoding="utf-8") as f:
                f.write("started")
            threading.Thread(target=lambda: hold_event.wait(30), daemon=True).start()
        elif text == "rpc_error":
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32000, "message": "transport error"}})
"#;

#[test]
fn shutdown_during_active_turn_does_not_emit_turn_failed() {
    for round in 0..5 {
        let dir = tempfile::tempdir().expect("temp");
        let marker = dir.path().join("prompt-started");
        let binary = super::session_test_support::write_script(
            dir.path(),
            "fake-agy-active-shutdown.py",
            &ACTIVE_PROMPT_ERROR_ACP_PY.replace("__MARKER__", &marker.to_string_lossy()),
        );
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let cfg =
            super::session_test_support::base_config(&binary, dir.path(), Arc::clone(&event_log));
        let handle = AntigravitySessionHandle::start(cfg).expect("start handle");
        handle
            .send_message("hang_for_shutdown".into())
            .expect("send hang prompt");

        let deadline = Instant::now() + Duration::from_secs(3);
        while !marker.exists() || !handle.is_turn_active() {
            assert!(
                Instant::now() < deadline,
                "active prompt did not start in round {round}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(20));

        handle.shutdown();
        std::thread::sleep(Duration::from_millis(120));

        let events = event_log.lock().expect("events").clone();
        assert!(
            !events
                .iter()
                .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. })),
            "shutdown during active turn must not emit TurnFailed (round {round}): {events:?}"
        );
    }
}

#[test]
fn non_shutdown_prompt_error_still_emits_turn_failed() {
    let dir = tempfile::tempdir().expect("temp");
    let marker = dir.path().join("unused");
    let binary = super::session_test_support::write_script(
        dir.path(),
        "fake-agy-rpc-error.py",
        &ACTIVE_PROMPT_ERROR_ACP_PY.replace("__MARKER__", &marker.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let cfg = super::session_test_support::base_config(&binary, dir.path(), Arc::clone(&event_log));
    let handle = AntigravitySessionHandle::start(cfg).expect("start handle");

    handle
        .send_message("rpc_error".into())
        .expect("send rpc_error prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });
    assert!(events.iter().any(|e| matches!(
        e,
        AgentStreamEvent::TurnFailed { error, .. } if error.contains("transport error")
    )));
    handle.shutdown();
}
