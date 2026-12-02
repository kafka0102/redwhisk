//! Antigravity ACP 子智能体实时订阅、回退、并行关联与多级树集成测试（AC-10 ~ AC-11）。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionHandle;
use super::session_subagent_test_support::{
    count_roster_status, has_roster_status, init_cli_db, rpc_methods_for_session, upsert_child,
    write_flex_acp_wrapper, write_transcript,
};
use super::session_test_support::{base_config, wait_until};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus, ToolCallDetail,
};

#[test]
fn discovers_subagent_via_sqlite_and_streams_collab_roster_and_subagent_items() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("rpc-log.jsonl");
    let binary = write_flex_acp_wrapper(dir.path(), "fake-agy-subagent.sh", &log_path, &[]);
    let (cli_dir, conn) = init_cli_db(dir.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&event_log)))
            .expect("start handle");
    write_transcript(
        &cli_dir,
        "parent-sess-1",
        &[("child-sess-1", "Researcher", "explore")],
    );

    handle
        .send_message("run child".into())
        .expect("send_prompt");
    upsert_child(
        &conn,
        "child-sess-1",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );

    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        let has_collab = evts.iter().any(|e| {
            matches!(
                e,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::ToolCall {
                        call_id,
                        detail: ToolCallDetail::CollabAgent {
                            prompt: Some(role),
                            receiver_thread_ids,
                            ..
                        },
                        subagent_id: None,
                        ..
                    },
                    ..
                } if call_id == "call-invoke-1"
                    && role == "Researcher"
                    && receiver_thread_ids.as_slice() == ["child-sess-1"]
            )
        });
        let has_msg = evts.iter().any(|e| {
            matches!(
                e,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text,
                        subagent_id: Some(id),
                        ..
                    },
                    ..
                } if id == "child-sess-1" && text.to_string().contains("hello from child-sess-1")
            )
        });
        has_collab
            && has_roster_status(evts, "child-sess-1", SubagentRosterStatus::Running)
            && has_msg
    });
    assert!(events.len() >= 3);

    upsert_child(
        &conn,
        "child-sess-1",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "02",
    );
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        has_roster_status(evts, "child-sess-1", SubagentRosterStatus::Ended)
    });

    // 等待上一轮 Turn 结束再通过新消息重燃同一子智能体。
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
    });
    upsert_child(
        &conn,
        "child-sess-1",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "03",
    );
    handle
        .send_message("reignite child".into())
        .expect("reignite");
    let after_reignite = wait_until(Duration::from_secs(2), &event_log, |evts| {
        count_roster_status(evts, "child-sess-1", SubagentRosterStatus::Running) == 2
    });
    assert_eq!(
        count_roster_status(
            &after_reignite,
            "child-sess-1",
            SubagentRosterStatus::Running
        ),
        2
    );

    let deadline = Instant::now() + Duration::from_millis(200);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(30));
    }
    let child_rpcs = rpc_methods_for_session(&log_path, "child-sess-1");
    assert_eq!(
        child_rpcs
            .iter()
            .filter(|m| m.as_str() == "session/load")
            .count(),
        1,
        "session/load must be called once across reignite: {child_rpcs:?}"
    );
    handle.shutdown();
}

#[test]
fn falls_back_to_session_resume_and_replays_fast_completed_child_before_ended() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("fallback.jsonl");
    let binary = write_flex_acp_wrapper(
        dir.path(),
        "fake-fallback.sh",
        &log_path,
        &[("FAKE_REJECT_CHILD_LOAD", "1")],
    );
    let (_, conn) = init_cli_db(dir.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("fast child".into()).expect("prompt");
    upsert_child(
        &conn,
        "child-fast",
        "parent-sess-1",
        Some("Fast Child"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "01",
    );
    upsert_child(
        &conn,
        "child-killed",
        "parent-sess-1",
        Some("Killed Child"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        1,
        "02",
    );

    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "child-fast", SubagentRosterStatus::Ended)
            && has_roster_status(evts, "child-killed", SubagentRosterStatus::Ended)
    });
    for cid in ["child-fast", "child-killed"] {
        assert!(!has_roster_status(
            &events,
            cid,
            SubagentRosterStatus::Running
        ));
        let msg_pos = events
            .iter()
            .position(|e| {
                matches!(
                    e,
                    AgentStreamEvent::Timeline {
                        item: AgentTimelineItem::AssistantMessage {
                            subagent_id: Some(id),
                            ..
                        },
                        ..
                    } if id == cid
                )
            })
            .expect("replayed child message before Ended");
        let ended_pos = events
            .iter()
            .position(|e| {
                matches!(
                    e,
                    AgentStreamEvent::Timeline {
                        item: AgentTimelineItem::SubagentRoster {
                            subagent_id,
                            status: SubagentRosterStatus::Ended,
                        },
                        ..
                    } if subagent_id == cid
                )
            })
            .expect("SubagentRoster Ended");
        assert!(msg_pos < ended_pos, "replay must precede Ended for {cid}");
        assert_eq!(
            rpc_methods_for_session(&log_path, cid),
            vec!["session/load".to_string(), "session/resume".to_string()]
        );
    }
    handle.shutdown();
}

