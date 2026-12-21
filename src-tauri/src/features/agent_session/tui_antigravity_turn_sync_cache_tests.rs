use super::super::tui_antigravity_turn_sync_tests::{create_summaries_db, upsert_summary};
use super::super::tui_hook_turn::forget_tui_hook_turn_clock;
use super::super::tui_hook_turn_tests::{database, insert_session, read_turn, tui, SessionSeed};
use super::*;

#[test]
fn sync_reuses_sqlite_conn_skips_unchanged_and_reopens_on_replace() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "root-810",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-810"),
            is_turn_running: 0,
            ..tui(810, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_200_000),
        vec![810]
    );
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 1);
    assert_eq!(sync.db_stats().cache_hit_count, 0);

    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_205_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 1);
    assert_eq!(sync.db_stats().cache_hit_count, 1);

    std::thread::sleep(std::time::Duration::from_millis(20));
    upsert_summary(&summaries, "root-810", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "dummy-810",
        "other",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_210_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 2);
    drop(summaries);

    let backup = dir.path().join("conversation_summaries.db.old");
    std::fs::rename(&db_path, &backup).expect("rename old db");
    let new_summaries = create_summaries_db(&db_path);
    upsert_summary(
        &new_summaries,
        "root-810",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    drop(new_summaries);
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_215_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 2);
    assert_eq!(sync.db_stats().query_count, 3);
    assert_eq!(read_turn(&db, 810).is_turn_running, 1);
    let _ = std::fs::remove_file(&backup);

    std::fs::remove_file(&db_path).expect("remove db");
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_220_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 2);
    forget_tui_hook_turn_clock(810);
}

#[test]
fn sync_skips_unchanged_transcript_parse_and_reparses_on_change() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "root-811", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);

    let logs_dir = dir
        .path()
        .join("brain")
        .join("root-811")
        .join(".system_generated")
        .join("logs");
    std::fs::create_dir_all(&logs_dir).expect("mkdir logs");
    let compact_path = logs_dir.join("transcript.jsonl");
    let full_path = logs_dir.join("transcript_full.jsonl");
    let ask_line = |step: i64| {
        serde_json::json!({
            "step_index": step,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": format!("2026-12-21T00:0{step}:00Z"),
            "tool_calls": [{"name": "ask_question"}]
        })
        .to_string()
    };
    std::fs::write(&compact_path, format!("{}\n", ask_line(1))).expect("write compact");

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-811"),
            is_turn_running: 0,
            attention: "none",
            ..tui(811, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_300_000),
        vec![811]
    );
    assert_eq!(read_turn(&db, 811).attention, "requested");
    assert_eq!(sync.transcript_parse_count(), 1);

    assert!(repository.clear_tui_hook_attention(811).expect("clear"));
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_305_000)
        .is_empty());
    assert_eq!(read_turn(&db, 811).attention, "none");
    assert_eq!(sync.transcript_parse_count(), 1);

    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&compact_path, format!("{}\n{}\n", ask_line(1), ask_line(2)))
        .expect("update compact");
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_310_000),
        vec![811]
    );
    assert_eq!(read_turn(&db, 811).attention, "requested");
    assert_eq!(sync.transcript_parse_count(), 2);

    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&compact_path, format!("{}\n{}\n", ask_line(1), ask_line(4)))
        .expect("overwrite same len compact");
    assert!(repository
        .clear_tui_hook_attention(811)
        .expect("clear same len"));
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_312_000),
        vec![811]
    );
    assert_eq!(read_turn(&db, 811).attention, "requested");
    assert_eq!(sync.transcript_parse_count(), 3);

    std::fs::remove_file(&compact_path).expect("remove compact");
    std::fs::write(&full_path, format!("{}\n", ask_line(3))).expect("write full");
    assert!(repository.clear_tui_hook_attention(811).expect("clear 2"));
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_315_000),
        vec![811]
    );
    assert_eq!(read_turn(&db, 811).attention, "requested");
    assert_eq!(sync.transcript_parse_count(), 4);

    std::fs::remove_file(&full_path).expect("remove full");
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_320_000),
        vec![811]
    );
    assert_eq!(read_turn(&db, 811).attention, "none");
    assert_eq!(sync.transcript_parse_count(), 4);
}

