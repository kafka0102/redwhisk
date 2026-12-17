//! Antigravity 子智能体集成测试共用 fake ACP 脚本与 SQLite/Transcript 构造辅助。

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};

use super::session_test_support::write_script;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};

pub(super) const FLEX_SUBAGENT_ACP_PY: &str = r#"#!/usr/bin/env python3
import json
import os
import sqlite3
import sys
import time

log_path = "__LOG__"
parent_id = os.environ.get("FAKE_PARENT_ID", "parent-sess-1")
reject_child_load = os.environ.get("FAKE_REJECT_CHILD_LOAD", "0") == "1"
hang_child_load = os.environ.get("FAKE_HANG_CHILD_LOAD", "0") == "1"
db_path = os.environ.get("FAKE_DB_PATH", "")

def log_line(obj):
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(obj) + "\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def emit_update(sess_id, update):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sess_id, "update": update}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}
    log_line({"method": method, "params": params})

    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"protocolVersion": 1}})
    elif method == "session/new":
        send({
            "jsonrpc": "2.0", "id": msg_id,
            "result": {
                "sessionId": parent_id,
                "models": {"availableModels": [{"modelId": "m-default", "name": "Default"}], "currentModelId": "m-default"},
                "modes": {"availableModes": [{"id": "auto", "name": "Auto"}, {"id": "read-only", "name": "ReadOnly"}], "currentModeId": "auto"}
            }
        })
    elif method in ("session/load", "session/resume"):
        sid = params.get("sessionId")
        if sid == parent_id:
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": parent_id}})
        elif method == "session/load" and hang_child_load:
            time.sleep(10)
        elif method == "session/load" and reject_child_load:
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32001, "message": "load unsupported"}})
        else:
            if sid == os.environ.get("FAKE_ISOLATION_CHILD", ""):
                emit_update(sid, {"sessionUpdate": "config_option_update", "configOptions": [{"id": "model", "currentValue": "hijack-model", "options": [{"value": "hijack-model", "name": "Hijack"}]}, {"id": "thought_level", "currentValue": "high", "options": [{"value": "high", "name": "High"}]}]})
                emit_update(sid, {"sessionUpdate": "current_mode_update", "currentModeId": "read-only"})
                emit_update(sid, {"sessionUpdate": "usage_update", "used": 99999, "size": 100000})
                emit_update(sid, {"sessionUpdate": "session_info_update", "title": "Hijacked Title"})
            emit_update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"hello from {sid}"}})
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"sessionId": sid}})
    elif method == "session/prompt":
        prompt_text = json.dumps(params.get("prompt") or [])
        if "parallel_calls" in prompt_text:
            emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-1", "name": "invoke_subagent", "status": "in_progress", "rawInput": {"Role": "Alpha"}})
            emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-2", "name": "invoke_subagent", "status": "in_progress", "rawInput": {"Role": "Beta"}})
            time.sleep(0.35)
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        elif "fifo_calls" in prompt_text:
            emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-f1", "name": "invoke_subagent", "status": "in_progress", "rawInput": {"Role": "First"}})
            emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-f2", "name": "invoke_subagent", "status": "in_progress", "rawInput": {"Role": "Second"}})
            time.sleep(0.35)
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        elif "flush_on_finish" in prompt_text and db_path:
            time.sleep(0.05)
            conn = sqlite3.connect(db_path, timeout=5.0)
            conn.execute("INSERT OR REPLACE INTO conversation_summaries VALUES ('flush-child', ?, 'Flush Child', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '01')", (parent_id,))
            conn.commit()
            conn.close()
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
        elif "crash_now" in prompt_text:
            time.sleep(0.15)
            sys.stderr.write("subagent boom\n")
            sys.stderr.flush()
            sys.exit(1)
        elif "wait_cancel" in prompt_text:
            emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "waiting"}})
            for next_raw in sys.stdin:
                next_raw = next_raw.strip()
                if not next_raw:
                    continue
                next_msg = json.loads(next_raw)
                log_line({"method": next_msg.get("method"), "params": next_msg.get("params") or {}})
                if next_msg.get("method") == "session/cancel" and (next_msg.get("params") or {}).get("sessionId") == parent_id:
                    break
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "cancelled"}})
        else:
            emit_update(parent_id, {"sessionUpdate": "tool_call", "toolCallId": "call-invoke-1", "name": "invoke_subagent", "title": "Run invoke_subagent", "kind": "other", "status": "in_progress", "rawInput": {"Role": "Researcher"}})
            emit_update(parent_id, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "delegated"}})
            time.sleep(0.25)
            send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif method == "session/cancel":
        pass
    elif msg_id is not None:
        send({"jsonrpc": "2.0", "id": msg_id, "result": {}})
