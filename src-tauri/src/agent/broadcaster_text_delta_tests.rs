use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{BroadcasterTextDelta, SplitStreamEvent};
use crate::agent::agent_event_broadcaster::{
    latest_output_from_stream_event, AgentEventBroadcaster,
};
use crate::agent::broadcaster_lifecycle::{turn_running_from_stream_event, TurnRunningDecision};
use crate::agent::reasoning_duration::ReasoningDurationTracker;
use crate::agent::session_title_persist::should_refresh_session_list_for_stream_event;
use crate::agent::stream_delta_throttle::StreamDeltaThrottler;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::features::agent_session::read_timeline_from_log_path_since;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

fn assistant_timeline(
    text: &str,
    message_id: Option<&str>,
    subagent_id: Option<&str>,
    seq: u64,
) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: message_id.map(str::to_string),
            subagent_id: subagent_id.map(str::to_string),
        },
        turn_id: Some("turn-1".into()),
        seq,
        timestamp: 1_000,
    }
}

fn assistant_delta(
    message_id: &str,
    subagent_id: Option<&str>,
    base_utf16_len: usize,
    delta: &str,
) -> AgentStreamEvent {
    AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
        kind: AgentTimelineDeltaKind::AssistantMessage,
        message_id: Some(message_id.to_string()),
        subagent_id: subagent_id.map(str::to_string),
        delta: delta.to_string(),
        base_utf16_len,
        duration_ms: None,
    })
}

fn reasoning_timeline(
    text: &str,
    duration_ms: Option<u64>,
    subagent_id: Option<&str>,
    timestamp: i64,
) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms,
            subagent_id: subagent_id.map(str::to_string),
        },
        turn_id: Some("turn-1".into()),
        seq: 1,
        timestamp,
    }
}

fn reasoning_delta(
    subagent_id: Option<&str>,
    base_utf16_len: usize,
    delta: &str,
    duration_ms: Option<u64>,
) -> AgentStreamEvent {
    AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
        kind: AgentTimelineDeltaKind::Reasoning,
        message_id: None,
        subagent_id: subagent_id.map(str::to_string),
        delta: delta.to_string(),
        base_utf16_len,
        duration_ms,
    })
}

fn install_sink_and_log(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
    log_path: Option<String>,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let sink_cb = Arc::clone(&sink);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            sink_cb.lock().expect("sink").push(env);
        }));
    broadcaster.register_session(session_id);
    if let Some(path) = log_path {
        broadcaster
            .persistence
            .lock()
            .expect("persistence")
            .get_mut(&session_id)
            .expect("registered session")
            .log_path = Some(path);
    }
    sink
}

#[test]
fn acp_delta_keeps_full_snapshots_in_jsonl_and_emits_utf16_timeline_delta_on_wire() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir.path().join("acp.jsonl").to_string_lossy().into_owned();
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let sink = install_sink_and_log(&broadcaster, 701, Some(log_path.clone()));

    broadcaster.emit_stream_event(1, 701, assistant_timeline("你好😀", Some("m1"), None, 1));
    // "你好😀" = 4 UTF-16 code units (10 UTF-8 bytes).
    broadcaster.emit_stream_event(1, 701, assistant_delta("m1", None, 4, "世界🚀"));
    let flushed = broadcaster
        .delta_throttler
        .lock()
        .expect("throttler")
        .flush_session(701);
    for event in flushed {
        broadcaster.emit_prepared_stream_event(1, 701, event);
    }
    broadcaster.flush_session_log(701);

    let envs = sink.lock().expect("sink").clone();
    assert_eq!(envs.len(), 2);
    assert!(matches!(
        &envs[0].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. },
            ..
        } if id == "m1" && text.as_ref() == "你好😀"
    ));
    assert_eq!(envs[1].event, assistant_delta("m1", None, 4, "世界🚀"));

    let raw = std::fs::read_to_string(&log_path).expect("read jsonl");
    assert!(
        !raw.contains("timeline_delta"),
        "JSONL must never contain bare timeline_delta: {raw}"
    );
    let (history, reset) =
        read_timeline_from_log_path_since(&log_path, None).expect("replay jsonl");
    assert!(!reset);
    assert_eq!(history.items.len(), 1);
    assert!(matches!(
        &history.items[0].item,
        AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }
        if id == "m1" && text.as_ref() == "你好😀世界🚀"
    ));
}

