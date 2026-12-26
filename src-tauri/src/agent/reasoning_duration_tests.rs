use super::ReasoningDurationTracker;
use crate::types::agent_session_stream::{
    AgentMode, AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent, AgentTimelineItem,
    AgentUsage, CompactionStatus, PermissionBehavior, PermissionKind, SubagentRosterStatus,
    TodoItem, ToolCallDetail, ToolCallStatus,
};

fn tl(item: AgentTimelineItem, turn_id: Option<&str>, seq: u64, ts: i64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item,
        turn_id: turn_id.map(str::to_string),
        seq,
        timestamp: ts,
    }
}

fn r(text: &str, dur: Option<u64>, sub: Option<&str>, seq: u64, ts: i64) -> AgentStreamEvent {
    let item = AgentTimelineItem::Reasoning {
        text: text.into(),
        duration_ms: dur,
        subagent_id: sub.map(str::to_string),
    };
    tl(item, Some("t1"), seq, ts)
}

fn tool(id: &str, sub: Option<&str>, seq: u64, ts: i64) -> AgentStreamEvent {
    let item = AgentTimelineItem::ToolCall {
        call_id: id.to_string(),
        name: "shell".to_string(),
        detail: ToolCallDetail::Shell {
            command: "ok".to_string(),
            output: None,
            exit_code: None,
        },
        status: ToolCallStatus::Running,
        error: None,
        subagent_id: sub.map(str::to_string),
    };
    tl(item, Some("t1"), seq, ts)
}

fn asst(text: &str, sub: Option<&str>, seq: u64, ts: i64) -> AgentStreamEvent {
    let item = AgentTimelineItem::AssistantMessage {
        text: text.into(),
        message_id: None,
        subagent_id: sub.map(str::to_string),
    };
    tl(item, Some("t1"), seq, ts)
}

fn assert_settled(
    ev: &AgentStreamEvent,
    expected_text: &str,
    expected_dur: u64,
    expected_sub: Option<&str>,
    expected_turn: Option<&str>,
    expected_seq: u64,
    expected_ts: i64,
) {
    match ev {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::Reasoning {
                    text,
                    duration_ms,
                    subagent_id,
                },
            turn_id,
            seq,
            timestamp,
        } => {
            assert_eq!(text.as_str(), expected_text);
            assert_eq!(*duration_ms, Some(expected_dur));
            assert_eq!(subagent_id.as_deref(), expected_sub);
            assert_eq!(turn_id.as_deref(), expected_turn);
            assert_eq!(*seq, expected_seq);
            assert_eq!(*timestamp, expected_ts);
        }
        other => panic!("expected settled Reasoning event, got {other:?}"),
    }
}

#[test]
fn settled_reasoning_clears_pending_and_passes_through() {
    let mut tracker = ReasoningDurationTracker::default();
    assert_eq!(
        tracker
            .prepare_events(1, r("first", None, None, 1, 1000), 1000)
            .len(),
        1
    );
    tracker.prepare_events(1, r("sub", None, Some("sub-1"), 2, 1100), 1100);
    let settled = r("done", Some(420), None, 3, 1420);
    assert_eq!(
        tracker.prepare_events(1, settled.clone(), 1420),
        vec![settled]
    );

    // 主会话待定项已被清除，后续 ToolCall 不应再补发前序 Reasoning
    let main_tool = tool("c1", None, 4, 2000);
    assert_eq!(
        tracker.prepare_events(1, main_tool.clone(), 2000),
        vec![main_tool]
    );

    // 子代理待定项未受主会话已结算 Reasoning 影响，仍按原起点结算
    let sub_tool = tool("c2", Some("sub-1"), 5, 2300);
    let sub_out = tracker.prepare_events(1, sub_tool.clone(), 2300);
    assert_eq!(sub_out.len(), 2);
    assert_settled(&sub_out[0], "sub", 1200, Some("sub-1"), Some("t1"), 2, 2300);
    assert_eq!(sub_out[1], sub_tool);
}

