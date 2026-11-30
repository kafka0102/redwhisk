//! Antigravity 取消与失败测试：`cancel_turn` 正常取消/空闲返回 `NoInterruptibleTurn`、prompt 错误收口。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::AgentStreamEvent;

const CANCEL_ACP: &str = r#"#!/usr/bin/env bash
log="__LOG__"
prompt_open=0
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "$line" ]] && continue
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-cancel-1"}}\n' "$id"
      ;;
    session/prompt)
      if [[ "$prompt_open" -eq 0 ]]; then
        prompt_open=1
        while [[ ! -f "__CANCEL_SEEN__" ]]; do
          if ! IFS= read -r next_line; then
            exit 0
          fi
          printf '%s\n' "$next_line" >> "$log"
          if printf '%s' "$next_line" | grep -q '"method":"session/cancel"'; then
            touch "__CANCEL_SEEN__"
            break
          fi
        done
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"cancelled"}}\n' "$id"
      else
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      fi
      ;;
    session/cancel)
      touch "__CANCEL_SEEN__"
      ;;
  esac
done
"#;

#[test]
fn cancel_turn_notifies_acp_and_settles_as_turn_canceled() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("cancel.log");
    let cancel_seen = temp.path().join("cancel-seen");
    let binary = write_script(
        temp.path(),
        "fake-cancel.sh",
        &CANCEL_ACP
            .replace("__LOG__", &log_path.to_string_lossy())
            .replace("__CANCEL_SEEN__", &cancel_seen.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("stop me".into()).expect("prompt 1");
    AgentSessionHandle::cancel_turn(&handle).expect("cancel running turn");

    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        events
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::TurnCanceled { .. }))
    });
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::TurnCanceled { reason, .. } if reason == "cancelled"
    )));
    assert!(events
        .iter()
        .all(|event| !matches!(event, AgentStreamEvent::TurnCompleted { .. })));

    let traffic = fs::read_to_string(&log_path).expect("log");
    let cancel_line = traffic
        .lines()
        .find(|line| line.contains("\"method\":\"session/cancel\""))
        .expect("session/cancel notification");
    assert!(!cancel_line.contains("\"id\""), "{cancel_line}");
    assert!(
        cancel_line.contains("\"sessionId\":\"ag-cancel-1\""),
        "{cancel_line}"
    );

    handle.send_message("next turn".into()).expect("prompt 2");
    let after = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    assert_eq!(turn_completed_count(&after), 1);
    handle.shutdown();
}

const FAILING_ACP: &str = r#"#!/usr/bin/env bash
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "$line" ]] && continue
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-fail-1"}}\n' "$id"
      ;;
    session/prompt)
      if [[ "$line" == *"retry ok"* ]]; then
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      else
        printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"upstream failed"}}\n' "$id"
      fi
      ;;
  esac
done
"#;

#[test]
fn cancel_turn_without_active_turn_returns_no_interruptible_turn() {
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-idle.sh", FAILING_ACP);
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    let error = AgentSessionHandle::cancel_turn(&handle).expect_err("idle cancel");
    assert!(matches!(error, AgentSessionError::NoInterruptibleTurn));
    let events = event_log.lock().expect("events").clone();
    assert!(events
        .iter()
        .all(|event| !matches!(event, AgentStreamEvent::TurnFailed { .. })));

    handle.send_message("retry ok".into()).expect("prompt");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    handle.shutdown();
}

#[test]
fn failed_prompt_emits_turn_failed_and_allows_subsequent_turn() {
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-fail.sh", FAILING_ACP);
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("explode".into()).expect("prompt 1");
    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        events
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
    });
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::TurnFailed { error, .. } if error.contains("upstream failed")
    )));
    assert_eq!(turn_completed_count(&events), 0);

    handle.send_message("retry ok".into()).expect("prompt 2");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    handle.shutdown();
}