#[test]
fn full_prefix_input_slices_delta_and_falls_back_to_timeline_on_non_prefix_rewrite() {
    let mut tracker = BroadcasterTextDelta::default();

    let first = tracker.process_event(1, assistant_timeline("hello 中文", Some("m1"), None, 1));
    assert!(matches!(
        first,
        SplitStreamEvent::Passthrough(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { ref text, .. },
            ..
        }) if text.as_ref() == "hello 中文"
    ));

    // "hello 中文" = 8 UTF-16 code units (12 UTF-8 bytes).
    let second = tracker.process_event(1, assistant_timeline("hello 中文😀!", Some("m1"), None, 2));
    match second {
        SplitStreamEvent::Split {
            wire_event,
            log_event,
        } => {
            assert_eq!(wire_event, assistant_delta("m1", None, 8, "😀!"));
            assert!(matches!(
                log_event,
                Some(AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage { ref text, .. },
                    ..
                }) if text.as_ref() == "hello 中文😀!"
            ));
        }
        other => panic!("expected split delta event, got {other:?}"),
    }

    // Equal-length identical snapshot (17 bytes) must pass through without emitting empty delta.
    let identical =
        tracker.process_event(1, assistant_timeline("hello 中文😀!", Some("m1"), None, 3));
    assert!(matches!(
        identical,
        SplitStreamEvent::Passthrough(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { ref text, .. },
            ..
        }) if text.as_ref() == "hello 中文😀!"
    ));

    // Longer (18 > 17 bytes) non-prefix rewrite must pass through and reset baseline.
    let longer_non_prefix = "xxxxxxxxxxxxxxxxxx";
    assert!(longer_non_prefix.len() > "hello 中文😀!".len());
    let longer_rewrite = tracker.process_event(
        1,
        assistant_timeline(longer_non_prefix, Some("m1"), None, 4),
    );
    assert!(matches!(
        longer_rewrite,
        SplitStreamEvent::Passthrough(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { ref text, .. },
            ..
        }) if text.as_ref() == longer_non_prefix
    ));
    let after_longer_rewrite = tracker.process_event(
        1,
        assistant_timeline(&format!("{longer_non_prefix}!"), Some("m1"), None, 5),
    );
    match after_longer_rewrite {
        SplitStreamEvent::Split { wire_event, .. } => {
            assert_eq!(wire_event, assistant_delta("m1", None, 18, "!"));
        }
        other => panic!("expected split delta after longer rewrite, got {other:?}"),
    }

    // Non-prefix rewrite must emit full Timeline and reset baseline.
    let rewritten = tracker.process_event(1, assistant_timeline("rewritten", Some("m1"), None, 6));
    assert!(matches!(
        rewritten,
        SplitStreamEvent::Passthrough(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { ref text, .. },
            ..
        }) if text.as_ref() == "rewritten"
    ));
    let after_rewrite =
        tracker.process_event(1, assistant_timeline("rewritten+ok", Some("m1"), None, 7));
    match after_rewrite {
        SplitStreamEvent::Split { wire_event, .. } => {
            assert_eq!(wire_event, assistant_delta("m1", None, 9, "+ok"));
        }
        other => panic!("expected split delta after rewrite, got {other:?}"),
    }
}

#[test]
fn reasoning_settlement_emits_empty_delta_on_wire_and_full_snapshot_in_jsonl() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir
        .path()
        .join("reasoning.jsonl")
        .to_string_lossy()
        .into_owned();
    let scheduler = Arc::new(StreamFlushScheduler::new());
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::clone(&scheduler));
    let sink = install_sink_and_log(&broadcaster, 702, Some(log_path.clone()));

    broadcaster.emit_stream_event(1, 702, reasoning_timeline("思考😀", None, None, 1_000));
    broadcaster.emit_stream_event(
        1,
        702,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "c1".into(),
                name: "shell".into(),
                detail: ToolCallDetail::Shell {
                    command: "echo ok".into(),
                    output: None,
                    exit_code: None,
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: Some("turn-1".into()),
            seq: 2,
            timestamp: 2_500,
        },
    );
    broadcaster.flush_session_log(702);

    let envs = sink.lock().expect("sink").clone();
    assert_eq!(envs.len(), 3);
    assert_eq!(envs[1].event, reasoning_delta(None, 4, "", Some(1_500)));

    let raw = std::fs::read_to_string(&log_path).expect("read jsonl");
    assert!(!raw.contains("timeline_delta"));
    let (history, _) = read_timeline_from_log_path_since(&log_path, None).expect("replay");
    assert!(matches!(
        &history.items[0].item,
        AgentTimelineItem::Reasoning { text, duration_ms: Some(1_500), .. }
        if text.as_ref() == "思考😀"
    ));
}

