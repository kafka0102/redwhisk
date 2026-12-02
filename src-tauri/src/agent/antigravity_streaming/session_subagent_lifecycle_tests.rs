//! Antigravity ACP 子智能体空闲停扫、续接基线、取消防抖、退出收口与进程级隔离测试（AC-12 ~ AC-13）。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionHandle;
use super::session_subagent_test_support::{
    count_roster_status, has_roster_status, init_cli_db, rpc_methods_for_session, upsert_child,
    wait_for_rpc_method, write_flex_acp_wrapper,
};
use super::session_test_support::{base_config, turn_completed_count, wait_until};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};

#[test]
fn idle_does_not_poll_and_turn_finish_triggers_flush_scan() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("idle-flush.jsonl");
    let (cli_dir, conn) = init_cli_db(dir.path());
    let db_path = cli_dir.join("conversation_summaries.db");
    let binary = write_flex_acp_wrapper(
        dir.path(),
        "fake-idle-flush.sh",
        &log_path,
        &[("FAKE_DB_PATH", &db_path.to_string_lossy())],
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, dir.path(), Arc::clone(&event_log));
    cfg.subagent_poll_interval_ms = Some(5_000);
    let handle = AntigravitySessionHandle::start(cfg).expect("start");

    // 空闲期写入子会话行，验证零轮询不会触发发现或 session/load。
    upsert_child(
        &conn,
        "idle-leak-child",
        "parent-sess-1",
        Some("Leak"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    std::thread::sleep(Duration::from_millis(200));
    assert!(rpc_methods_for_session(&log_path, "idle-leak-child").is_empty());
    {
        let evts = event_log.lock().expect("lock");
        assert!(!has_roster_status(
            &evts,
            "idle-leak-child",
            SubagentRosterStatus::Running
        ));
    }
    conn.execute(
        "DELETE FROM conversation_summaries WHERE conversation_id = 'idle-leak-child'",
        [],
    )
    .expect("cleanup leak child");

    // 5 秒轮询间隔下，Turn 结束仍应立即触发一次收尾扫描。
    handle
        .send_message("flush_on_finish".into())
        .expect("prompt");
    let events = wait_until(Duration::from_millis(1_500), &event_log, |evts| {
        has_roster_status(evts, "flush-child", SubagentRosterStatus::Ended)
    });
    assert!(has_roster_status(
        &events,
        "flush-child",
        SubagentRosterStatus::Ended
    ));
    assert_eq!(
        rpc_methods_for_session(&log_path, "flush-child"),
        vec!["session/load".to_string()]
    );
    handle.shutdown();
}

#[test]
fn resumed_session_skips_preexisting_idle_history_and_uses_session_resume_on_wakeup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("resume-baseline.jsonl");
    let binary = write_flex_acp_wrapper(dir.path(), "fake-resume-base.sh", &log_path, &[]);
    let (_, conn) = init_cli_db(dir.path());
    upsert_child(
        &conn,
        "old-idle-1",
        "parent-sess-1",
        Some("Historic Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "01",
    );
    upsert_child(
        &conn,
        "old-idle-2",
        "parent-sess-1",
        Some("Dormant Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "02",
    );

    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg = base_config(&binary, dir.path(), Arc::clone(&event_log));
    cfg.resume_session_id = Some("parent-sess-1".to_string());
    let handle = AntigravitySessionHandle::start(cfg).expect("start resumed");

    handle
        .send_message("check baseline".into())
        .expect("prompt 1");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        turn_completed_count(evts) >= 1
    });
    assert!(rpc_methods_for_session(&log_path, "old-idle-1").is_empty());
    assert!(rpc_methods_for_session(&log_path, "old-idle-2").is_empty());
    {
        let evts = event_log.lock().expect("lock");
        assert!(!evts.iter().any(|e| matches!(
            e,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster { subagent_id, .. },
                ..
            } if subagent_id == "old-idle-1" || subagent_id == "old-idle-2"
        )));
    }

    // 基线内的历史子会话后续被唤醒为 Running：只走 session/resume，不走 session/load。
    upsert_child(
        &conn,
        "old-idle-1",
        "parent-sess-1",
        Some("Historic Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "03",
    );
    handle.send_message("wake old".into()).expect("prompt 2");
    let after_wake = wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "old-idle-1", SubagentRosterStatus::Running)
            && evts.iter().any(|e| {
                matches!(
                    e,
                    AgentStreamEvent::Timeline {
                        item: AgentTimelineItem::AssistantMessage {
                            subagent_id: Some(id),
                            ..
                        },
                        ..
                    } if id == "old-idle-1"
                )
            })
    });
    assert!(after_wake.iter().any(|e| matches!(
        e,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                subagent_id: Some(id),
                ..
            },
            ..
        } if id == "old-idle-1"
    )));
    assert_eq!(
        rpc_methods_for_session(&log_path, "old-idle-1"),
        vec!["session/resume".to_string()]
    );
    assert!(rpc_methods_for_session(&log_path, "old-idle-2").is_empty());

    // 结束后二次唤醒不再重复调用 session/resume 或 session/load。
    upsert_child(
        &conn,
        "old-idle-1",
        "parent-sess-1",
        Some("Historic Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "04",
    );
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        has_roster_status(evts, "old-idle-1", SubagentRosterStatus::Ended)
    });
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        turn_completed_count(evts) >= 2
    });
    upsert_child(
        &conn,
        "old-idle-1",
        "parent-sess-1",
        Some("Historic Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "05",
    );
    handle
        .send_message("wake old again".into())
        .expect("prompt 3");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        count_roster_status(evts, "old-idle-1", SubagentRosterStatus::Running) == 2
    });
    assert_eq!(
        rpc_methods_for_session(&log_path, "old-idle-1"),
        vec!["session/resume".to_string()]
    );
    handle.shutdown();
}

