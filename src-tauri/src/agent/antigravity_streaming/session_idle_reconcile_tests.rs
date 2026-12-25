//! Antigravity ACP 残留后台任务导致根会话卡在 `CASCADE_RUN_STATUS_IDLE + not_fully_idle=1` 集成测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{params, Connection};
use serde_json::json;

use super::session::{AntigravitySessionConfig, AntigravitySessionHandle};
use super::session_test_support::{base_config, timeline_texts, wait_until, write_script};
use crate::types::agent_session_stream::AgentStreamEvent;

const STALLED_BG_ACP_PY: &str = r#"#!/usr/bin/env python3
import json, os, sys, threading, time

parent_id = os.environ.get("FAKE_PARENT_ID", "parent-bg-1")
late_flag = os.environ.get("FAKE_LATE_FLAG", "")
wake_flag = os.environ.get("FAKE_WAKE_FLAG", "")
io_lock = threading.Lock()

def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def emit_update(sess_id, update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sess_id, "update": update}})

def wait_file(path, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if path and os.path.exists(path):
            return True
        time.sleep(0.015)
    return False

def handle_prompt(msg_id, prompt_text):
    if prompt_text == "leaked_bg_shell":
        emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-bg-shell-1", "name": "shell", "kind": "execute", "status": "in_progress", "rawInput": {"command": "pnpm exec tsx -e 'loadApolloEnv()'"}})
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-144", "content": {"type": "text", "text": "回复数字 1–3 即可；若都不合适，直接写你的答案。"}})
        emit_update(parent_id, {"sessionUpdate": "usage_update", "used": 359869, "size": 1048576})
        if late_flag and wait_file(late_flag):
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        if wake_flag and wait_file(wake_flag):
            emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-detached", "content": {"type": "text", "text": "detached follow-up done"}})
    elif prompt_text == "bg_schedule":
        emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-sched-1", "name": "schedule", "status": "in_progress"})
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-sched", "content": {"type": "text", "text": "scheduled timer"}})
    elif prompt_text == "bg_workflow":
        emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-wf-1", "name": "Run run_workflow", "status": "in_progress"})
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-wf", "content": {"type": "text", "text": "workflow started"}})
    elif prompt_text == "bg_permission":
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-perm", "content": {"type": "text", "text": "awaiting approval"}})
        send({"jsonrpc": "2.0", "id": 999, "method": "session/request_permission", "params": {"sessionId": parent_id, "toolCall": {"toolCallId": "perm-1", "title": "run rm"}, "options": [{"optionId": "allow", "kind": "allow_once", "name": "Allow"}]}})
    elif prompt_text == "bg_transient":
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-404", "content": {"type": "text", "text": "⚠ NOT_FOUND (code 404): Requested entity was not found."}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif prompt_text == "hold_silent":
        return
    elif "transient backend error" in prompt_text:
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-retry-ok", "content": {"type": "text", "text": "retry done"}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    else:
        emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "messageId": "step-ok", "content": {"type": "text", "text": f"echo:{prompt_text}"}})
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method, msg_id, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": parent_id}})
    elif method in ("session/load", "session/resume"):
        send({"jsonrpc": "2.0", "id": msg_id, "result": {}})
    elif method == "session/prompt":
        text = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(msg_id, text), daemon=True).start()
"#;

