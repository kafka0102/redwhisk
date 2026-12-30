use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection};

use super::tui_antigravity_turn_sync::{is_conversation_tree_running, AntigravityTuiTurnSync};
use super::tui_hook_turn::{
    expire_silent_tui_hook_turns, forget_tui_hook_turn_clock, note_tui_hook_turn_started,
    tui_hook_turn_last_marked_at, TUI_HOOK_SILENCE_WINDOW,
};
use super::tui_hook_turn_tests::{database, insert_session, read_turn, tui, SessionSeed};
use crate::db::agent_session_repository::AgentSessionRepository;

pub(super) fn create_summaries_db(path: &Path) -> Connection {
    let conn = Connection::open(path).expect("open summaries db");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT '',
            not_fully_idle INTEGER NOT NULL DEFAULT 0,
            killed INTEGER NOT NULL DEFAULT 0
        );",
    )
    .expect("create table");
    conn
}

pub(super) fn upsert_summary(
    conn: &Connection,
    id: &str,
    parent_id: &str,
    status: &str,
    not_fully_idle: i64,
    killed: i64,
) {
    conn.execute(
        "INSERT INTO conversation_summaries (
            conversation_id, parent_conversation_id, status, not_fully_idle, killed
         ) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(conversation_id) DO UPDATE SET
            parent_conversation_id = excluded.parent_conversation_id,
            status = excluded.status,
            not_fully_idle = excluded.not_fully_idle,
            killed = excluded.killed",
        params![id, parent_id, status, not_fully_idle, killed],
    )
    .expect("upsert summary");
}

#[test]
fn tree_running_handles_missing_db_missing_root_subagents_killed_and_cycles() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");

    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), None);

    let conn = create_summaries_db(&db_path);
    assert_eq!(is_conversation_tree_running(&db_path, ""), None);
    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), None);

    upsert_summary(&conn, "root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    assert_eq!(
        is_conversation_tree_running(&db_path, "root-1"),
        Some(false)
    );

    upsert_summary(&conn, "root-1", "", "CASCADE_RUN_STATUS_RUNNING", 0, 0);
    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), Some(true));

    upsert_summary(&conn, "root-1", "", "CASCADE_RUN_STATUS_IDLE", 1, 0);
    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), Some(true));

    // 真实场景：主等子时根对话为 IDLE + not_fully_idle=0，子对话为 RUNNING。
    upsert_summary(&conn, "root-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &conn,
        "child-1",
        "root-1",
        "CASCADE_RUN_STATUS_RUNNING",
        0,
        0,
    );
    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), Some(true));

    // 子对话结束、孙对话仍处于 not_fully_idle。
    upsert_summary(&conn, "child-1", "root-1", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(&conn, "grand-1", "child-1", "CASCADE_RUN_STATUS_IDLE", 1, 0);
    assert_eq!(is_conversation_tree_running(&db_path, "root-1"), Some(true));

    // killed=1 即使标着 RUNNING 也视为已停。
    upsert_summary(
        &conn,
        "grand-1",
        "child-1",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        1,
    );
    assert_eq!(
        is_conversation_tree_running(&db_path, "root-1"),
        Some(false)
    );

    // 父子成环也能在 depth 上限内终止并返回结果。
    upsert_summary(&conn, "child-1", "grand-1", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(&conn, "grand-1", "child-1", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    assert_eq!(
        is_conversation_tree_running(&db_path, "root-1"),
        Some(false)
    );
}

#[test]
fn sync_marks_running_from_idle_and_prevents_three_minute_silence_expiry() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "root-801", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "child-801",
        "root-801",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-801"),
            is_turn_running: 0,
            ..tui(801, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    let start_ms = 20_000_000_i64;
    let first_changed = sync.sync_once(&repository, Some(&db_path), start_ms);
    assert_eq!(first_changed, vec![801]);
    assert_eq!(read_turn(&db, 801).is_turn_running, 1);
    assert_eq!(tui_hook_turn_last_marked_at(801), Some(start_ms));

    // 175 秒后对账刷新静默墙钟，3 分钟窗口不会误清。
    let keep_ms = start_ms + 175_000;
    let second_changed = sync.sync_once(&repository, Some(&db_path), keep_ms);
    assert!(second_changed.is_empty());
    assert_eq!(tui_hook_turn_last_marked_at(801), Some(keep_ms));

    let window_ms = TUI_HOOK_SILENCE_WINDOW.as_millis() as i64;
    let clocks = HashMap::from([(801_i64, tui_hook_turn_last_marked_at(801).unwrap())]);
    let (expired, _) =
        expire_silent_tui_hook_turns(&repository, &clocks, start_ms + window_ms).expect("expire");
    assert!(expired.is_empty());
    assert_eq!(read_turn(&db, 801).is_turn_running, 1);

    forget_tui_hook_turn_clock(801);
}

#[test]
fn sync_debounces_single_idle_tick_and_respects_recent_hook_guard() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "root-802", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-802"),
            is_turn_running: 1,
            turn_started_at: Some(20_000_000),
            attention: "none",
            ..tui(802, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    // 5 秒保护窗内连续两拍都不清除。
    note_tui_hook_turn_started(802, 20_000_000);
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_001_000)
        .is_empty());
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_004_999)
        .is_empty());
    assert_eq!(read_turn(&db, 802).is_turn_running, 1);

    // 过保护窗后第 1 拍空闲不清，恢复 running 后计数清零。
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_010_000)
        .is_empty());
    assert_eq!(read_turn(&db, 802).is_turn_running, 1);

    upsert_summary(
        &summaries,
        "root-802",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_015_000)
        .is_empty());

    // 再次过保护窗后连续 2 拍空闲才清除。
    upsert_summary(&summaries, "root-802", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_025_000)
        .is_empty());
    assert_eq!(read_turn(&db, 802).is_turn_running, 1);

    let cleared = sync.sync_once(&repository, Some(&db_path), 20_030_000);
    assert_eq!(cleared, vec![802]);
    assert_eq!(read_turn(&db, 802).is_turn_running, 0);
    assert_eq!(tui_hook_turn_last_marked_at(802), None);
}