#[test]
fn cancel_turn_cancels_active_subagents_with_debounce_even_when_parent_turn_idle() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("cancel-sub.jsonl");
    let binary = write_flex_acp_wrapper(dir.path(), "fake-cancel-sub.sh", &log_path, &[]);
    let (_, conn) = init_cli_db(dir.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&event_log)))
            .expect("start");

    assert!(matches!(
        AgentSessionHandle::cancel_turn(&handle),
        Err(AgentSessionError::NoInterruptibleTurn)
    ));

    // 父 Turn 完成后子智能体仍在运行：cancel_turn 允许取消并仅通知子会话。
    handle.send_message("start solo".into()).expect("prompt 1");
    upsert_child(
        &conn,
        "child-solo",
        "parent-sess-1",
        Some("Solo Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "child-solo", SubagentRosterStatus::Running)
            && turn_completed_count(evts) >= 1
    });

    AgentSessionHandle::cancel_turn(&handle).expect("cancel active subagent while parent idle");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        has_roster_status(evts, "child-solo", SubagentRosterStatus::Ended)
            && evts.iter().any(|e| {
                matches!(
                    e,
                    AgentStreamEvent::TurnCanceled { turn_id: None, reason } if reason == "canceled"
                )
            })
    });
    wait_for_rpc_method(&log_path, "child-solo", "session/cancel");
    assert!(!rpc_methods_for_session(&log_path, "parent-sess-1").contains(&"session/cancel".into()));

    // 防抖窗口内 DB 仍残留 RUNNING 时不得瞬时回弹为 Running。
    std::thread::sleep(Duration::from_millis(150));
    {
        let evts = event_log.lock().expect("lock");
        assert_eq!(
            count_roster_status(&evts, "child-solo", SubagentRosterStatus::Running),
            1
        );
    }
    upsert_child(
        &conn,
        "child-solo",
        "parent-sess-1",
        Some("Solo Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "02",
    );

    // 父 Turn 与子智能体同时活跃时，双方都收到 session/cancel。
    handle.send_message("wait_cancel".into()).expect("prompt 2");
    upsert_child(
        &conn,
        "child-both",
        "parent-sess-1",
        Some("Both Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "03",
    );
    wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "child-both", SubagentRosterStatus::Running)
    });
    AgentSessionHandle::cancel_turn(&handle).expect("cancel both parent and child");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        has_roster_status(evts, "child-both", SubagentRosterStatus::Ended)
            && evts.iter().any(|e| {
                matches!(
                    e,
                    AgentStreamEvent::TurnCanceled { reason, .. } if reason == "cancelled"
                )
            })
    });
    wait_for_rpc_method(&log_path, "child-both", "session/cancel");
    wait_for_rpc_method(&log_path, "parent-sess-1", "session/cancel");
    handle.shutdown();
}