#[test]
fn correlates_parallel_subagents_via_transcript_and_fifo_plus_nested_and_swarm() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("parallel.jsonl");
    let binary = write_flex_acp_wrapper(dir.path(), "fake-parallel.sh", &log_path, &[]);
    let (cli_dir, conn) = init_cli_db(dir.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&event_log)))
            .expect("start");

    write_transcript(
        &cli_dir,
        "parent-sess-1",
        &[("child-b", "Alpha", "a"), ("child-a", "Beta", "b")],
    );
    handle
        .send_message("parallel_calls".into())
        .expect("prompt");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        evts.iter().any(|e| {
            matches!(
                e,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::ToolCall { call_id, .. },
                    ..
                } if call_id == "call-2"
            )
        })
    });
    upsert_child(
        &conn,
        "child-a",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    upsert_child(
        &conn,
        "child-b",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "02",
    );
    upsert_child(
        &conn,
        "grand-1",
        "child-a",
        Some("Deep Explorer"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "03",
    );
    upsert_child(
        &conn,
        "swarm-1",
        "parent-sess-1",
        None,
        Some("swarm-worker"),
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "04",
    );

    let events = wait_until(Duration::from_secs(3), &event_log, |evts| {
        ["child-a", "child-b", "grand-1", "swarm-1"]
            .iter()
            .all(|id| has_roster_status(evts, id, SubagentRosterStatus::Running))
    });
    let bound_for = |target_call: &str| {
        events.iter().rev().find_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::ToolCall {
                        call_id,
                        detail:
                            ToolCallDetail::CollabAgent {
                                prompt,
                                receiver_thread_ids,
                                ..
                            },
                        ..
                    },
                ..
            } if call_id == target_call && !receiver_thread_ids.is_empty() => {
                Some((prompt.clone(), receiver_thread_ids.clone()))
            }
            _ => None,
        })
    };
    assert_eq!(
        bound_for("call-1"),
        Some((Some("Alpha".into()), vec!["child-b".into()]))
    );
    assert_eq!(
        bound_for("call-2"),
        Some((Some("Beta".into()), vec!["child-a".into()]))
    );
    assert_eq!(
        bound_for("antigravity-subagent-grand-1"),
        Some((Some("Deep Explorer".into()), vec!["grand-1".into()]))
    );
    assert_eq!(
        bound_for("antigravity-subagent-swarm-1"),
        Some((Some("swarm-worker".into()), vec!["swarm-1".into()]))
    );
    handle.shutdown();

    let dir2 = tempfile::tempdir().expect("tempdir2");
    let log2 = dir2.path().join("fifo.jsonl");
    let bin2 = write_flex_acp_wrapper(dir2.path(), "fake-fifo.sh", &log2, &[]);
    let (_, conn2) = init_cli_db(dir2.path());
    let log_ev2 = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle2 =
        AntigravitySessionHandle::start(base_config(&bin2, dir2.path(), Arc::clone(&log_ev2)))
            .expect("start2");
    handle2.send_message("fifo_calls".into()).expect("prompt2");
    wait_until(Duration::from_secs(2), &log_ev2, |evts| {
        evts.iter().any(|e| {
            matches!(e, AgentStreamEvent::Timeline { item: AgentTimelineItem::ToolCall { call_id, .. }, .. } if call_id == "call-f2")
        })
    });
    upsert_child(
        &conn2,
        "child-f1",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    upsert_child(
        &conn2,
        "child-f2",
        "parent-sess-1",
        None,
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "02",
    );
    let ev2 = wait_until(Duration::from_secs(3), &log_ev2, |evts| {
        has_roster_status(evts, "child-f1", SubagentRosterStatus::Running)
            && has_roster_status(evts, "child-f2", SubagentRosterStatus::Running)
    });
    assert!(ev2.iter().any(|e| matches!(e, AgentStreamEvent::Timeline { item: AgentTimelineItem::ToolCall { call_id, detail: ToolCallDetail::CollabAgent { receiver_thread_ids, .. }, .. }, .. } if call_id == "call-f1" && receiver_thread_ids.as_slice() == ["child-f1"])));
    assert!(ev2.iter().any(|e| matches!(e, AgentStreamEvent::Timeline { item: AgentTimelineItem::ToolCall { call_id, detail: ToolCallDetail::CollabAgent { receiver_thread_ids, .. }, .. }, .. } if call_id == "call-f2" && receiver_thread_ids.as_slice() == ["child-f2"])));
    handle2.shutdown();
}