#[test]
fn repeated_unsettled_reasoning_keeps_first_started_at_and_updates_latest_payload() {
    let mut tracker = ReasoningDurationTracker::default();
    tracker.prepare_events(1, r("step1", None, None, 1, 1000), 1000);
    let second = tl(
        AgentTimelineItem::Reasoning {
            text: "step1+2".into(),
            duration_ms: None,
            subagent_id: None,
        },
        Some("t2"),
        2,
        1600,
    );
    tracker.prepare_events(1, second, 1600);

    let ev = tool("c1", None, 3, 2500);
    let out = tracker.prepare_events(1, ev.clone(), 2500);
    assert_eq!(out.len(), 2);
    assert_settled(&out[0], "step1+2", 1500, None, Some("t2"), 2, 2500);
    assert_eq!(out[1], ev);
}

#[test]
fn subagent_roster_does_not_flush_main_or_subagent_pending() {
    let mut tracker = ReasoningDurationTracker::default();
    tracker.prepare_events(1, r("main", None, None, 1, 1000), 1000);
    tracker.prepare_events(1, r("sub", None, Some("sub-1"), 2, 1200), 1200);

    let roster = tl(
        AgentTimelineItem::SubagentRoster {
            subagent_id: "sub-1".to_string(),
            status: SubagentRosterStatus::Ended,
        },
        Some("t1"),
        3,
        2000,
    );
    assert_eq!(
        tracker.prepare_events(1, roster.clone(), 2000),
        vec![roster]
    );

    let sub_tool = tool("c-sub", Some("sub-1"), 4, 2400);
    let sub_out = tracker.prepare_events(1, sub_tool.clone(), 2400);
    assert_eq!(sub_out.len(), 2);
    assert_settled(&sub_out[0], "sub", 1200, Some("sub-1"), Some("t1"), 2, 2400);

    let main_tool = tool("c-main", None, 5, 3000);
    let main_out = tracker.prepare_events(1, main_tool.clone(), 3000);
    assert_eq!(main_out.len(), 2);
    assert_settled(&main_out[0], "main", 2000, None, Some("t1"), 1, 3000);
}

#[test]
fn all_non_reasoning_timeline_variants_flush_matching_source_only() {
    let todo = AgentTimelineItem::Todo {
        items: vec![TodoItem {
            text: "task".into(),
            completed: false,
        }],
    };
    let variants: Vec<(AgentStreamEvent, Option<&str>)> = vec![
        (asst("reply", None, 2, 1500), None),
        (asst("sub reply", Some("s1"), 2, 1500), Some("s1")),
        (tool("c1", None, 2, 1500), None),
        (tool("c2", Some("s1"), 2, 1500), Some("s1")),
        (
            tl(
                AgentTimelineItem::UserMessage {
                    text: "hi".into(),
                    message_id: None,
                    attachments: Vec::new(),
                },
                None,
                2,
                1500,
            ),
            None,
        ),
        (tl(todo, None, 2, 1500), None),
        (
            tl(
                AgentTimelineItem::Error {
                    message: "boom".into(),
                },
                None,
                2,
                1500,
            ),
            None,
        ),
        (
            tl(
                AgentTimelineItem::Compaction {
                    status: CompactionStatus::Completed,
                    subagent_id: None,
                },
                None,
                2,
                1500,
            ),
            None,
        ),
        (
            tl(
                AgentTimelineItem::Compaction {
                    status: CompactionStatus::Loading,
                    subagent_id: Some("s1".into()),
                },
                None,
                2,
                1500,
            ),
            Some("s1"),
        ),
    ];

    for (flush_ev, sub_id) in variants {
        let mut tracker = ReasoningDurationTracker::default();
        let other = if sub_id.is_some() {
            None
        } else {
            Some("other")
        };
        tracker.prepare_events(1, r("target", None, sub_id, 1, 1000), 1000);
        tracker.prepare_events(1, r("untouched", None, other, 1, 1100), 1100);

        let out = tracker.prepare_events(1, flush_ev.clone(), 1500);
        assert_eq!(out.len(), 2, "expected flush for {flush_ev:?}");
        assert_settled(&out[0], "target", 500, sub_id, Some("t1"), 1, 1500);
        assert_eq!(out[1], flush_ev);

        let later = tool("after", other, 9, 2100);
        let other_out = tracker.prepare_events(1, later.clone(), 2100);
        assert_eq!(other_out.len(), 2);
        assert_settled(&other_out[0], "untouched", 1000, other, Some("t1"), 1, 2100);
        assert_eq!(other_out[1], later);
    }
}