pub(super) fn init_full_summaries_db(config_home: &Path) -> (PathBuf, Connection) {
    let cli_dir = config_home.join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&cli_dir).expect("create cli dir");
    let db_path = cli_dir.join("conversation_summaries.db");
    let conn = Connection::open(&db_path).expect("open sqlite db");
    conn.busy_timeout(Duration::from_secs(5))
        .expect("busy timeout");
    conn.execute_batch(
        "PRAGMA synchronous = OFF;
        CREATE TABLE IF NOT EXISTS conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            spawner_conversation_id TEXT NOT NULL DEFAULT '',
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            has_waiting_steps INTEGER NOT NULL DEFAULT 0,
            last_modified_time TEXT
        );",
    )
    .expect("create full conversation_summaries table");
    (cli_dir, conn)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn upsert_full_summary(
    conn: &Connection,
    id: &str,
    parent_id: &str,
    spawner_id: &str,
    status: &str,
    not_fully_idle: i64,
    killed: i64,
    has_waiting_steps: i64,
    modified_at: &str,
) {
    conn.execute(
        "INSERT OR REPLACE INTO conversation_summaries VALUES (?1, ?2, ?3, 'Root', NULL, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            parent_id,
            spawner_id,
            status,
            not_fully_idle,
            killed,
            has_waiting_steps,
            modified_at
        ],
    )
    .expect("upsert full summary");
}

pub(super) fn write_transcript_tail(cli_dir: &Path, conv_id: &str, line: &serde_json::Value) {
    let logs_dir = cli_dir
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&logs_dir).expect("create transcript logs dir");
    fs::write(logs_dir.join("transcript.jsonl"), format!("{line}\n")).expect("write transcript");
}

fn write_transcript_lines(cli_dir: &Path, conv_id: &str, lines: &[serde_json::Value]) {
    let logs_dir = cli_dir
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&logs_dir).expect("create transcript logs dir");
    let body = lines
        .iter()
        .map(|line| format!("{line}\n"))
        .collect::<String>();
    fs::write(logs_dir.join("transcript.jsonl"), body).expect("write transcript lines");
}

pub(super) fn write_task_log(cli_dir: &Path, conv_id: &str, name: &str, body: &str) {
    let tasks_dir = cli_dir
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("tasks");
    fs::create_dir_all(&tasks_dir).expect("create tasks dir");
    fs::write(tasks_dir.join(name), body).expect("write task log");
}

pub(super) fn done_planner_line(text: &str) -> serde_json::Value {
    json!({
        "step_index": 144,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "content": text,
    })
}

pub(super) fn synthetic_completions(events: &[AgentStreamEvent]) -> Vec<&AgentStreamEvent> {
    events
        .iter()
        .filter(|e| {
            matches!(
                e,
                AgentStreamEvent::TurnCompleted {
                    stop_reason: None,
                    ..
                }
            )
        })
        .collect()
}

