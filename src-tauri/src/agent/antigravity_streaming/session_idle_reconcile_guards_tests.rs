//! `idle_turn_reconcile` 负向守卫端到端集成测试（删掉任一守卫即红）。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;

use super::session_idle_reconcile_tests::{
    done_planner_line, start_stalled_handle, synthetic_completions, upsert_full_summary,
    write_task_log, write_transcript_tail,
};
use super::session_test_support::wait_until;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_stream::AgentStreamEvent;

fn assert_never_settles(event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>, wait_ms: u64, label: &str) {
    // allow-test-sleep: 负向守卫需跨越真实 20ms 轮询与 60ms 静默窗，确认期间无误收口
    std::thread::sleep(Duration::from_millis(wait_ms));
    let events = event_log.lock().expect("event log");
    assert_eq!(
        synthetic_completions(&events).len(),
        0,
        "{label} must not settle early: {events:?}"
    );
}

#[test]
fn guard_blocks_settle_for_running_child_or_spawned_workflow_subagent() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
    write_transcript_tail(&cli_dir, "parent-bg-1", &done_planner_line("waiting child"));
    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "01",
    );
    // 1) parent_conversation_id 子智能体仅 not_fully_idle=1。
    upsert_full_summary(
        &conn,
        "child-1",
        "parent-bg-1",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "02",
    );
    handle.send_message("leaked_bg_shell".into()).expect("send");
    assert_never_settles(&event_log, 220, "parent child not_fully_idle=1");
    assert!(handle.is_turn_active());

    // 2) 切换为仅 spawner_conversation_id 工作流子会话 RUNNING。
    upsert_full_summary(
        &conn,
        "child-1",
        "parent-bg-1",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        0,
        "03",
    );
    upsert_full_summary(
        &conn,
        "wf-1",
        "",
        "parent-bg-1",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        0,
        "04",
    );
    assert_never_settles(&event_log, 220, "spawned workflow running");
    assert!(handle.is_turn_active());

    // 子会话全部 IDLE 后恢复收口。
    upsert_full_summary(
        &conn,
        "wf-1",
        "",
        "parent-bg-1",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        0,
        "05",
    );
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        synthetic_completions(evts).len() == 1
    });
    handle.shutdown();
}

#[test]
fn guard_blocks_settle_while_task_log_grows_then_settles_once_quiet() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) =
        start_stalled_handle(dir.path(), &[], None, Some(160), &event_log);
    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "01",
    );
    write_transcript_tail(&cli_dir, "parent-bg-1", &done_planner_line("bg running"));
    write_task_log(&cli_dir, "parent-bg-1", "task-1.log", "tick-0\n");
    handle.send_message("leaked_bg_shell".into()).expect("send");

    for i in 1..=6 {
        // allow-test-sleep: 按 40ms 间隔持续写入任务日志，模拟真实时间窗内持续刷新 160ms 静默计时
        std::thread::sleep(Duration::from_millis(40));
        write_task_log(
            &cli_dir,
            "parent-bg-1",
            "task-1.log",
            &"tick\n".repeat(i + 1),
        );
    }
    assert_eq!(
        synthetic_completions(&event_log.lock().expect("lock")).len(),
        0,
        "must not settle while task log is growing"
    );

    // 停止写入后超过静默窗即干净收口。
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        synthetic_completions(evts).len() == 1
    });
    handle.shutdown();
}