#[test]
fn sync_prunes_closed_sessions_and_reuses_conn_for_wal_updates() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    summaries
        .execute_batch("PRAGMA journal_mode = WAL;")
        .expect("enable wal");
    upsert_summary(&summaries, "root-813", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(&summaries, "root-814", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);

    let logs_dir = dir
        .path()
        .join("brain")
        .join("root-813")
        .join(".system_generated")
        .join("logs");
    std::fs::create_dir_all(&logs_dir).expect("mkdir logs");
    std::fs::write(
        logs_dir.join("transcript.jsonl"),
        "{\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\"}\n",
    )
    .expect("write transcript");

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-813"),
            is_turn_running: 0,
            attention: "none",
            ..tui(813, "antigravity")
        },
    );
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("root-814"),
            is_turn_running: 0,
            attention: "none",
            ..tui(814, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_400_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 2);
    assert_eq!(sync.db_cache_len(), 2);
    assert_eq!(sync.transcript_cache_len(), 1);

    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_405_000)
        .is_empty());
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 2);
    assert_eq!(sync.db_stats().cache_hit_count, 2);

    std::thread::sleep(std::time::Duration::from_millis(20));
    upsert_summary(
        &summaries,
        "root-813",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_410_000),
        vec![813]
    );
    assert_eq!(sync.db_stats().open_count, 1);
    assert_eq!(sync.db_stats().query_count, 4);

    db.execute(
        "UPDATE agent_sessions SET del = 1 WHERE id IN (813, 814)",
        [],
    )
    .expect("mark sessions deleted");
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_415_000)
        .is_empty());
    assert_eq!(sync.db_cache_len(), 0);
    assert_eq!(sync.transcript_cache_len(), 0);
    forget_tui_hook_turn_clock(813);
}

#[test]
fn sync_rejects_traversal_provider_session_id_without_reading_outside_brain() {
    let parent = tempfile::tempdir().expect("temp parent");
    let cli_root = parent.path().join("cli-root");
    std::fs::create_dir_all(cli_root.join("brain")).expect("mkdir cli_root/brain");
    let db_path = cli_root.join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(&summaries, "../escape", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    upsert_summary(
        &summaries,
        "../../escape",
        "",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );

    let ask_json = serde_json::json!({
        "step_index": 1,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": "2026-12-21T00:01:00Z",
        "tool_calls": [{"name": "ask_question"}]
    })
    .to_string();
    for escape_logs in [
        cli_root
            .join("escape")
            .join(".system_generated")
            .join("logs"),
        parent
            .path()
            .join("escape")
            .join(".system_generated")
            .join("logs"),
    ] {
        std::fs::create_dir_all(&escape_logs).expect("mkdir escape logs");
        std::fs::write(
            escape_logs.join("transcript.jsonl"),
            format!("{ask_json}\n"),
        )
        .expect("write escape transcript");
    }

    let db = database();
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("../escape"),
            is_turn_running: 0,
            attention: "none",
            ..tui(815, "antigravity")
        },
    );
    insert_session(
        &db,
        SessionSeed {
            provider_session_id: Some("../../escape"),
            is_turn_running: 0,
            attention: "none",
            ..tui(816, "antigravity")
        },
    );
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_500_000)
        .is_empty());
    assert_eq!(read_turn(&db, 815).attention, "none");
    assert_eq!(read_turn(&db, 816).attention, "none");
    assert_eq!(sync.transcript_parse_count(), 0);
    assert_eq!(sync.transcript_cache_len(), 0);
}
