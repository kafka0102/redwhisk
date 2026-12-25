//! `idle_turn_reconcile` 纯单元测试：schema 兼容、工作流子会话、tasks 签名、transcript 尾行与状态机隔离。

use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::tempdir;

use super::*;

fn create_legacy_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory sqlite");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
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
    .expect("create legacy table");
    conn
}

fn create_full_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory sqlite");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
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
    .expect("create full table");
    conn
}

fn insert_full(
    conn: &Connection,
    id: &str,
    parent_id: &str,
    spawner_id: &str,
    status: &str,
    not_fully_idle: i64,
    killed: i64,
    has_waiting_steps: i64,
) {
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, ?2, ?3, 't', NULL, ?4, ?5, ?6, ?7, '01')",
        params![
            id,
            parent_id,
            spawner_id,
            status,
            not_fully_idle,
            killed,
            has_waiting_steps
        ],
    )
    .expect("insert full row");
}

fn write_task_file(cli_dir: &Path, session_id: &str, name: &str, content: &str) -> PathBuf {
    let dir = cli_dir
        .join("brain")
        .join(session_id)
        .join(".system_generated")
        .join("tasks");
    fs::create_dir_all(&dir).expect("mkdir tasks");
    let path = dir.join(name);
    fs::write(&path, content).expect("write task");
    path
}

#[test]
fn root_status_supports_legacy_and_full_schemas_and_waiting_or_killed_flags() {
    let legacy = create_legacy_db();
    assert_eq!(detect_optional_summary_columns(&legacy), (false, false));
    legacy
        .execute(
            "INSERT INTO conversation_summaries VALUES ('r1', '', 't', NULL, 'CASCADE_RUN_STATUS_IDLE', 1, 0, '01')",
            [],
        )
        .expect("insert legacy");
    let status = query_root_summary_status_on_conn(&legacy, "r1").expect("legacy status");
    assert!(!status.cascade_running);
    assert!(status.cascade_idle);
    assert!(status.not_fully_idle);
    assert!(!status.killed);
    assert!(!status.has_waiting_steps);
    assert!(status.is_running());
    assert!(status.is_idle_without_waiting_steps());
    assert!(!has_running_spawned_descendant_on_conn(&legacy, "r1"));

    let full = create_full_db();
    assert_eq!(detect_optional_summary_columns(&full), (true, true));
    insert_full(&full, "idle-ok", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0, 0);
    insert_full(&full, "waiting", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0, 1);
    insert_full(&full, "killed", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 1, 0);
    insert_full(
        &full,
        "running",
        "",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        0,
    );
    insert_full(&full, "empty", "", "", "", 0, 0, 0);

    assert!(query_root_summary_status_on_conn(&full, "idle-ok")
        .unwrap()
        .is_idle_without_waiting_steps());
    assert!(!query_root_summary_status_on_conn(&full, "waiting")
        .unwrap()
        .is_idle_without_waiting_steps());
    let killed = query_root_summary_status_on_conn(&full, "killed").unwrap();
    assert!(!killed.is_running());
    assert!(!killed.is_idle_without_waiting_steps());
    assert!(!query_root_summary_status_on_conn(&full, "running")
        .unwrap()
        .is_idle_without_waiting_steps());
    assert!(!query_root_summary_status_on_conn(&full, "empty")
        .unwrap()
        .is_idle_without_waiting_steps());
    assert_eq!(query_root_summary_status_on_conn(&full, "missing"), None);
}

#[test]
fn spawned_descendant_query_tracks_direct_nested_and_idle_children() {
    let conn = create_full_db();
    insert_full(&conn, "root-a", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0, 0);
    insert_full(
        &conn,
        "wf-1",
        "",
        "root-a",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        0,
    );
    assert!(has_running_spawned_descendant_on_conn(&conn, "root-a"));

    insert_full(&conn, "root-b", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0, 0);
    insert_full(
        &conn,
        "wf-2",
        "",
        "root-b",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        0,
    );
    assert!(!has_running_spawned_descendant_on_conn(&conn, "root-b"));

    insert_full(
        &conn,
        "wf-2-child",
        "wf-2",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
        0,
    );
    assert!(has_running_spawned_descendant_on_conn(&conn, "root-b"));

    insert_full(&conn, "root-c", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0, 0);
    insert_full(
        &conn,
        "wf-killed",
        "",
        "root-c",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        1,
        0,
    );
    assert!(!has_running_spawned_descendant_on_conn(&conn, "root-c"));
}