pub(super) fn start_stalled_handle(
    dir: &Path,
    envs: &[(&str, &str)],
    retry_delays_ms: Option<Vec<u64>>,
    stalled_quiet_ms: Option<u64>,
    event_log: &Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> (AntigravitySessionHandle, PathBuf, Connection) {
    let (cli_dir, conn) = init_full_summaries_db(dir);
    let py_path = write_script(dir, "fake-agy-stalled-bg.py", STALLED_BG_ACP_PY);
    let mut lines = vec!["#!/usr/bin/env bash".to_string()];
    for (k, v) in envs {
        lines.push(format!("export {k}='{v}'"));
    }
    lines.push(format!("exec python3 '{}'", py_path.to_string_lossy()));
    let binary = write_script(dir, "fake-agy-stalled-bg.sh", &lines.join("\n"));

    let mut cfg: AntigravitySessionConfig = base_config(&binary, dir, Arc::clone(event_log));
    cfg.subagent_poll_interval_ms = Some(20);
    cfg.stalled_bg_idle_quiet_window_ms = Some(stalled_quiet_ms.unwrap_or(60));
    cfg.transient_retry_delays_ms = retry_delays_ms;
    let handle = AntigravitySessionHandle::start(cfg).expect("start handle");
    (handle, cli_dir, conn)
}

#[test]
fn leaked_background_shell_task_settles_stalled_prompt_turn_to_idle() {
    let dir = tempfile::tempdir().expect("temp");
    let late_flag = dir.path().join("late-rpc.flag");
    let late_str = late_flag.to_string_lossy().into_owned();
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) = start_stalled_handle(
        dir.path(),
        &[("FAKE_LATE_FLAG", &late_str)],
        None,
        None,
        &event_log,
    );

    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "2026-12-25T03:42:51Z",
    );
    let usage_line = json!({ "input_tokens": 400, "output_tokens": 80, "cache_read_tokens": 30 });
    let mut done = done_planner_line("回复数字 1–3 即可；若都不合适，直接写你的答案。");
    done["input_tokens"] = json!(50);
    done["output_tokens"] = json!(20);
    write_transcript_lines(&cli_dir, "parent-bg-1", &[usage_line, done]);
    write_task_log(&cli_dir, "parent-bg-1", "task-134.log", "done\n");

    handle
        .send_message("leaked_bg_shell".into())
        .expect("send leaked_bg_shell");
    let settled = wait_until(Duration::from_secs(2), &event_log, |evts| {
        !synthetic_completions(evts).is_empty()
    });
    assert!(!handle.is_turn_active());
    match synthetic_completions(&settled)[0] {
        AgentStreamEvent::TurnCompleted {
            usage: Some(usage), ..
        } => {
            assert_eq!(usage.session_token_input, Some(450));
            assert_eq!(usage.session_token_output, Some(100));
        }
        other => panic!("expected synthetic TurnCompleted with usage, got {other:?}"),
    }

    // 迟到的旧 Turn RPC 响应必须被安全忽略，不触发重复 TurnCompleted。
    fs::write(&late_flag, "1").expect("trigger late rpc");
    // allow-test-sleep: 等待迟到的子进程 RPC 响应经过管道并被处理，确认未补发重复 TurnCompleted
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(
        synthetic_completions(&event_log.lock().expect("lock")).len(),
        1
    );
    assert_eq!(
        event_log
            .lock()
            .expect("lock")
            .iter()
            .filter(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
            .count(),
        1
    );

    // 用户发送下一轮消息应正常开新 Turn 并收到响应。
    handle.send_message("next_turn".into()).expect("next turn");
    let after = wait_until(Duration::from_secs(2), &event_log, |evts| {
        evts.iter()
            .filter(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
            .count()
            >= 2
    });
    assert!(timeline_texts(&after, "assistant")
        .iter()
        .any(|t| t.contains("echo:next_turn")));
    handle.shutdown();
}

#[test]
fn detached_continuation_with_leaked_background_shell_settles_after_quiet_window() {
    let dir = tempfile::tempdir().expect("temp");
    let wake_flag = dir.path().join("wake.flag");
    let wake_str = wake_flag.to_string_lossy().into_owned();
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, cli_dir, conn) = start_stalled_handle(
        dir.path(),
        &[("FAKE_WAKE_FLAG", &wake_str)],
        None,
        None,
        &event_log,
    );

    upsert_full_summary(
        &conn,
        "parent-bg-1",
        "",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
        "2026-12-25T03:42:51Z",
    );
    write_transcript_tail(
        &cli_dir,
        "parent-bg-1",
        &done_planner_line("first stalled done"),
    );
    handle
        .send_message("leaked_bg_shell".into())
        .expect("send first");
    wait_until(Duration::from_secs(2), &event_log, |evts| {
        synthetic_completions(evts).len() == 1
    });

    // 第 1 轮收口后后台唤醒触发 detached 续跑，not_fully_idle 仍为 1。
    write_transcript_tail(
        &cli_dir,
        "parent-bg-1",
        &done_planner_line("detached follow-up done"),
    );
    fs::write(&wake_flag, "1").expect("trigger detached wake");
    let after = wait_until(Duration::from_secs(3), &event_log, |evts| {
        synthetic_completions(evts).len() == 2
    });
    assert!(timeline_texts(&after, "assistant")
        .iter()
        .any(|t| t.contains("detached follow-up done")));
    assert!(!handle.is_detached_active());
    assert!(!handle.is_turn_active());
    handle.shutdown();
}
