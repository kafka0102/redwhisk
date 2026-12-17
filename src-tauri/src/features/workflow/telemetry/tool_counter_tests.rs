use super::tool_counter::ToolCallCounter;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

fn tool_event(call_id: &str, status: ToolCallStatus, error: Option<&str>) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: call_id.to_string(),
            name: "shell".to_string(),
            detail: ToolCallDetail::Shell {
                command: "cargo test".to_string(),
                output: None,
                exit_code: None,
            },
            status,
            error: error.map(str::to_string),
            subagent_id: None,
        },
        turn_id: None,
        seq: 1,
        timestamp: 100,
    }
}

#[test]
fn record_stream_event_if_tracked_ignores_untracked_and_tracks_until_clear() {
    let counter = ToolCallCounter::new();

    // 未 track_session 的普通会话：完全忽略且内部表不建条目
    counter.record_stream_event_if_tracked(
        100,
        &tool_event("u1", ToolCallStatus::Failed, Some("err")),
    );
    assert!(!counter.is_tracked(100));
    assert_eq!(counter.session_entry_count(), 0);
    let snap_untracked = counter.snapshot(100);
    assert_eq!((snap_untracked.total, snap_untracked.failed), (0, 0));

    // 显式 track_session 后记录与去重计数生效
    counter.track_session(200);
    assert!(counter.is_tracked(200));
    counter.record_stream_event_if_tracked(200, &tool_event("c1", ToolCallStatus::Running, None));
    counter.record_stream_event_if_tracked(200, &tool_event("c1", ToolCallStatus::Completed, None));
    counter.record_stream_event_if_tracked(
        200,
        &tool_event("c2", ToolCallStatus::Failed, Some("exit 1")),
    );
    counter.record_stream_event_if_tracked(
        200,
        &tool_event("c2", ToolCallStatus::Failed, Some("exit 1")),
    );
    assert_eq!(counter.session_entry_count(), 1);
    let snap_tracked = counter.snapshot(200);
    assert_eq!((snap_tracked.total, snap_tracked.failed), (2, 1));

    // clear_session 同时移除 tracked_sessions 与 sessions 计数条目
    counter.clear_session(200);
    assert!(!counter.is_tracked(200));
    assert_eq!(counter.session_entry_count(), 0);
    let snap_cleared = counter.snapshot(200);
    assert_eq!((snap_cleared.total, snap_cleared.failed), (0, 0));

    // 清理后再次收到迟到流事件也不会重新建表
    counter.record_stream_event_if_tracked(200, &tool_event("c3", ToolCallStatus::Completed, None));
    assert_eq!(counter.session_entry_count(), 0);
}
