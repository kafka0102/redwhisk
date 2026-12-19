use std::fs;
use std::path::Path;

use rusqlite::{params, Connection};
use serde_json::json;

use super::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use super::tui_antigravity_turn_sync_tests::{create_summaries_db, upsert_summary};
use super::tui_hook_turn::{
    apply_tui_hook_event, forget_tui_hook_turn_clock, note_tui_hook_turn_started, TuiHookSource,
};
use super::tui_hook_turn_tests::{database, event, insert_session, read_turn, tui, SessionSeed};
use crate::db::agent_session_repository::AgentSessionRepository;

pub(super) fn seed(
    db: &Connection,
    id: i64,
    agent_type: &'static str,
    prov: Option<&'static str>,
    is_turn_running: i64,
    attention: &'static str,
) {
    insert_session(
        db,
        SessionSeed {
            provider_session_id: prov,
            is_turn_running,
            attention,
            ..tui(id, agent_type)
        },
    );
}

fn attach_running_issue(db: &Connection, issue_id: i64, session_id: i64) {
    db.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, 1, ?1, 'Test issue', '', 'running', 1, 1, 0)",
        params![issue_id],
    )
    .expect("insert issue");
    db.execute(
        "UPDATE agent_sessions SET issue_id = ?1 WHERE id = ?2",
        params![issue_id, session_id],
    )
    .expect("link issue");
}

fn read_issue_status(db: &Connection, issue_id: i64) -> String {
    db.query_row(
        "SELECT status FROM issues WHERE id = ?1",
        params![issue_id],
        |r| r.get(0),
    )
    .expect("read issue status")
}

fn write_transcript_line(cli_root: &Path, conv_id: &str, line: String) {
    let dir = cli_root
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&dir).expect("create logs dir");
    fs::write(dir.join("transcript.jsonl"), format!("{line}\n")).expect("write transcript");
}

pub(super) fn write_ask_transcript(cli_root: &Path, conv_id: &str, step_index: i64) {
    let line = json!({
        "step_index": step_index,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": format!("2026-12-16T05:0{step_index}:00Z"),
        "tool_calls": [{"name": "ask_question"}]
    })
    .to_string();
    write_transcript_line(cli_root, conv_id, line);
}

pub(super) fn write_done_transcript(cli_root: &Path, conv_id: &str) {
    let line = json!({
        "step_index": 99,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "content": "all done"
    })
    .to_string();
    write_transcript_line(cli_root, conv_id, line);
}

#[test]
fn idle_root_ask_question_sets_attention_deduplicates_and_triggers_on_new_question() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "root-901", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    write_ask_transcript(dir.path(), "root-901", 1);

    let db = database();
    seed(&db, 901, "antigravity", Some("root-901"), 0, "none");
    attach_running_issue(&db, 9010, 901);
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![901]
    );
    assert_eq!(read_turn(&db, 901).attention, "requested");
    assert_eq!(read_issue_status(&db, 9010), "running");

    // 用户点击终端清除 attention 后，停在同一条 ask_question 时不重复置位。
    assert!(repository.clear_tui_hook_attention(901).expect("clear"));
    assert_eq!(read_turn(&db, 901).attention, "none");
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_005_000)
        .is_empty());
    assert_eq!(read_turn(&db, 901).attention, "none");

    // 产生下一条新 ask_question 后再次触发待确认。
    write_ask_transcript(dir.path(), "root-901", 2);
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_010_000),
        vec![901]
    );
    assert_eq!(read_turn(&db, 901).attention, "requested");

    // 已是 requested 时遇到新 ask_question 不再重复报告变更。
    write_ask_transcript(dir.path(), "root-901", 3);
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_015_000)
        .is_empty());
    assert_eq!(read_turn(&db, 901).attention, "requested");
}

