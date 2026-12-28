use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SessionTokenMerge, SubagentRosterStatus, ToolCallDetail,
    ToolCallStatus,
};

#[test]
fn detached_state_requires_active_quiet_window_tree_idle_and_consecutive_ticks() {
    let mut state = DetachedContinuationState::default();
    let t0 = Instant::now();
    let quiet = Duration::from_millis(500);

    // 未激活时即使树空闲且超时也不得收口。
    assert!(!state.evaluate_idle_poll(Some(false), t0 + Duration::from_secs(10), quiet));

    assert!(state.record_activity(t0));
    assert!(state.is_active());
    assert!(!state.record_activity(t0));

    // 静默窗未满 → 重置计数并返回 false。
    assert!(!state.evaluate_idle_poll(Some(false), t0 + Duration::from_millis(200), quiet));

    // 静默窗已满但 tree_running 为 None 或 Some(true) → 不得收口。
    assert!(!state.evaluate_idle_poll(None, t0 + Duration::from_millis(600), quiet));
    assert!(!state.evaluate_idle_poll(Some(true), t0 + Duration::from_millis(600), quiet));

    // 第 1 次空闲轮询不收口；中途有新活动则重置计数与静默基线。
    assert!(!state.evaluate_idle_poll(Some(false), t0 + Duration::from_millis(600), quiet));
    let t1 = t0 + Duration::from_millis(700);
    assert!(!state.record_activity(t1));
    assert!(!state.evaluate_idle_poll(Some(false), t1 + Duration::from_millis(400), quiet));

    // 从 t1 起满足静默窗后连续 2 次 Some(false) → 收口返回 true。
    assert!(!state.evaluate_idle_poll(Some(false), t1 + Duration::from_millis(500), quiet));
    assert!(state.evaluate_idle_poll(Some(false), t1 + Duration::from_millis(600), quiet));

    assert!(state.take_active());
    assert!(!state.is_active());
    assert!(!state.take_active());
}

#[test]
fn stream_events_indicate_parent_active_work_filters_children_and_non_running_items() {
    let parent_msg = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "ok".into(),
            message_id: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 1,
        timestamp: 0,
    };
    let parent_thought = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: "thinking".into(),
            duration_ms: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 2,
        timestamp: 0,
    };
    let parent_shell_running = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "c1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "ls".into(),
                output: None,
                exit_code: None,
            },
            status: ToolCallStatus::Running,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 3,
        timestamp: 0,
    };
    let parent_shell_done = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "c1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "ls".into(),
                output: None,
                exit_code: Some(0),
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 4,
        timestamp: 0,
    };
    let parent_collab = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "c2".into(),
            name: "invoke_subagent".into(),
            detail: ToolCallDetail::CollabAgent {
                prompt: Some("research".into()),
                receiver_thread_ids: vec!["sub-1".into()],
                sender_thread_id: None,
            },
            status: ToolCallStatus::Running,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 5,
        timestamp: 0,
    };
    let child_msg = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "child".into(),
            message_id: None,
            subagent_id: Some("sub-1".into()),
        },
        turn_id: Some("t1".into()),
        seq: 6,
        timestamp: 0,
    };
    let roster = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::SubagentRoster {
            subagent_id: "sub-1".into(),
            status: SubagentRosterStatus::Running,
        },
        turn_id: Some("t1".into()),
        seq: 7,
        timestamp: 0,
    };

    assert!(stream_events_indicate_parent_active_work(&[parent_msg]));
    assert!(stream_events_indicate_parent_active_work(&[parent_thought]));
    assert!(stream_events_indicate_parent_active_work(&[
        parent_shell_running
    ]));
    assert!(!stream_events_indicate_parent_active_work(&[
        parent_shell_done
    ]));
    assert!(!stream_events_indicate_parent_active_work(&[parent_collab]));
    assert!(!stream_events_indicate_parent_active_work(&[child_msg]));
    assert!(!stream_events_indicate_parent_active_work(&[roster]));
    assert!(!stream_events_indicate_parent_active_work(&[
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("t1".into()),
            usage: None,
            stop_reason: Some("end_turn".into()),
            subtype: None,
        }
    ]));
}

#[test]
fn self_recovery_notification_filter_matches_real_progress_and_excludes_transient_noise() {
    assert!(!is_parent_self_recovery_notification(
        "other/method",
        &json!({ "update": { "sessionUpdate": "agent_thought_chunk" } })
    ));
    assert!(is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_thought_chunk" } })
    ));
    assert!(is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "tool_call" } })
    ));
    assert!(is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "tool_call_update" } })
    ));
    assert!(is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "continuing response" }
            }
        })
    ));
    assert!(!is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "" }
            }
        })
    ));
    assert!(!is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {
                    "type": "text",
                    "text": "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n"
                }
            }
        })
    ));
    assert!(!is_parent_self_recovery_notification(
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "usage_update", "used": 100, "size": 1000 } })
    ));
}

#[test]
fn handoff_and_complete_detached_preserves_turn_id_and_merges_carried_with_tree_usage() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.begin_turn("turn-det-1".into());
    mapper.record_retry_attempt_usage(&json!({
        "stopReason": "end_turn",
        "usage": { "inputTokens": 120, "outputTokens": 30, "cachedReadTokens": 10 }
    }));

    handoff_mapper_to_detached(&mut mapper);
    assert!(!mapper.is_turn_active());
    assert_eq!(detached_turn_id(&mapper).as_deref(), Some("turn-det-1"));

    let completed = complete_detached_mapper_turn(
        &mut mapper,
        Some(SessionTokenUsage {
            input: 90,
            output: 50,
            cache: 25,
        }),
    );
    match completed {
        AgentStreamEvent::TurnCompleted {
            turn_id,
            usage: Some(usage),
            stop_reason,
            subtype,
        } => {
            assert_eq!(turn_id.as_deref(), Some("turn-det-1"));
            assert_eq!(stop_reason, None);
            assert_eq!(subtype, None);
            assert_eq!(usage.session_token_input, Some(120));
            assert_eq!(usage.session_token_output, Some(50));
            assert_eq!(usage.session_token_cache, Some(25));
            assert_eq!(usage.session_token_merge, SessionTokenMerge::Overwrite);
        }
        other => panic!("unexpected completion event: {other:?}"),
    }
}

#[test]
fn finished_running_tool_flag_requires_transition_out_of_running() {
    let mut mapper = AntigravityStreamMapper::new();
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call-t1",
                "name": "shell",
                "status": "in_progress"
            }
        }),
    );
    assert!(!mapper.take_finished_running_tool());

    // Remaining Running must not set finished_running_tool.
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-t1",
                "status": "in_progress"
            }
        }),
    );
    assert!(!mapper.take_finished_running_tool());

    // Transitioning Running -> Completed sets the flag once and clears on take.
    let _ = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call-t1",
                "status": "completed"
            }
        }),
    );
    assert!(mapper.take_finished_running_tool());
    assert!(!mapper.take_finished_running_tool());
}