#[test]
fn non_timeline_control_events_do_not_flush_pending() {
    let req = AgentPermissionRequest {
        id: "req-1".into(),
        turn_id: None,
        kind: PermissionKind::Tool,
        title: None,
        description: None,
        actions: vec![AgentPermissionAction {
            id: "a1".into(),
            label: "Allow".into(),
            behavior: PermissionBehavior::Allow,
        }],
    };
    let modes = vec![AgentMode {
        mode_id: "code".into(),
        name: None,
    }];
    let controls = vec![
        AgentStreamEvent::ThreadStarted {
            thread_id: "th-1".into(),
        },
        AgentStreamEvent::UsageUpdated {
            usage: AgentUsage::default(),
        },
        AgentStreamEvent::PermissionRequested { request: req },
        AgentStreamEvent::PermissionResolved {
            request_id: "req-1".into(),
            resolution: "allow".into(),
        },
        AgentStreamEvent::ModeChanged {
            current_mode_id: "code".into(),
            available_modes: modes,
        },
        AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".into(),
        },
        AgentStreamEvent::EffortChanged {
            effort: Some("high".into()),
        },
        AgentStreamEvent::SessionTitleUpdated {
            title: "title".into(),
        },
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: Vec::new(),
        },
    ];

    for control in controls {
        let mut tracker = ReasoningDurationTracker::default();
        tracker.prepare_events(1, r("keep", None, None, 1, 1000), 1000);
        assert_eq!(
            tracker.prepare_events(1, control.clone(), 1500),
            vec![control]
        );
        let out = tracker.prepare_events(1, tool("c1", None, 2, 2000), 2000);
        assert_eq!(out.len(), 2);
        assert_settled(&out[0], "keep", 1000, None, Some("t1"), 1, 2000);
    }
}

#[test]
fn turn_lifecycle_events_flush_only_main_session_and_preserve_subagent() {
    let turn_events = vec![
        AgentStreamEvent::TurnStarted {
            turn_id: Some("t2".into()),
        },
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("t1".into()),
            usage: None,
            stop_reason: Some("end_turn".into()),
            subtype: None,
        },
        AgentStreamEvent::TurnFailed {
            turn_id: Some("t1".into()),
            error: "err".into(),
            code: None,
        },
        AgentStreamEvent::TurnCanceled {
            turn_id: Some("t1".into()),
            reason: "user".into(),
        },
    ];

    for turn_event in turn_events {
        let mut tracker = ReasoningDurationTracker::default();
        tracker.prepare_events(1, r("main", None, None, 1, 1000), 1000);
        tracker.prepare_events(1, r("sub", None, Some("sub-1"), 2, 1200), 1200);

        let out = tracker.prepare_events(1, turn_event.clone(), 2300);
        assert_eq!(out.len(), 2, "expected main flush for {turn_event:?}");
        assert_settled(&out[0], "main", 1300, None, Some("t1"), 1, 2300);
        assert_eq!(out[1], turn_event);

        // 主会话不能重复结算，子代理待定计时必须保留
        let main_next = tool("c-main", None, 3, 2500);
        assert_eq!(
            tracker.prepare_events(1, main_next.clone(), 2500),
            vec![main_next]
        );

        let sub_next = tool("c-sub", Some("sub-1"), 4, 2700);
        let sub_out = tracker.prepare_events(1, sub_next.clone(), 2700);
        assert_eq!(sub_out.len(), 2);
        assert_settled(&sub_out[0], "sub", 1500, Some("sub-1"), Some("t1"), 2, 2700);
    }
}