#[test]
fn tasks_dir_signature_detects_missing_new_file_and_appended_bytes() {
    let tmp = tempdir().expect("tempdir");
    let empty = tasks_dir_signature(tmp.path(), "sess-1");
    assert_eq!(empty, TasksDirSignature::default());
    assert_eq!(
        tasks_dir_signature(tmp.path(), "../escape"),
        TasksDirSignature::default()
    );

    let f1 = write_task_file(tmp.path(), "sess-1", "task-1.log", "line1\n");
    let sig1 = tasks_dir_signature(tmp.path(), "sess-1");
    assert_eq!(sig1.file_count, 1);
    assert_eq!(sig1.total_len, 6);
    assert_eq!(sig1, tasks_dir_signature(tmp.path(), "sess-1"));

    fs::write(&f1, "line1\nline2\n").expect("append task-1");
    let sig2 = tasks_dir_signature(tmp.path(), "sess-1");
    assert_ne!(sig2, sig1);
    assert_eq!(sig2.total_len, 12);

    write_task_file(tmp.path(), "sess-1", "task-2.log", "ok");
    let sig3 = tasks_dir_signature(tmp.path(), "sess-1");
    assert_eq!(sig3.file_count, 2);
    assert_ne!(sig3, sig2);
}

#[test]
fn plain_final_planner_response_rejects_tool_calls_non_done_non_model_and_empty_text() {
    assert!(is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "source": "MODEL",
        "content": "完成，请回复 1–3。"
    })));
    assert!(is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "tool_calls": [],
        "text": "ok"
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "source": "MODEL",
        "content": "asking",
        "tool_calls": [{"name": "ask_question"}]
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "source": "MODEL",
        "content": "running",
        "toolCalls": [{"name": "run_command"}]
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "RUNNING",
        "content": "partial"
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "GENERIC",
        "status": "DONE",
        "content": "tool output"
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "SYSTEM_MESSAGE",
        "status": "DONE",
        "content": "task done"
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "source": "USER",
        "content": "hi"
    })));
    assert!(!is_plain_final_planner_response(&json!({
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "content": "   \n\t "
    })));
    assert!(!is_safe_session_id("../escape"));
    assert!(!is_safe_session_id("a/b"));
    assert!(!is_safe_session_id("a\\b"));
    assert!(!is_safe_session_id(""));
    assert!(is_safe_session_id("624b55f6-232d-4163-a4a1-e15856137930"));
}

#[test]
fn idle_state_machine_resets_on_non_assistant_work_transient_error_and_tasks_growth() {
    let mut state = IdleTurnReconcileState::default();
    let t0 = Instant::now();
    let quiet = Duration::from_millis(100);
    let sig_a = TasksDirSignature {
        file_count: 1,
        total_len: 10,
        max_modified_ns: Some(1),
    };
    let sig_b = TasksDirSignature {
        file_count: 1,
        total_len: 20,
        max_modified_ns: Some(2),
    };

    state.begin_turn(t0);
    assert!(!state.parent_last_work_was_assistant);
    assert!(!state.evaluate_poll(true, sig_a, t0 + Duration::from_secs(5), quiet));

    // 子会话与非 session/update 通知不得修改主状态。
    state.observe_notification(
        true,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "child" } } }),
        t0 + Duration::from_millis(10),
    );
    assert!(!state.parent_last_work_was_assistant);

    // 瞬时错误 chunk 不置 parent_last_work_was_assistant。
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "text": "⚠ NOT_FOUND (code 404): Requested entity was not found." }
            }
        }),
        t0 + Duration::from_millis(20),
    );
    assert!(!state.parent_last_work_was_assistant);

    // 正常正文后接 tool_call 或思考会清除标记。
    let t_msg = t0 + Duration::from_millis(30);
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "final" } } }),
        t_msg,
    );
    assert!(state.parent_last_work_was_assistant);
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_thought_chunk", "content": { "text": "hmm" } } }),
        t_msg + Duration::from_millis(10),
    );
    assert!(!state.parent_last_work_was_assistant);

    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "done" } } }),
        t_msg + Duration::from_millis(20),
    );
    assert!(state.parent_last_work_was_assistant);
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "tool_call" } }),
        t_msg + Duration::from_millis(30),
    );
    assert!(!state.parent_last_work_was_assistant);

    // 正文完成后等待静默窗；若 tasks 签名变化则重置计时。
    let t_done = t0 + Duration::from_millis(100);
    state.observe_notification(
        false,
        METHOD_SESSION_UPDATE,
        &json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "answer" } } }),
        t_done,
    );
    assert!(!state.evaluate_poll(true, sig_a, t_done + Duration::from_millis(50), quiet));
    let t_grow = t_done + Duration::from_millis(150);
    assert!(!state.evaluate_poll(true, sig_b, t_grow, quiet));
    assert!(!state.evaluate_poll(true, sig_b, t_grow + Duration::from_millis(50), quiet));
    assert!(!state.evaluate_poll(true, sig_b, t_grow + Duration::from_millis(110), quiet));
    assert!(state.evaluate_poll(true, sig_b, t_grow + Duration::from_millis(130), quiet));

    // steer 重置标记。
    state.on_steer(t_grow + Duration::from_millis(140));
    assert!(!state.parent_last_work_was_assistant);
    assert!(!state.evaluate_poll(true, sig_b, t_grow + Duration::from_secs(10), quiet));
}