#[test]
fn throttler_concatenates_consecutive_deltas_and_flushes_on_base_mismatch_or_duration() {
    let mut throttler = StreamDeltaThrottler::with_interval(Duration::from_millis(80));
    let t0 = Instant::now();
    let ms = Duration::from_millis;

    // Baseline passes through immediately.
    assert_eq!(
        throttler
            .process_event(1, assistant_timeline("A", Some("m1"), None, 1), t0)
            .len(),
        1
    );
    // Two deltas within 80ms concatenate while preserving earliest base_utf16_len.
    assert!(throttler
        .process_event(1, assistant_delta("m1", None, 1, "你好"), t0 + ms(10))
        .is_empty());
    assert!(throttler
        .process_event(1, assistant_delta("m1", None, 3, "😀"), t0 + ms(20))
        .is_empty());
    assert_eq!(
        throttler.flush_due_for_session(1, t0 + ms(80)),
        vec![assistant_delta("m1", None, 1, "你好😀")]
    );

    // Non-contiguous base_utf16_len flushes previous pending delta first.
    assert!(throttler
        .process_event(1, assistant_delta("m1", None, 5, "x"), t0 + ms(90))
        .is_empty());
    let mismatch = throttler.process_event(1, assistant_delta("m1", None, 0, "new"), t0 + ms(95));
    assert_eq!(mismatch, vec![assistant_delta("m1", None, 5, "x")]);
    assert_eq!(
        throttler.flush_due_for_session(1, t0 + ms(160)),
        vec![assistant_delta("m1", None, 0, "new")]
    );

    // Settled reasoning delta (duration_ms = Some) flushes pending delta and passes through.
    assert_eq!(
        throttler
            .process_event(2, reasoning_timeline("R", None, None, 1_000), t0)
            .len(),
        1
    );
    assert!(throttler
        .process_event(2, reasoning_delta(None, 1, "12", None), t0 + ms(10))
        .is_empty());
    assert_eq!(
        throttler.process_event(2, reasoning_delta(None, 3, "", Some(400)), t0 + ms(20)),
        vec![
            reasoning_delta(None, 1, "12", None),
            reasoning_delta(None, 3, "", Some(400)),
        ]
    );
}

#[test]
fn missing_baseline_delta_does_not_corrupt_jsonl_and_lifecycle_clears_state() {
    let mut tracker = BroadcasterTextDelta::default();
    let orphan = tracker.process_event(1, assistant_delta("m1", None, 5, "tail"));
    match orphan {
        SplitStreamEvent::Split {
            wire_event,
            log_event,
        } => {
            assert_eq!(wire_event, assistant_delta("m1", None, 5, "tail"));
            assert!(log_event.is_none());
        }
        other => panic!("expected split orphan delta, got {other:?}"),
    }

    let _ = tracker.process_event(1, assistant_timeline("hello", Some("m1"), None, 1));
    let _ = tracker.process_event(
        1,
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("turn-1".into()),
            usage: None,
            stop_reason: None,
            subtype: None,
        },
    );
    let after_turn = tracker.process_event(1, assistant_delta("m1", None, 5, "late"));
    assert!(matches!(
        after_turn,
        SplitStreamEvent::Split {
            log_event: None,
            ..
        }
    ));

    // latest_output uses full snapshot when available.
    let mut tracker2 = BroadcasterTextDelta::default();
    let _ = tracker2.process_event(1, assistant_timeline("hello ", Some("m2"), None, 1));
    let full = tracker2.process_event(1, assistant_delta("m2", None, 6, "world"));
    let log_event = match full {
        SplitStreamEvent::Split {
            log_event: Some(ev),
            ..
        } => ev,
        other => panic!("expected split with full log_event, got {other:?}"),
    };
    assert_eq!(
        latest_output_from_stream_event(&log_event),
        Some("hello world".to_string())
    );

    assert!(!should_refresh_session_list_for_stream_event(
        &assistant_delta("m1", None, 0, "x")
    ));
    assert_eq!(
        turn_running_from_stream_event(&assistant_delta("m1", None, 0, "x")),
        TurnRunningDecision::ContinueRunning
    );
    assert_eq!(
        turn_running_from_stream_event(&assistant_delta("m1", Some("sub-1"), 0, "x")),
        TurnRunningDecision::None
    );
    assert_eq!(
        turn_running_from_stream_event(&reasoning_delta(None, 4, "", Some(100))),
        TurnRunningDecision::ContinueRunning
    );

    // ReasoningDurationTracker emits empty-delta settlement without cloning full text.
    let mut duration_tracker = ReasoningDurationTracker::default();
    duration_tracker.prepare_events(1, reasoning_timeline("abc", None, None, 1_000), 1_000);
    duration_tracker.prepare_events(1, reasoning_delta(None, 3, "😀", None), 1_100);
    let settled = duration_tracker.prepare_events(
        1,
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("turn-1".into()),
            usage: None,
            stop_reason: None,
            subtype: None,
        },
        2_200,
    );
    assert_eq!(settled[0], reasoning_delta(None, 5, "", Some(1_200)));
}
