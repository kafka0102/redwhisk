//! Antigravity ACP 瞬时错误退避期后台自恢复交接集成测试。

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionHandle;
use super::session_detached_continuation_tests::{
    detached_completion_events, start_detached_handle, wait_detached_active,
};
use super::session_subagent_test_support::upsert_child;
use super::session_test_support::{timeline_texts, turn_completed_count, wait_until};
use super::transient_retry::RETRY_CONTINUATION_PROMPT;
use crate::types::agent_session_stream::AgentStreamEvent;

fn prompt_texts(log_path: &Path) -> Vec<String> {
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
fn retry_backoff_aborts_on_parent_self_recovery_and_settles_detached_with_carried_usage() {
    let dir = tempfile::tempdir().expect("temp");
    let trigger_file = dir.path().join("recover.flag");
    let trigger_str = trigger_file.to_string_lossy().into_owned();
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _, conn) = start_detached_handle(
        dir.path(),
        &[("FAKE_TRIGGER_FILE", &trigger_str)],
        Some(vec![10_000]),
        Some(40),
        &event_log,
    );

    handle
        .send_message("backoff_self_recover".into())
        .expect("prompt");
    wait_backoff_active(&handle);

    let start = Instant::now();
    fs::write(&trigger_file, "go").expect("trigger self recovery");
    wait_detached_active(&handle);
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(!handle.is_retry_backoff_active());
    assert!(!handle.is_turn_active());

    upsert_child(
        &conn,
        "parent-det-1",
        "",
        Some("Root"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "02",
    );

    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        !detached_completion_events(evts).is_empty()
    });
    assert_eq!(
        prompt_texts(&log_path),
        vec!["backoff_self_recover".to_string()]
    );
    assert!(!prompt_texts(&log_path)
        .iter()
        .any(|p| p == RETRY_CONTINUATION_PROMPT));
    assert!(!events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. })));
    assert!(!events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. })));
    assert!(timeline_texts(&events, "assistant")
        .iter()
        .any(|t| t.contains("self recovered!")));

    let synthetic = detached_completion_events(&events);
    assert_eq!(synthetic.len(), 1);
    match synthetic[0] {
        AgentStreamEvent::TurnCompleted {
            usage: Some(usage), ..
        } => {
            assert_eq!(usage.session_token_input, Some(100));
            assert_eq!(usage.session_token_output, Some(10));
            assert_eq!(usage.session_token_cache, Some(20));
        }
        other => panic!("expected TurnCompleted with carried usage, got {other:?}"),
    }
    handle.shutdown();
}

#[test]
fn retry_backoff_ignores_child_and_transient_and_usage_updates() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _, _) =
        start_detached_handle(dir.path(), &[], Some(vec![150]), Some(40), &event_log);

    handle
        .send_message("backoff_with_noise".into())
        .expect("prompt");
    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });

    assert!(!handle.is_detached_active());
    assert_eq!(detached_completion_events(&events).len(), 0);
    assert_eq!(
        prompt_texts(&log_path),
        vec![
            "backoff_with_noise".to_string(),
            RETRY_CONTINUATION_PROMPT.to_string(),
        ]
    );
    handle.shutdown();
}