#[test]
fn missed_stop_debounce_and_recent_hook_guard_gate_attention_request() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "root-902", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    write_ask_transcript(dir.path(), "root-902", 1);

    let db = database();
    seed(&db, 902, "antigravity", Some("root-902"), 1, "none");
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    // 5s 保护窗内既不清 turn 也不置 attention。
    note_tui_hook_turn_started(902, 20_000_000);
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_004_000)
        .is_empty());
    assert_eq!(read_turn(&db, 902).is_turn_running, 1);
    assert_eq!(read_turn(&db, 902).attention, "none");

    // 第 1 拍空闲防抖：不清 turn 也不置 attention。
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_010_000)
        .is_empty());
    assert_eq!(read_turn(&db, 902).is_turn_running, 1);
    assert_eq!(read_turn(&db, 902).attention, "none");

    // 第 2 拍空闲：同步清 turn 且置 attention='requested'。
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_015_000),
        vec![902]
    );
    assert_eq!(read_turn(&db, 902).is_turn_running, 0);
    assert_eq!(read_turn(&db, 902).attention, "requested");
    forget_tui_hook_turn_clock(902);
}

#[test]
fn subagent_active_completion_or_child_question_never_triggers_attention_or_review() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    let db = database();
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    // 1) 根 IDLE 且末尾有 ask_question，但子代理 RUNNING（以及另一条仅 not_fully_idle=1）-> 保持 running，不置 attention/review。
    upsert_summary(&summaries, "root-903", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-903",
        "root-903",
        "CASCADE_RUN_STATUS_RUNNING",
        0,
        0,
    );
    write_ask_transcript(dir.path(), "root-903", 1);
    seed(&db, 903, "antigravity", Some("root-903"), 1, "none");
    attach_running_issue(&db, 9030, 903);

    upsert_summary(&summaries, "root-904", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-904",
        "root-904",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
    );
    write_ask_transcript(dir.path(), "root-904", 1);
    seed(&db, 904, "antigravity", Some("root-904"), 0, "none");

    // 2) 双子代理：A 已 IDLE、B 仍 RUNNING -> 保持运行态、attention='none'。
    upsert_summary(&summaries, "root-905", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-905-a",
        "root-905",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    upsert_summary(
        &summaries,
        "child-905-b",
        "root-905",
        "CASCADE_RUN_STATUS_RUNNING",
        0,
        0,
    );
    seed(&db, 905, "antigravity", Some("root-905"), 1, "none");
    attach_running_issue(&db, 9050, 905);

    // 3) 子代理完成后根正常结束（无 ask_question）-> turn 清 0，attention='none'，issue 保持 running。
    upsert_summary(&summaries, "root-906", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-906",
        "root-906",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    write_done_transcript(dir.path(), "root-906");
    seed(&db, 906, "antigravity", Some("root-906"), 1, "none");
    attach_running_issue(&db, 9060, 906);

    // 4) 仅子代理自己的 transcript 末尾有 ask_question，根无 -> 不置 attention。
    upsert_summary(&summaries, "root-907", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-907",
        "root-907",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    write_done_transcript(dir.path(), "root-907");
    write_ask_transcript(dir.path(), "child-907", 1);
    seed(&db, 907, "antigravity", Some("root-907"), 0, "none");

    for tick in [20_000_000, 20_010_000, 20_020_000] {
        sync.sync_once(&repository, Some(&db_path), tick);
    }

    assert_eq!(read_turn(&db, 903).is_turn_running, 1);
    assert_eq!(read_turn(&db, 903).attention, "none");
    assert_eq!(read_issue_status(&db, 9030), "running");
    assert_eq!(read_turn(&db, 904).attention, "none");
    assert_eq!(read_turn(&db, 905).is_turn_running, 1);
    assert_eq!(read_turn(&db, 905).attention, "none");
    assert_eq!(read_issue_status(&db, 9050), "running");
    assert_eq!(read_turn(&db, 906).is_turn_running, 0);
    assert_eq!(read_turn(&db, 906).attention, "none");
    assert_eq!(read_issue_status(&db, 9060), "running");
    assert_eq!(read_turn(&db, 907).attention, "none");

    // 5) 子代理 Stop hook 保持 is_turn_running=1 且不触发 attention。
    let sub_stop = apply_tui_hook_event(
        &repository,
        &event(
            903,
            TuiHookSource::Antigravity,
            "Stop",
            json!({"conversationId": "child-903", "rootConversationId": "root-903"}),
        ),
        20_025_000,
    )
    .expect("subagent stop");
    assert!(!sub_stop.changed);
    assert_eq!(read_turn(&db, 903).is_turn_running, 1);
    assert_eq!(read_turn(&db, 903).attention, "none");

    for id in [903, 904, 905] {
        forget_tui_hook_turn_clock(id);
    }
}

#[test]
fn clears_attention_on_tree_resume_answered_transcript_and_pre_invocation_hook() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    let db = database();
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    // 1) 树恢复运行（Some(true)）时自动清 attention。
    upsert_summary(
        &summaries,
        "root-908",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        0,
        0,
    );
    seed(&db, 908, "antigravity", Some("root-908"), 1, "requested");
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![908]
    );
    assert_eq!(read_turn(&db, 908).attention, "none");

    // 2) 树空闲且 transcript 已推进到非 ask_question 时自动清 attention。
    upsert_summary(&summaries, "root-909", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    write_done_transcript(dir.path(), "root-909");
    seed(&db, 909, "antigravity", Some("root-909"), 0, "requested");
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![909]
    );
    assert_eq!(read_turn(&db, 909).attention, "none");

    // 3) Antigravity PreInvocation Start/KeepAlive 清 attention；
    // Codex Start、Antigravity PostToolUse/PostInvocation KeepAlive、json、stopped 不清 attention。
    seed(&db, 910, "antigravity", None, 0, "requested");
    seed(&db, 911, "antigravity", None, 1, "requested");
    seed(&db, 912, "codex", None, 0, "requested");
    seed(&db, 915, "antigravity", None, 1, "requested");
    insert_session(
        &db,
        SessionSeed {
            display_mode: "json",
            attention: "requested",
            ..tui(913, "antigravity")
        },
    );
    insert_session(
        &db,
        SessionSeed {
            status: "stopped",
            attention: "requested",
            ..tui(914, "antigravity")
        },
    );

    let start = apply_tui_hook_event(
        &repository,
        &event(910, TuiHookSource::Antigravity, "PreInvocation", json!({})),
        20_010_000,
    )
    .expect("start");
    assert!(start.changed);
    assert_eq!(read_turn(&db, 910).attention, "none");

    let keep = apply_tui_hook_event(
        &repository,
        &event(911, TuiHookSource::Antigravity, "PreInvocation", json!({})),
        20_010_000,
    )
    .expect("keep");
    assert!(keep.changed);
    assert_eq!(keep.list_changed_reason, Some("tui_hook_turn"));
    assert!(!keep.marked_running);
    assert_eq!(read_turn(&db, 911).attention, "none");

    let codex_start = apply_tui_hook_event(
        &repository,
        &event(912, TuiHookSource::Codex, "PreToolUse", json!({})),
        20_010_000,
    )
    .expect("codex start");
    assert!(codex_start.changed);
    assert_eq!(read_turn(&db, 912).attention, "requested");

    for post_name in ["PostToolUse", "PostInvocation"] {
        let post = apply_tui_hook_event(
            &repository,
            &event(915, TuiHookSource::Antigravity, post_name, json!({})),
            20_010_000,
        )
        .expect(post_name);
        assert!(!post.changed, "{post_name}");
        assert_eq!(read_turn(&db, 915).attention, "requested", "{post_name}");
    }

    for id in [913, 914] {
        let out = apply_tui_hook_event(
            &repository,
            &event(id, TuiHookSource::Antigravity, "PreInvocation", json!({})),
            20_010_000,
        )
        .expect("other");
        assert!(!out.changed, "{id}");
        assert_eq!(read_turn(&db, id).attention, "requested", "{id}");
    }

    for id in [908, 910, 911, 912, 915] {
        forget_tui_hook_turn_clock(id);
    }
}
