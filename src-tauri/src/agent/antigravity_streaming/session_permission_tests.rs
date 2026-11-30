//! Antigravity 权限反向请求测试：弹卡 Accept/Decline/Cancel、dangerous/full-access 自动放行与会话内切到 full-access。

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::{AgentStreamEvent, PermissionKind};

const PERMISSION_ACP: &str = r#"#!/usr/bin/env bash
log="__LOG__"
printf 'ARGV:%s\n' "$*" >> "$log"
req_seq=40
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-perm-1","modes":{"currentModeId":"default","availableModes":[{"id":"default","name":"Default"},{"id":"auto","name":"Auto"},{"id":"plan","name":"Plan"}]}}}\n' "$id"
      ;;
    session/set_mode)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    session/prompt)
      req_seq=$((req_seq + 1))
      printf '{"jsonrpc":"2.0","id":%s,"method":"session/request_permission","params":{"sessionId":"ag-perm-1","toolCall":{"toolCallId":"call-1","title":"Read secret","kind":"read","status":"pending"},"options":[{"optionId":"opt-allow-once","name":"Allow once","kind":"allow_once"},{"optionId":"opt-reject-once","name":"Reject once","kind":"reject_once"}]}}\n' "$req_seq"
      IFS= read -r reply || exit 0
      printf '%s\n' "$reply" >> "$log"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      ;;
  esac
done
"#;

#[test]
fn permission_card_accept_decline_and_cancel_write_expected_outcomes() {
    assert_decision_outcome(
        AgentPermissionDecision::Accept,
        "accept",
        json!({ "outcome": { "outcome": "selected", "optionId": "opt-allow-once" } }),
    );
    assert_decision_outcome(
        AgentPermissionDecision::Decline,
        "decline",
        json!({ "outcome": { "outcome": "selected", "optionId": "opt-reject-once" } }),
    );
    assert_decision_outcome(
        AgentPermissionDecision::Cancel,
        "cancel",
        json!({ "outcome": { "outcome": "cancelled" } }),
    );
}

#[test]
fn dangerous_and_full_access_auto_allow_without_permission_card() {
    assert_auto_allow(true, None);
    assert_auto_allow(false, Some("full-access".to_string()));
}

#[test]
fn switching_mode_to_full_access_mid_session_enables_auto_allow() {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("dynamic-perm.log");
    let binary = write_script(
        temp.path(),
        "fake-perm-dyn.sh",
        &PERMISSION_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    AgentSessionHandle::set_mode(&handle, "full-access").expect("switch to full-access");
    handle.send_message("turn 1".into()).expect("prompt 1");
    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    assert!(
        events
            .iter()
            .all(|event| !matches!(event, AgentStreamEvent::PermissionRequested { .. })),
        "full-access must auto allow without card: {events:?}"
    );
    assert_eq!(
        last_permission_reply(&log_path)["result"],
        json!({ "outcome": { "outcome": "selected", "optionId": "opt-allow-once" } })
    );

    AgentSessionHandle::set_mode(&handle, "auto").expect("switch back to auto");
    handle.send_message("turn 2".into()).expect("prompt 2");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        events
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::PermissionRequested { .. }))
    });
    AgentSessionHandle::respond_permission(&handle, "42", AgentPermissionDecision::Accept)
        .expect("accept turn 2");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 2
    });
    handle.shutdown();
}

fn assert_decision_outcome(
    decision: AgentPermissionDecision,
    expected_resolution: &str,
    expected_result: Value,
) {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("perm.log");
    let binary = write_script(
        temp.path(),
        "fake-perm.sh",
        &PERMISSION_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("read file".into()).expect("prompt");
    let requested = wait_until(Duration::from_secs(5), &event_log, |events| {
        events
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::PermissionRequested { .. }))
    });
    let req = requested
        .iter()
        .find_map(|event| match event {
            AgentStreamEvent::PermissionRequested { request } => Some(request.clone()),
            _ => None,
        })
        .expect("permission request");
    assert_eq!(req.id, "41");
    assert_eq!(req.kind, PermissionKind::Tool);
    assert_eq!(req.title.as_deref(), Some("Read secret"));

    AgentSessionHandle::respond_permission(&handle, "41", decision).expect("respond");
    let resolved = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    assert!(resolved.iter().any(|event| matches!(
        event,
        AgentStreamEvent::PermissionResolved { request_id, resolution }
            if request_id == "41" && resolution == expected_resolution
    )));
    assert_eq!(last_permission_reply(&log_path)["result"], expected_result);
    handle.shutdown();
}

fn assert_auto_allow(dangerous: bool, mode_id: Option<String>) {
    let temp = tempfile::tempdir().expect("temp");
    let log_path = temp.path().join("auto-perm.log");
    let binary = write_script(
        temp.path(),
        "fake-auto-perm.sh",
        &PERMISSION_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    cfg.dangerous = dangerous;
    cfg.mode_id = mode_id;
    let handle = AntigravitySessionHandle::start(cfg).expect("start");

    handle.send_message("read file".into()).expect("prompt");
    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    assert!(events
        .iter()
        .all(|event| !matches!(event, AgentStreamEvent::PermissionRequested { .. })));
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(
        traffic.contains("ARGV:acp --dangerously-skip-permissions\n"),
        "expected dangerous flag in argv, got:\n{traffic}"
    );
    assert_eq!(
        last_permission_reply(&log_path)["result"],
        json!({ "outcome": { "outcome": "selected", "optionId": "opt-allow-once" } })
    );
    handle.shutdown();
}

fn last_permission_reply(log_path: &Path) -> Value {
    let traffic = fs::read_to_string(log_path).unwrap_or_default();
    let reply = traffic
        .lines()
        .rev()
        .find(|line| line.contains("\"outcome\""))
        .unwrap_or_else(|| panic!("no permission reply recorded: {traffic}"));
    serde_json::from_str(reply).unwrap_or_else(|error| panic!("{error}: {reply}"))
}
