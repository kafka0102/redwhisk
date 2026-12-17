use super::{session_id_from_thread_started, AgentEventBroadcaster, AGENT_SESSION_STREAM_EVENT};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

#[test]
fn advance_cursor_increments_seq_per_session() {
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(7);
    let (seq1, epoch1) = broadcaster.advance_cursor(7);
    let (seq2, epoch2) = broadcaster.advance_cursor(7);
    assert_eq!(seq1, 1);
    assert_eq!(seq2, 2);
    assert_eq!(epoch1, epoch2);

    let (seq_other, _) = broadcaster.advance_cursor(8);
    assert_eq!(seq_other, 1);
}

#[test]
fn unregister_removes_cursor() {
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(7);
    broadcaster.advance_cursor(7);
    broadcaster.unregister_session(7);
    let (seq, epoch) = broadcaster.advance_cursor(7);
    assert_eq!(seq, 1);
    assert_eq!(epoch, "epoch-unknown");
}

#[test]
fn event_name_is_kebab_case() {
    assert_eq!(AGENT_SESSION_STREAM_EVENT, "agent-session-stream-event");
}

#[test]
fn latest_output_updates_are_throttled_for_timeline_events() {
    let broadcaster = AgentEventBroadcaster::new();
    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "hello".into(),
            message_id: Some("a1".into()),
            subagent_id: None,
        },
        turn_id: None,
        seq: 0,
        timestamp: 0,
    };

    assert!(broadcaster.should_update_latest_output(7, &event));
    assert!(!broadcaster.should_update_latest_output(7, &event));

    let important = AgentStreamEvent::ModelChanged {
        model_id: "gpt-5".into(),
    };
    assert!(broadcaster.should_update_latest_output(7, &important));
}

#[test]
fn session_id_from_thread_started_extracts_non_empty_thread_id() {
    let event = AgentStreamEvent::ThreadStarted {
        thread_id: "thr_abc".into(),
    };
    assert_eq!(session_id_from_thread_started(&event), Some("thr_abc"));
}

#[test]
fn session_id_from_thread_started_rejects_empty_thread_id() {
    let event = AgentStreamEvent::ThreadStarted {
        thread_id: String::new(),
    };
    assert_eq!(session_id_from_thread_started(&event), None);
}

#[test]
fn session_id_from_thread_started_returns_none_for_other_events() {
    assert_eq!(
        session_id_from_thread_started(&AgentStreamEvent::TurnStarted { turn_id: None }),
        None
    );
    assert_eq!(
        session_id_from_thread_started(&AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".into(),
        }),
        None
    );
}

#[test]
fn available_commands_handler_receives_updates_for_registered_session_and_cleans_on_unregister() {
    use crate::agent::acp_commands::AgentSlashCommandCache;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

    let broadcaster = AgentEventBroadcaster::new();
    let cache = AgentSlashCommandCache::new();
    let cache_for_handler = cache.clone();
    broadcaster.set_available_commands_handler(move |agent_type, project_id, commands| {
        cache_for_handler.update(agent_type, project_id, commands.to_vec());
    });
    broadcaster.register_session(42);
    broadcaster.register_session_agent_type(42, AgentType::Grok);

    broadcaster.emit_stream_event(
        7,
        42,
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "review".into(),
                description: Some("Review changes".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        },
    );

    let cached = cache.get(AgentType::Grok, 7).expect("cached commands");
    assert_eq!(cached.len(), 1);
    assert_eq!(cached[0].name, "review");
    assert_eq!(cached[0].source, AgentSlashCommandSource::CachedSession);

    broadcaster.unregister_session(42);
    broadcaster.emit_stream_event(
        7,
        42,
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "other".into(),
                description: None,
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        },
    );
    let still_cached = cache.get(AgentType::Grok, 7).expect("unregistered ignored");
    assert_eq!(still_cached[0].name, "review");
}

fn pending_reasoning_event(text: &str, timestamp: i64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning {
            text: text.into(),
            duration_ms: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 1,
        timestamp,
    }
}

fn completed_tool_call_event(timestamp: i64) -> AgentStreamEvent {
    use crate::types::agent_session_stream::{ToolCallDetail, ToolCallStatus};

    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "call-1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "ls".into(),
                output: None,
                exit_code: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 2,
        timestamp,
    }
}