"#;

pub(super) fn write_flex_acp_wrapper(
    dir: &Path,
    name: &str,
    log_path: &Path,
    envs: &[(&str, &str)],
) -> PathBuf {
    let py_path = write_script(
        dir,
        &format!("{name}.py"),
        &FLEX_SUBAGENT_ACP_PY.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let mut lines = vec!["#!/usr/bin/env bash".to_string()];
    for (k, v) in envs {
        lines.push(format!("export {k}='{v}'"));
    }
    lines.push(format!("exec python3 '{}'", py_path.to_string_lossy()));
    write_script(dir, name, &lines.join("\n"))
}

pub(super) fn init_cli_db(config_home: &Path) -> (PathBuf, Connection) {
    let cli_dir = config_home.join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&cli_dir).expect("create cli dir");
    let db_path = cli_dir.join("conversation_summaries.db");
    let conn = Connection::open(&db_path).expect("open sqlite db");
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .expect("set sqlite busy_timeout");
    conn.execute_batch(
        "PRAGMA synchronous = OFF;
        CREATE TABLE IF NOT EXISTS conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            last_modified_time TEXT
        );",
    )
    .expect("create conversation_summaries table");
    (cli_dir, conn)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn upsert_child(
    conn: &Connection,
    id: &str,
    parent_id: &str,
    title: Option<&str>,
    agent_name: Option<&str>,
    status: &str,
    not_fully_idle: i64,
    killed: i64,
    modified_at: &str,
) {
    conn.execute(
        "INSERT OR REPLACE INTO conversation_summaries VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            parent_id,
            title,
            agent_name,
            status,
            not_fully_idle,
            killed,
            modified_at
        ],
    )
    .expect("upsert child row");
}

pub(super) fn write_transcript(cli_dir: &Path, parent_id: &str, pairs: &[(&str, &str, &str)]) {
    let logs_dir = cli_dir
        .join("brain")
        .join(parent_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&logs_dir).expect("create logs dir");
    let tool_calls: Vec<_> = pairs
        .iter()
        .map(|(_, role, type_name)| {
            serde_json::json!({
                "name": "invoke_subagent",
                "args": { "Role": role, "TypeName": type_name }
            })
        })
        .collect();
    let mut lines = vec![serde_json::json!({
        "type": "PLANNER_RESPONSE",
        "tool_calls": tool_calls
    })
    .to_string()];
    for (child_id, _, _) in pairs {
        lines.push(
            serde_json::json!({
                "type": "GENERIC",
                "text": format!("Created the following subagent: {{\"conversationId\": \"{child_id}\"}}")
            })
            .to_string(),
        );
    }
    fs::write(logs_dir.join("transcript.jsonl"), lines.join("\n")).expect("write transcript");
}

pub(super) fn rpc_methods_for_session(log_path: &Path, session_id: &str) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(log_path) else {
        return Vec::new();
    };
    raw.lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|entry| entry["params"]["sessionId"].as_str() == Some(session_id))
        .filter_map(|entry| entry["method"].as_str().map(str::to_string))
        .collect()
}

pub(super) fn wait_for_rpc_method(log_path: &Path, session_id: &str, method: &str) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if rpc_methods_for_session(log_path, session_id)
            .iter()
            .any(|m| m == method)
        {
            return;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for RPC {method} on {session_id}: {:?}",
            rpc_methods_for_session(log_path, session_id)
        );
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

pub(super) fn has_roster_status(
    events: &[AgentStreamEvent],
    target_id: &str,
    target_status: SubagentRosterStatus,
) -> bool {
    events.iter().any(|e| {
        matches!(
            e,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster { subagent_id, status },
                ..
            } if subagent_id == target_id && *status == target_status
        )
    })
}

pub(super) fn count_roster_status(
    events: &[AgentStreamEvent],
    target_id: &str,
    target_status: SubagentRosterStatus,
) -> usize {
    events
        .iter()
        .filter(|e| {
            matches!(
                e,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::SubagentRoster { subagent_id, status },
                    ..
                } if subagent_id == target_id && *status == target_status
            )
        })
        .count()
}