#[test]
fn process_exit_shutdown_hang_prevention_and_child_notification_isolation() {
    // 1. 进程级隔离 + 崩溃自动收口运行中子智能体
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("isolation.jsonl");
    let binary = write_flex_acp_wrapper(
        dir.path(),
        "fake-iso.sh",
        &log_path,
        &[("FAKE_ISOLATION_CHILD", "child-iso")],
    );
    let (_, conn) = init_cli_db(dir.path());
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&event_log)))
            .expect("start");
    let initial_len = event_log.lock().expect("lock").len();

    handle.send_message("run iso".into()).expect("prompt 1");
    upsert_child(
        &conn,
        "child-iso",
        "parent-sess-1",
        Some("Iso"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "child-iso", SubagentRosterStatus::Running)
            && evts.iter().any(|e| {
                matches!(
                    e,
                    AgentStreamEvent::Timeline {
                        item: AgentTimelineItem::AssistantMessage {
                            subagent_id: Some(id),
                            ..
                        },
                        ..
                    } if id == "child-iso"
                )
            })
            && turn_completed_count(evts) >= 1
    });

    {
        let evts = event_log.lock().expect("lock");
        let after_start = &evts[initial_len..];
        assert!(!after_start.iter().any(|e| matches!(
            e,
            AgentStreamEvent::ModelChanged { .. }
                | AgentStreamEvent::EffortChanged { .. }
                | AgentStreamEvent::ModeChanged { .. }
                | AgentStreamEvent::UsageUpdated { .. }
                | AgentStreamEvent::SessionTitleUpdated { .. }
        )));
    }
    assert_eq!(
        handle.list_models().expect("models")[0].model_id,
        "m-default"
    );

    handle.send_message("crash_now".into()).expect("prompt 2");
    let crashed = wait_until(Duration::from_secs(3), &event_log, |evts| {
        has_roster_status(evts, "child-iso", SubagentRosterStatus::Ended)
            && evts
                .iter()
                .any(|e| matches!(e, AgentStreamEvent::TurnFailed { .. }))
    });
    assert!(has_roster_status(
        &crashed,
        "child-iso",
        SubagentRosterStatus::Ended
    ));
    handle.shutdown();

    // 2. shutdown 快速打断阻塞中的 session/load 并 join watcher 线程 + 补发 Ended
    let dir2 = tempfile::tempdir().expect("tempdir2");
    let log2 = dir2.path().join("hang.jsonl");
    let bin2 = write_flex_acp_wrapper(
        dir2.path(),
        "fake-hang.sh",
        &log2,
        &[("FAKE_HANG_CHILD_LOAD", "1")],
    );
    let (_, conn2) = init_cli_db(dir2.path());
    let ev2 = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle2 =
        AntigravitySessionHandle::start(base_config(&bin2, dir2.path(), Arc::clone(&ev2)))
            .expect("start hang");
    handle2.send_message("start hang".into()).expect("prompt");
    upsert_child(
        &conn2,
        "child-hang",
        "parent-sess-1",
        Some("Hang"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    wait_until(Duration::from_secs(3), &ev2, |evts| {
        has_roster_status(evts, "child-hang", SubagentRosterStatus::Running)
    });
    let start_shutdown = Instant::now();
    handle2.shutdown();
    assert!(
        start_shutdown.elapsed() < Duration::from_secs(2),
        "shutdown must unblock session/load and join watcher rapidly"
    );
    let final_ev = ev2.lock().expect("lock").clone();
    assert!(has_roster_status(
        &final_ev,
        "child-hang",
        SubagentRosterStatus::Ended
    ));
}