#[test]
fn sync_ignores_missing_tree_non_antigravity_and_json_sessions() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "codex-idle",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    upsert_summary(&summaries, "json-idle", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("missing-in-db"),
            is_turn_running: 1,
            ..tui(803, "antigravity")
        },
    );
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("codex-idle"),
            is_turn_running: 1,
            ..tui(804, "codex")
        },
    );
    insert_session(
        &db,
        SessionSeed {
            display_mode: "json",
            provider_session_id: Some("json-idle"),
            is_turn_running: 1,
            ..tui(805, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    for offset in [0_i64, 5_000, 10_000] {
        let changed = sync.sync_once(&repository, Some(&db_path), 20_100_000 + offset);
        assert!(changed.is_empty());
    }
    assert_eq!(read_turn(&db, 803).is_turn_running, 1);
    assert_eq!(read_turn(&db, 804).is_turn_running, 1);
    assert_eq!(read_turn(&db, 805).is_turn_running, 1);
}

#[test]
fn tree_run_state_handles_exempt_index_depth_cap_and_cycles() {
    use super::tui_antigravity_turn_sync::{conversation_tree_run_state, TreeRunState};

    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let conn = Connection::open(&db_path).expect("open summaries db");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT NOT NULL DEFAULT '',
            last_modified_time DATETIME NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT '',
            not_fully_idle INTEGER NOT NULL DEFAULT 0,
            killed INTEGER NOT NULL DEFAULT 0,
            non_top_level NUMERIC NOT NULL DEFAULT 0,
            pinned NUMERIC NOT NULL DEFAULT 0,
            coordinator NUMERIC NOT NULL DEFAULT 0,
            has_waiting_steps NUMERIC NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_conversation_summaries_exempt_recency
            ON conversation_summaries (last_modified_time DESC, conversation_id ASC, non_top_level)
            WHERE (pinned = 1 OR coordinator = 1 OR (has_waiting_steps = 1 OR (killed = 0 AND (not_fully_idle = 1 OR status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING')))));",
    )
    .expect("create indexed table");

    conn.execute_batch("BEGIN").expect("begin seed");
    upsert_summary(&conn, "root-idx", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    for i in 0..3_000 {
        upsert_summary(
            &conn,
            &format!("noise-{i}"),
            "",
            "CASCADE_RUN_STATUS_IDLE",
            0,
            0,
        );
    }
    for depth in 1..=17 {
        let parent = if depth == 1 {
            "root-idx".to_string()
        } else {
            format!("d-{}", depth - 1)
        };
        upsert_summary(
            &conn,
            &format!("d-{depth}"),
            &parent,
            "CASCADE_RUN_STATUS_IDLE",
            0,
            0,
        );
    }
    conn.execute_batch("COMMIT").expect("commit seed");

    assert_eq!(conversation_tree_run_state(&db_path, "missing"), None);
    assert_eq!(
        conversation_tree_run_state(&db_path, "root-idx"),
        Some(TreeRunState::Idle)
    );

    // Depth 17 running is outside max depth 16 and must not flip root.
    upsert_summary(&conn, "d-17", "d-16", "CASCADE_RUN_STATUS_RUNNING", 1, 0);
    assert_eq!(
        conversation_tree_run_state(&db_path, "root-idx"),
        Some(TreeRunState::Idle)
    );

    // Depth 16 running is within max depth 16.
    upsert_summary(&conn, "d-16", "d-15", "CASCADE_RUN_STATUS_RUNNING", 1, 0);
    assert_eq!(
        conversation_tree_run_state(&db_path, "root-idx"),
        Some(TreeRunState::DescendantsRunning)
    );

    // Killed descendant is ignored; running root yields RootOnly.
    upsert_summary(&conn, "d-16", "d-15", "CASCADE_RUN_STATUS_RUNNING", 1, 1);
    upsert_summary(&conn, "root-idx", "", "CASCADE_RUN_STATUS_RUNNING", 0, 0);
    assert_eq!(
        conversation_tree_run_state(&db_path, "root-idx"),
        Some(TreeRunState::RootOnly)
    );

    // Cycle among idle nodes terminates cleanly and keeps RootOnly.
    upsert_summary(&conn, "cyc-a", "cyc-b", "CASCADE_RUN_STATUS_RUNNING", 1, 0);
    upsert_summary(&conn, "cyc-b", "cyc-a", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    assert_eq!(
        conversation_tree_run_state(&db_path, "root-idx"),
        Some(TreeRunState::RootOnly)
    );
}