#[test]
fn guard_blocks_settle_for_schedule_workflow_permission_and_retry_backoff() {
    // schedule 工具
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(
            &cli_dir,
            "parent-bg-1",
            &done_planner_line("scheduled timer"),
        );
        handle.send_message("bg_schedule".into()).expect("send");
        assert_never_settles(&event_log, 220, "running schedule tool");
        handle.shutdown();
    }
    // run_workflow 工具
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(
            &cli_dir,
            "parent-bg-1",
            &done_planner_line("workflow started"),
        );
        handle.send_message("bg_workflow".into()).expect("send");
        assert_never_settles(&event_log, 220, "running run_workflow tool");
        handle.shutdown();
    }
    // 待审批权限
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(
            &cli_dir,
            "parent-bg-1",
            &done_planner_line("awaiting approval"),
        );
        handle.send_message("bg_permission".into()).expect("send");
        wait_until(Duration::from_secs(2), &event_log, |evts| {
            evts.iter()
                .any(|e| matches!(e, AgentStreamEvent::PermissionRequested { .. }))
        });
        assert_never_settles(&event_log, 220, "pending permission");
        handle.shutdown();
    }
    // transient_retry 退避中
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) =
            start_stalled_handle(dir.path(), &[], Some(vec![10_000]), None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(&cli_dir, "parent-bg-1", &done_planner_line("done"));
        handle.send_message("bg_transient".into()).expect("send");
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !handle.is_retry_backoff_active() {
            assert!(
                std::time::Instant::now() < deadline,
                "retry backoff not entered"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_never_settles(&event_log, 220, "transient retry backoff");
        handle.shutdown();
    }
}

#[test]
fn guard_blocks_settle_for_waiting_steps_non_final_transcript_and_steer_reset() {
    // has_waiting_steps=1
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            1,
            "01",
        );
        write_transcript_tail(&cli_dir, "parent-bg-1", &done_planner_line("waiting step"));
        handle.send_message("leaked_bg_shell".into()).expect("send");
        assert_never_settles(&event_log, 220, "has_waiting_steps=1");
        handle.shutdown();
    }
    // transcript 末条含 tool_calls / 为 GENERIC
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(
            &cli_dir,
            "parent-bg-1",
            &json!({
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "source": "MODEL",
                "content": "asking",
                "tool_calls": [{"name": "ask_question"}]
            }),
        );
        handle.send_message("leaked_bg_shell".into()).expect("send");
        assert_never_settles(&event_log, 200, "transcript tool_calls");
        write_transcript_tail(
            &cli_dir,
            "parent-bg-1",
            &json!({ "type": "GENERIC", "status": "DONE", "content": "output" }),
        );
        assert_never_settles(&event_log, 200, "transcript GENERIC");
        handle.shutdown();
    }
    // steer_turn 重置计时且不被旧 transcript 误收口
    {
        let dir = tempfile::tempdir().expect("temp");
        let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
        let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
        upsert_full_summary(
            &conn,
            "parent-bg-1",
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            1,
            0,
            0,
            "01",
        );
        write_transcript_tail(&cli_dir, "parent-bg-1", &done_planner_line("old final"));
        handle.send_message("leaked_bg_shell".into()).expect("send");
        // allow-test-sleep: 等待真实时间窗推进至静默窗中途后再发 steer，验证重置计时而非靠未启动掩盖
        std::thread::sleep(Duration::from_millis(35));
        AgentSessionHandle::steer_turn(&handle, "hold_silent".into(), Vec::new()).expect("steer");
        assert_never_settles(&event_log, 240, "steer resets idle reconcile");
        handle.shutdown();
    }
}

#[test]
fn guard_blocks_settle_when_preceding_transcript_step_is_running_background_task() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "01",
    );
    let logs_dir = cli_dir
        .join("brain")
        .join("parent-bg-1")
        .join(".system_generated")
        .join("logs");
    std::fs::create_dir_all(&logs_dir).expect("mkdir logs");
    let transcript = format!(
        "{}\n{}\n{}\n",
        json!({
            "step_index": 123,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [{"name": "run_command"}]
        }),
        json!({
            "step_index": 124,
            "source": "MODEL",
            "type": "GENERIC",
            "status": "RUNNING",
            "content": "Tool is running as a background task with task id: parent-bg-1/task-124"
        }),
        done_planner_line("committing changes while pre-commit runs")
    );
    std::fs::write(logs_dir.join("transcript.jsonl"), transcript).expect("write transcript");

    handle.send_message("leaked_bg_shell".into()).expect("send");
    assert_never_settles(&event_log, 220, "immediate running background task");
    assert!(handle.is_turn_active());
    assert!(!AgentSessionHandle::is_idle_for_hibernation(&handle));
    handle.shutdown();
}

#[test]
fn guard_blocks_settle_after_still_running_notice_and_manage_task_running() {
    let dir = tempfile::tempdir().expect("temp");
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) = start_stalled_handle(dir.path(), &[], None, None, &event_log);
    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "01",
    );
    let logs_dir = cli_dir
        .join("brain")
        .join("parent-bg-1")
        .join(".system_generated")
        .join("logs");
    std::fs::create_dir_all(&logs_dir).expect("mkdir logs");
    let transcript = format!(
        "{}\n{}\n{}\n{}\n",
        json!({
            "step_index": 267,
            "source": "SYSTEM",
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30T01:47:49Z sender=parent-bg-1/task-265 priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 300s: node scripts/run-diff-mutations.mjs\n</SYSTEM_MESSAGE>"
        }),
        json!({
            "step_index": 268,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [{"name": "manage_task"}]
        }),
        json!({
            "step_index": 269,
            "source": "MODEL",
            "type": "GENERIC",
            "status": "DONE",
            "content": "Task: parent-bg-1/task-265\nStatus: RUNNING\nLog: file:///tmp/task-265.log\n"
        }),
        done_planner_line("mutation proof still running in background")
    );
    std::fs::write(logs_dir.join("transcript.jsonl"), transcript).expect("write transcript");

    handle.send_message("leaked_bg_shell".into()).expect("send");
    assert_never_settles(&event_log, 220, "manage_task status running");
    assert!(handle.is_turn_active());
    handle.shutdown();
}
