//! Antigravity ACP 运行中 Turn 插入（steer）闭合传输与取消用量清理边界测试。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;

use super::super::event_mapper::METHOD_SESSION_UPDATE;
use super::super::session_steer_tests::{
    last_completed_usage, send_ok, start_handle, steer_ok, wait_assistant, wait_completed,
    wait_file_lines,
};
use super::super::session_test_support::{timeline_texts, turn_completed_count, wait_until};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[test]
fn steer_with_closed_transport_returns_steer_rejected_without_emitting_or_polluting_generation() {
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _) = start_handle(temp.path(), true, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    // 构造主 Turn 活跃且无在途 prompt waiter 竞态，关闭底层传输使 transport.is_closed() == true。
    let gen_before = {
        let mut state = handle.state.lock().expect("state");
        let _ = state.mapper.begin_turn("turn-closed-1".into());
        state.mapper.active_prompt_gen()
    };
    {
        let guard = handle.transport.lock().expect("transport");
        guard.as_ref().expect("transport present").shutdown();
    }
    assert!(handle.is_turn_active());

    let closed_err = h
        .steer_turn("steer on closed transport".into(), Vec::new())
        .expect_err("closed transport must reject steer");
    assert!(
        matches!(closed_err, AgentSessionError::SteerRejected(_)),
        "expected SteerRejected, got {closed_err:?}"
    );
    assert!(handle.is_turn_active());
    {
        let mut state = handle.state.lock().expect("state");
        assert_eq!(state.mapper.active_prompt_gen(), gen_before);
        let chunk = state.mapper.on_notification(
            METHOD_SESSION_UPDATE,
            &json!({
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "messageId": "msg-closed",
                    "content": { "type": "text", "text": "still gen 1" }
                }
            }),
        );
        assert!(matches!(
            chunk.as_slice(),
            [AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    message_id: Some(id),
                    ..
                },
                ..
            }] if id == "msg-closed"
        ));
    }

    // 覆盖 self.transport == None 分支（如 shutdown 已取走传输句柄但 Turn 仍活跃的临界窗口）。
    handle.shutdown();
    assert!(handle.transport.lock().expect("transport").is_none());
    assert!(handle.is_turn_active());
    let missing_err = h
        .steer_turn("steer after shutdown".into(), Vec::new())
        .expect_err("missing transport must reject steer");
    assert!(
        matches!(missing_err, AgentSessionError::SteerRejected(_)),
        "expected SteerRejected, got {missing_err:?}"
    );
    {
        let mut state = handle.state.lock().expect("state");
        assert_eq!(state.mapper.active_prompt_gen(), gen_before);
        let completed = state.mapper.on_prompt_result_for_gen(
            "turn-closed-1",
            gen_before,
            &json!({ "stopReason": "end_turn" }),
        );
        assert!(matches!(
            completed.as_slice(),
            [AgentStreamEvent::TurnCompleted {
                turn_id: Some(id),
                ..
            }] if id == "turn-closed-1"
        ));
    }

    let user_msgs = timeline_texts(&event_log.lock().expect("log"), "user");
    assert!(
        user_msgs.is_empty(),
        "unexpected user messages: {user_msgs:?}"
    );
    let traffic = fs::read_to_string(&log_path).expect("traffic");
    assert!(
        !traffic.contains("steer on closed transport") && !traffic.contains("steer after shutdown")
    );
}

#[test]
fn turn_canceled_after_superseded_steer_leaves_no_carried_usage_for_next_turn() {
    let temp = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, _, done_path) = start_handle(temp.path(), true, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("cancel-carried.gate");
    send_ok(h, format!("hold_step1:{}:nowin", gate.display()));
    wait_assistant(&event_log, "part 1", 1);
    steer_ok(h, "wait_cancel");
    wait_assistant(&event_log, "working", 1);
    fs::write(&gate, b"go").expect("release superseded prompt");
    wait_file_lines(&done_path, 1);
    std::thread::sleep(Duration::from_millis(80));

    h.cancel_turn().expect("cancel after superseded steer");
    let cancelled = wait_until(Duration::from_secs(5), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. }))
    });
    assert_eq!(turn_completed_count(&cancelled), 0);

    // TurnCanceled 收口后直接发起无 usage 新轮，不得继承上轮被取消前累积的 carried_usage。
    send_ok(h, "quick");
    let completed = wait_completed(&event_log, 1);
    assert!(last_completed_usage(&completed).is_none());
    handle.shutdown();
}
