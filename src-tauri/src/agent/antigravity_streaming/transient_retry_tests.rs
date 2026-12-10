//! Antigravity 瞬时错误分类器、`TransientTurnState` 与 `RetryCoordinator` 单元测试。

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{
    detect_retryable_transient_error, resolve_retry_delays_ms, RetryCoordinator,
    TransientTurnState, DEFAULT_RETRY_DELAYS_MS,
};
use crate::agent::antigravity_streaming::event_mapper::METHOD_SESSION_UPDATE;
use crate::agent::antigravity_streaming::session_test_support::base_config;

#[test]
fn detect_retryable_transient_error_accepts_known_transient_alerts() {
    assert_eq!(
        detect_retryable_transient_error(
            "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n"
        )
        .as_deref(),
        Some("⚠ NOT_FOUND (code 404): Requested entity was not found.")
    );
    assert_eq!(
        detect_retryable_transient_error("⚠ NOT_FOUND (code 404): Requested entity was not found")
            .as_deref(),
        Some("⚠ NOT_FOUND (code 404): Requested entity was not found")
    );
    assert_eq!(
        detect_retryable_transient_error(
            "\n⚠ There was a network issue connecting to the server, please try again.\n"
        )
        .as_deref(),
        Some("⚠ There was a network issue connecting to the server, please try again.")
    );
    assert_eq!(
        detect_retryable_transient_error(
            "⚠ There was a network issue connecting to the server, please try again"
        )
        .as_deref(),
        Some("⚠ There was a network issue connecting to the server, please try again")
    );
    assert_eq!(
        detect_retryable_transient_error(
            "\n⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity)\n"
        )
        .as_deref(),
        Some("⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity)")
    );
    assert_eq!(
        detect_retryable_transient_error("⚠ UNAVAILABLE (code 503): overloaded").as_deref(),
        Some("⚠ UNAVAILABLE (code 503): overloaded")
    );
}

#[test]
fn detect_retryable_transient_error_rejects_non_retryable_and_embedded_text() {
    let rejected = [
        "",
        "   \t\n ",
        "line 1\n⚠ NOT_FOUND (code 404): Requested entity was not found.",
        "⚠ NOT_FOUND (code 404): Requested entity was not found.\rline 2",
        "NOT_FOUND (code 404): Requested entity was not found.",
        "Quoted error: ⚠ NOT_FOUND (code 404): Requested entity was not found.",
        "`⚠ NOT_FOUND (code 404): Requested entity was not found.`",
        "⚠ Third-party quota reached. Please switch to Gemini models.",
        "⚠ Individual quota reached. Please upgrade your subscription.",
        "⚠ agent executor error: generating and executing: unknown model key MODEL_PLACEHOLDER_M669: model not found",
    ];
    for case in rejected {
        assert_eq!(
            detect_retryable_transient_error(case),
            None,
            "unexpectedly treated as retryable: {case:?}"
        );
    }
}