#[test]
fn prepare_stream_events_backfills_reasoning_duration_before_tool_call() {
    use std::time::Instant;
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(42);
    let now = Instant::now();
    assert_eq!(
        broadcaster
            .prepare_stream_events(
                42,
                pending_reasoning_event("thinking process", 1_000),
                1_000,
                now
            )
            .len(),
        1
    );

    let tool = completed_tool_call_event(2_750);
    let prepared = broadcaster.prepare_stream_events(42, tool.clone(), 2_750, now);
    assert_eq!(prepared.len(), 2);
    match &prepared[0] {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::Reasoning {
                    text,
                    duration_ms,
                    subagent_id,
                },
            timestamp,
            ..
        } => {
            assert_eq!(text.as_str(), "thinking process");
            assert_eq!(*duration_ms, Some(1_750));
            assert_eq!(subagent_id, &None);
            assert_eq!(*timestamp, 2_750);
        }
        other => panic!("expected settled reasoning, got {other:?}"),
    }
    assert_eq!(prepared[1], tool);
}

#[test]
fn unregister_session_clears_pending_reasoning_durations() {
    use std::time::Instant;
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(42);
    let now = Instant::now();
    broadcaster.prepare_stream_events(
        42,
        pending_reasoning_event("stale reasoning", 1_000),
        1_000,
        now,
    );
    broadcaster.unregister_session(42);

    let tool = completed_tool_call_event(3_000);
    assert_eq!(
        broadcaster.prepare_stream_events(42, tool.clone(), 3_000, now),
        vec![tool]
    );
}

#[test]
fn register_session_clears_stale_reasoning_durations() {
    use std::time::Instant;
    let broadcaster = AgentEventBroadcaster::new();
    let now = Instant::now();
    broadcaster.prepare_stream_events(
        43,
        pending_reasoning_event("leftover reasoning", 1_000),
        1_000,
        now,
    );
    broadcaster.register_session(43);

    let tool = completed_tool_call_event(3_000);
    assert_eq!(
        broadcaster.prepare_stream_events(43, tool.clone(), 3_000, now),
        vec![tool]
    );
}

#[test]
fn prepare_stream_events_throttles_reasoning_then_tool_call_keeps_full_text_and_duration() {
    use std::time::{Duration, Instant};

    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(44);
    let t0 = Instant::now();

    assert_eq!(
        broadcaster
            .prepare_stream_events(44, pending_reasoning_event("part 1", 1_000), 1_000, t0)
            .len(),
        1
    );
    assert!(
        broadcaster
            .prepare_stream_events(
                44,
                pending_reasoning_event("part 1 part 2", 1_020),
                1_020,
                t0 + Duration::from_millis(20),
            )
            .is_empty(),
        "80ms 内第二条 Reasoning 增量应被节流，但 ReasoningDurationTracker 仍须捕获最新文本"
    );

    let tool = completed_tool_call_event(2_750);
    let prepared =
        broadcaster.prepare_stream_events(44, tool.clone(), 2_750, t0 + Duration::from_millis(30));
    let settled = prepared.iter().find(|e| {
        matches!(
            e,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning {
                    duration_ms: Some(_),
                    ..
                },
                ..
            }
        )
    });
    assert!(matches!(
        settled,
        Some(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, duration_ms: Some(1_750), subagent_id: None },
            timestamp: 2_750,
            ..
        }) if text.as_str() == "part 1 part 2"
    ));
    assert_eq!(prepared.last(), Some(&tool));
}

#[test]
fn prepare_broadcast_envelope_truncates_oversize_tool_call_before_emit_and_persist() {
    use crate::types::agent_session_stream::{ToolCallDetail, ToolCallStatus};

    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(45);
    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "call-big".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "cat big.log".into(),
                output: Some("x".repeat(128 * 1024)),
                exit_code: Some(0),
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("turn-1".into()),
        seq: 1,
        timestamp: 2_000,
    };

    let envelope = broadcaster.prepare_broadcast_envelope(1, 45, event);
    match &envelope.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail: ToolCallDetail::Shell { output, .. },
                    ..
                },
            ..
        } => {
            let text = output.as_deref().expect("truncated output present");
            assert!(text.len() <= 64 * 1024, "实际 {} 字节", text.len());
            assert!(text.contains("truncated"));
        }
        other => panic!("unexpected envelope event: {other:?}"),
    }
}

#[test]
fn unregister_session_clears_log_locks_and_usage_list_throttle() {
    use std::time::Instant;

    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(88);
    let _ = broadcaster.log_locks.lock_for(88);
    if let Ok(mut throttle) = broadcaster.usage_list_throttle.lock() {
        assert!(throttle.should_broadcast(88, Instant::now()));
    }
    assert!(broadcaster.log_locks.contains(88));
    assert!(broadcaster.usage_list_throttle.lock().unwrap().contains(88));

    broadcaster.unregister_session(88);
    assert!(!broadcaster.log_locks.contains(88));
    assert!(!broadcaster.usage_list_throttle.lock().unwrap().contains(88));
}

