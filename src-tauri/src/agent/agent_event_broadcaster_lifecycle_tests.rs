use super::AgentEventBroadcaster;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};
use std::sync::{Arc, Barrier};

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

fn assistant_event(text: &str, message_id: &str, seq: u64) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: text.into(),
            message_id: Some(message_id.into()),
            subagent_id: None,
        },
        turn_id: Some("turn-lag".into()),
        seq,
        timestamp: seq as i64 * 1_000,
    }
}

fn has_snapshot_log(b: &AgentEventBroadcaster, sid: i64) -> bool {
    b.snapshot_logs.lock().unwrap().contains_key(&sid)
}

#[test]
fn prepare_broadcast_envelope_and_append_after_unregister_does_not_revive_snapshot_logs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir
        .path()
        .join("real-lag.jsonl")
        .to_string_lossy()
        .into_owned();
    let b = AgentEventBroadcaster::new();

    b.register_session(96);
    let mut initial = assistant_env(96, 1, "initial message");
    b.append_log_envelope_locked(&mut initial, &path);
    assert!(has_snapshot_log(&b, 96));

    b.unregister_session(96);
    assert!(!has_snapshot_log(&b, 96));

    let mut env1 =
        b.prepare_broadcast_envelope(1, 96, assistant_event("lagging via prepare", "m-lag", 1));
    assert_eq!(env1.seq, 1);
    assert_eq!(env1.epoch, "epoch-unknown");
    {
        let cursors = b.cursors.lock().unwrap();
        let cursor = cursors
            .get(&96)
            .expect("advance_cursor inserts temporary cursor");
        assert_eq!(cursor.epoch, "epoch-unknown");
        assert_eq!(cursor.seq, 1);
    }

    b.append_log_envelope_locked(&mut env1, &path);
    assert!(
        !has_snapshot_log(&b, 96),
        "advance_cursor 补入 epoch-unknown 后，append_log_envelope_locked 不得复活 snapshot_logs"
    );
    assert!(env1.log_offset.is_some());

    let mut env2 = b.prepare_broadcast_envelope(
        1,
        96,
        AgentStreamEvent::TurnStarted {
            turn_id: Some("lag-turn".into()),
        },
    );
    assert_eq!(env2.seq, 2);
    assert_eq!(env2.epoch, "epoch-unknown");
    b.append_log_envelope_locked(&mut env2, &path);
    assert!(!has_snapshot_log(&b, 96));
    assert_eq!(env2.log_offset, None);

    let mut env3 =
        b.prepare_broadcast_envelope(1, 96, assistant_event("lagging second", "m-lag-2", 3));
    assert_eq!(env3.seq, 3);
    assert_eq!(env3.epoch, "epoch-unknown");
    b.append_log_envelope_locked(&mut env3, &path);
    assert!(!has_snapshot_log(&b, 96));
    assert!(env3.log_offset > env1.log_offset);

    let content = std::fs::read_to_string(&path).expect("read log");
    assert!(content.contains("lagging via prepare"));
    assert!(content.contains("lag-turn"));
    assert!(content.contains("lagging second"));

    // 重新注册后应恢复注册态并重新缓存 snapshot_logs。
    b.register_session(96);
    let mut env4 =
        b.prepare_broadcast_envelope(1, 96, assistant_event("re-registered", "m-new", 1));
    assert_ne!(env4.epoch, "epoch-unknown");
    b.append_log_envelope_locked(&mut env4, &path);
    assert!(has_snapshot_log(&b, 96));
}

#[test]
fn never_registered_session_prepare_and_append_does_not_cache_snapshot_logs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir
        .path()
        .join("never-reg.jsonl")
        .to_string_lossy()
        .into_owned();
    let b = AgentEventBroadcaster::new();

    let mut env = b.prepare_broadcast_envelope(1, 97, assistant_event("orphan event", "m-orp", 1));
    assert_eq!(env.seq, 1);
    assert_eq!(env.epoch, "epoch-unknown");
    b.append_log_envelope_locked(&mut env, &path);

    assert!(!has_snapshot_log(&b, 97));
    assert_eq!(env.log_offset, Some(0));
    assert!(std::fs::read_to_string(&path)
        .expect("read log")
        .contains("orphan event"));
}

#[test]
fn concurrent_unregister_and_lagging_append_never_revives_or_reorders_tail() {
    let dir = tempfile::tempdir().expect("temp dir");

    for iter in 0..40 {
        let path = dir
            .path()
            .join(format!("race-{iter}.jsonl"))
            .to_string_lossy()
            .into_owned();
        let sid = 200 + iter as i64;
        let b = AgentEventBroadcaster::new();
        b.register_session(sid);

        let mut head = assistant_env(sid, 1, "head");
        b.append_log_envelope_locked(&mut head, &path);
        let mut pending_tail = assistant_env(sid, 2, "head + pending-tail");
        b.append_log_envelope_locked(&mut pending_tail, &path);
        assert_eq!(pending_tail.log_offset, None);

        let barrier = Arc::new(Barrier::new(2));
        std::thread::scope(|s| {
            let b_unreg = &b;
            let bar_unreg = Arc::clone(&barrier);
            s.spawn(move || {
                bar_unreg.wait();
                b_unreg.unregister_session(sid);
            });

            let b_lag = &b;
            let bar_lag = Arc::clone(&barrier);
            let path_ref = &path;
            s.spawn(move || {
                bar_lag.wait();
                let mut lag = b_lag.prepare_broadcast_envelope(
                    1,
                    sid,
                    AgentStreamEvent::TurnStarted {
                        turn_id: Some("lag-turn".into()),
                    },
                );
                b_lag.append_log_envelope_locked(&mut lag, path_ref);
            });
        });

        assert!(
            !has_snapshot_log(&b, sid),
            "iter {iter}: 并发注销与滞后写不得复活 snapshot_logs"
        );
        let content = std::fs::read_to_string(&path).expect("read race log");
        for line in content.lines() {
            serde_json::from_str::<AgentStreamEventEnvelope>(line)
                .expect("every line must remain valid JSONL");
        }
        let tail_pos = content
            .find("head + pending-tail")
            .expect("pending tail must be flushed");
        let lag_pos = content
            .find("lag-turn")
            .expect("lagging turn must be written");
        assert!(
            tail_pos < lag_pos,
            "iter {iter}: 尾块 flush 必须严格早于滞后临时写"
        );
    }
}