#[test]
fn transient_turn_state_observes_parent_updates_and_isolates_children() {
    let mut state = TransientTurnState::default();
    let transient_params = json!({
        "sessionId": "parent-1",
        "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n" }
        }
    });

    // 非 session/update 方法与子会话事件均不得写入父会话错误态。
    state.observe_notification(false, "other/method", &transient_params);
    assert_eq!(state.take_error(), None);
    state.observe_notification(true, METHOD_SESSION_UPDATE, &transient_params);
    assert_eq!(state.take_error(), None);

    // 父会话命中瞬时错误；usage/title/commands/空文本/子会话输出均不清除。
    state.observe_notification(false, METHOD_SESSION_UPDATE, &transient_params);
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "usage_update", "used": 100, "size": 1000 } }),
    );
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "session_info_update", "title": "t" } }),
    );
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "available_commands_update", "availableCommands": [] } }),
    );
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "" } } }),
    );
    state.observe_notification(
        true,
        METHOD_SESSION_UPDATE,
        &json!({ "sessionId": "child-1", "update": { "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "child thought" } } }),
    );
    assert_eq!(
        state.take_error().as_deref(),
        Some("⚠ NOT_FOUND (code 404): Requested entity was not found.")
    );

    // 父会话后续正常正文、思考、tool_call、tool_call_update 必须清除先前的瞬时错误标记。
    for clearing_update in [
        json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "continued" } }),
        json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "thinking" } }),
        json!({ "sessionUpdate": "tool_call", "toolCallId": "c1", "name": "read" }),
        json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed" }),
    ] {
        state.observe_notification(false, METHOD_SESSION_UPDATE, &transient_params);
        state.observe_notification(
            false,
            METHOD_SESSION_UPDATE,
            &json!({ "update": clearing_update }),
        );
        assert_eq!(
            state.take_error(),
            None,
            "expected clearing update {clearing_update:?} to clear error"
        );
    }

    // begin_turn / on_steer 清理错误与取消标记。
    state.observe_notification(false, METHOD_SESSION_UPDATE, &transient_params);
    state.mark_cancel_requested("turn-1".into());
    assert!(state.is_cancel_requested("turn-1"));
    assert!(!state.is_cancel_requested("turn-2"));
    state.on_steer();
    assert!(!state.is_cancel_requested("turn-1"));
    assert_eq!(state.take_error(), None);
}

#[test]
fn resolve_retry_delays_uses_default_schedule_unless_overridden() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let mut cfg = base_config(&dir.path().join("agy"), dir.path(), event_log);
    assert_eq!(DEFAULT_RETRY_DELAYS_MS, &[2_000, 5_000, 10_000]);
    assert_eq!(resolve_retry_delays_ms(&cfg), vec![2_000, 5_000, 10_000]);

    cfg.transient_retry_delays_ms = Some(vec![15, 30]);
    assert_eq!(resolve_retry_delays_ms(&cfg), vec![15, 30]);
}

#[test]
fn retry_coordinator_completes_wait_and_wakes_on_cancel_steer_or_shutdown() {
    let coordinator = Arc::new(RetryCoordinator::default());

    let seq = coordinator.enter_backoff("turn-1", 1).expect("enter");
    assert!(coordinator.is_sleeping());
    assert!(coordinator.wait_backoff(Duration::from_millis(15), "turn-1", 1, seq));
    coordinator.clear_sleeping_if("turn-1", 1);
    assert!(!coordinator.is_sleeping());

    // 不同 turn_id 取消不匹配，当前 turn 仍视为未取消；匹配 turn_id 立即唤醒。
    let seq_cancel = coordinator.enter_backoff("turn-2", 3).expect("enter");
    assert!(!coordinator.cancel_sleeping_turn("other-turn"));
    let c1 = Arc::clone(&coordinator);
    let t1 = std::thread::spawn(move || {
        c1.wait_backoff(Duration::from_secs(10), "turn-2", 3, seq_cancel)
    });
    let start = Instant::now();
    std::thread::sleep(Duration::from_millis(20));
    assert!(coordinator.cancel_sleeping_turn("turn-2"));
    assert!(!t1.join().expect("join cancel"));
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(!coordinator.is_sleeping());

    // steer 唤醒。
    let seq_steer = coordinator.enter_backoff("turn-3", 1).expect("enter");
    let c2 = Arc::clone(&coordinator);
    let t2 = std::thread::spawn(move || {
        c2.wait_backoff(Duration::from_secs(10), "turn-3", 1, seq_steer)
    });
    std::thread::sleep(Duration::from_millis(20));
    coordinator.notify_superseded();
    assert!(!t2.join().expect("join steer"));

    // shutdown 唤醒且后续 enter_backoff 返回 None。
    let seq_shut = coordinator.enter_backoff("turn-4", 1).expect("enter");
    let c3 = Arc::clone(&coordinator);
    let t3 =
        std::thread::spawn(move || c3.wait_backoff(Duration::from_secs(10), "turn-4", 1, seq_shut));
    std::thread::sleep(Duration::from_millis(20));
    coordinator.notify_shutdown();
    assert!(!t3.join().expect("join shutdown"));
    assert!(coordinator.is_shutdown());
    assert_eq!(coordinator.enter_backoff("turn-5", 1), None);
}