#[test]
fn concurrent_main_and_two_subagents_and_sessions_stay_isolated() {
    let mut tracker = ReasoningDurationTracker::default();
    tracker.prepare_events(1, r("s1-main", None, None, 1, 1000), 1000);
    tracker.prepare_events(1, r("s1-a", None, Some("sub-a"), 2, 1200), 1200);
    tracker.prepare_events(1, r("s1-b", None, Some("sub-b"), 3, 1500), 1500);
    tracker.prepare_events(2, r("s2-a", None, Some("sub-a"), 1, 1600), 1600);

    let out_a = tracker.prepare_events(1, tool("ca", Some("sub-a"), 4, 2200), 2200);
    assert_eq!(out_a.len(), 2);
    assert_settled(&out_a[0], "s1-a", 1000, Some("sub-a"), Some("t1"), 2, 2200);

    let out_b = tracker.prepare_events(1, asst("done b", Some("sub-b"), 5, 2700), 2700);
    assert_eq!(out_b.len(), 2);
    assert_settled(&out_b[0], "s1-b", 1200, Some("sub-b"), Some("t1"), 3, 2700);

    let out_main = tracker.prepare_events(1, tool("cm", None, 6, 3000), 3000);
    assert_eq!(out_main.len(), 2);
    assert_settled(&out_main[0], "s1-main", 2000, None, Some("t1"), 1, 3000);

    // clear_session(1) 清理 session 1 全部来源且不影响 session 2
    tracker.prepare_events(1, r("s1-new", None, None, 7, 3100), 3100);
    tracker.prepare_events(1, r("s1-sub-c", None, Some("sub-c"), 8, 3150), 3150);
    tracker.clear_session(1);
    let s1_after = tool("c-after", None, 9, 4000);
    assert_eq!(
        tracker.prepare_events(1, s1_after.clone(), 4000),
        vec![s1_after]
    );
    let s1_sub_after = tool("c-sub-after", Some("sub-c"), 10, 4000);
    assert_eq!(
        tracker.prepare_events(1, s1_sub_after.clone(), 4000),
        vec![s1_sub_after]
    );

    let out_s2 = tracker.prepare_events(2, tool("c2", Some("sub-a"), 2, 3600), 3600);
    assert_eq!(out_s2.len(), 2);
    assert_settled(&out_s2[0], "s2-a", 2000, Some("sub-a"), Some("t1"), 1, 3600);
}

#[test]
fn timestamp_fallback_and_non_positive_duration_boundaries() {
    let mut tracker = ReasoningDurationTracker::default();
    // timestamp == 0 且 now_ms <= 0 不记录无效起点
    tracker.prepare_events(1, r("zero-start", None, None, 1, 0), 0);
    let c0 = tool("c0", None, 2, 1000);
    assert_eq!(tracker.prepare_events(1, c0.clone(), 1000), vec![c0]);

    // timestamp == 0 时回退使用 now_ms 作为起止时间
    tracker.prepare_events(1, r("fallback", None, None, 3, 0), 2000);
    let out = tracker.prepare_events(1, tool("c1", None, 4, 0), 3200);
    assert_eq!(out.len(), 2);
    assert_settled(&out[0], "fallback", 1200, None, Some("t1"), 3, 3200);

    // effective_ts == started_at 不补发 0ms 并清理待定状态
    tracker.prepare_events(1, r("equal", None, None, 5, 5000), 5000);
    let c2 = tool("c2", None, 6, 5000);
    assert_eq!(tracker.prepare_events(1, c2.clone(), 5000), vec![c2]);
    let c3 = tool("c3", None, 7, 6000);
    assert_eq!(tracker.prepare_events(1, c3.clone(), 6000), vec![c3]);

    // effective_ts < started_at 不补发负耗时并清理待定状态
    tracker.prepare_events(1, r("earlier", None, None, 8, 7000), 7000);
    let turn_done = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t3".into()),
        usage: None,
        stop_reason: None,
        subtype: None,
    };
    assert_eq!(
        tracker.prepare_events(1, turn_done.clone(), 6500),
        vec![turn_done]
    );
    let c4 = tool("c4", None, 9, 8000);
    assert_eq!(tracker.prepare_events(1, c4.clone(), 8000), vec![c4]);
}