fn assistant_env(session_id: i64, seq: u64, text: &str) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id,
        seq,
        epoch: "epoch-test".into(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: text.into(),
                message_id: Some("m1".into()),
                subagent_id: None,
            },
            turn_id: Some("turn-1".into()),
            seq,
            timestamp: seq as i64 * 1_000,
        },
        log_offset: None,
    }
}

fn log_path(dir: &tempfile::TempDir, name: &str) -> String {
    dir.path().join(name).to_string_lossy().into_owned()
}

fn set_log_path(b: &AgentEventBroadcaster, sid: i64, path: &str) {
    let mut map = b.persistence.lock().unwrap();
    map.get_mut(&sid).unwrap().log_path = Some(path.into());
}

fn has_log(b: &AgentEventBroadcaster, sid: i64) -> bool {
    b.snapshot_logs.lock().unwrap().contains_key(&sid)
}

fn append(b: &AgentEventBroadcaster, sid: i64, seq: u64, text: &str, path: &str) -> Option<u64> {
    let mut env = assistant_env(sid, seq, text);
    b.append_log_envelope_locked(&mut env, path);
    env.log_offset
}

fn log_has(path: &str, needle: &str) -> bool {
    std::fs::read_to_string(path).unwrap().contains(needle)
}

#[test]
fn unregister_session_flushes_pending_tail_prefers_state_path_and_clears_state() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, unused) = (
        log_path(&dir, "session.jsonl"),
        log_path(&dir, "unused.jsonl"),
    );
    let b = AgentEventBroadcaster::new();
    b.register_session(91);
    set_log_path(&b, 91, &unused);

    assert_eq!(append(&b, 91, 1, "head", &path), Some(0));
    assert_eq!(append(&b, 91, 2, "head + short tail", &path), None);
    assert!(has_log(&b, 91));

    b.unregister_session(91);
    assert!(!has_log(&b, 91));
    assert!(log_has(&path, "head + short tail"));
    assert!(!std::path::Path::new(&unused).exists());
}

#[test]
fn unregister_session_falls_back_to_persistence_path_when_state_path_missing() {
    use crate::agent::session_log_coalesce::SnapshotLogState;
    use std::sync::{Arc, Mutex};

    let dir = tempfile::tempdir().expect("temp dir");
    let fallback = log_path(&dir, "fallback.jsonl");
    let b = AgentEventBroadcaster::new();
    b.register_session(93);

    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .open(&fallback)
        .unwrap();
    let mut state = SnapshotLogState::default();
    state
        .write_envelope(&mut file, &assistant_env(93, 1, "fb-start"))
        .unwrap();
    state
        .write_envelope(&mut file, &assistant_env(93, 2, "fb-start + fb-tail"))
        .unwrap();
    b.snapshot_logs
        .lock()
        .unwrap()
        .insert(93, Arc::new(Mutex::new(state)));
    set_log_path(&b, 93, &fallback);

    b.unregister_session(93);
    assert!(!has_log(&b, 93));
    assert!(log_has(&fallback, "fb-start + fb-tail"));
}

#[test]
fn lagging_write_after_unregister_does_not_revive_snapshot_logs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = log_path(&dir, "lagging.jsonl");
    let b = AgentEventBroadcaster::new();
    b.register_session(94);
    b.unregister_session(94);

    let turn = AgentStreamEvent::TurnStarted {
        turn_id: Some("lag".into()),
    };
    b.emit_stream_event(1, 94, turn);
    let offset = append(&b, 94, 9, "lagging message", &path);

    assert!(!has_log(&b, 94));
    assert_eq!(offset, Some(0));
    assert!(log_has(&path, "lagging message"));
}

#[test]
fn register_session_clears_cached_snapshot_log_and_realigns_offset_on_overwrite() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = log_path(&dir, "reopen.jsonl");
    let b = AgentEventBroadcaster::new();

    b.register_session(95);
    assert_eq!(append(&b, 95, 1, &"x".repeat(200), &path), Some(0));

    std::fs::write(&path, "head\n").expect("overwrite same path");
    b.register_session(95);
    assert!(!has_log(&b, 95));

    assert_eq!(append(&b, 95, 2, "short", &path), Some(5));
    assert!(log_has(&path, "short"));
}
