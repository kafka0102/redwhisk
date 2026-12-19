use super::tui_antigravity_question_sync_tests::{
    seed, write_ask_transcript, write_done_transcript,
};
use super::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use super::tui_antigravity_turn_sync_tests::{create_summaries_db, upsert_summary};
use super::tui_hook_turn::forget_tui_hook_turn_clock;
use super::tui_hook_turn_tests::{database, read_turn};
use crate::db::agent_session_repository::AgentSessionRepository;

#[test]
fn running_root_only_with_pending_ask_sets_attention_keeps_turn_and_deduplicates() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "root-920",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    write_ask_transcript(dir.path(), "root-920", 1);

    let db = database();
    seed(&db, 920, "antigravity", Some("root-920"), 1, "none");
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![920]
    );
    assert_eq!(read_turn(&db, 920).attention, "requested");
    assert_eq!(read_turn(&db, 920).is_turn_running, 1);

    // 同一提问用户清除后，后续 tick 不重复通知。
    assert!(repository.clear_tui_hook_attention(920).expect("clear"));
    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_005_000)
        .is_empty());
    assert_eq!(read_turn(&db, 920).attention, "none");
    assert_eq!(read_turn(&db, 920).is_turn_running, 1);
    forget_tui_hook_turn_clock(920);
}

#[test]
fn running_descendant_with_pending_root_ask_never_triggers_attention() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "root-921",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    upsert_summary(
        &summaries,
        "child-921",
        "root-921",
        "CASCADE_RUN_STATUS_RUNNING",
        0,
        0,
    );
    write_ask_transcript(dir.path(), "root-921", 1);

    let db = database();
    seed(&db, 921, "antigravity", Some("root-921"), 1, "none");
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert!(sync
        .sync_once(&repository, Some(&db_path), 20_000_000)
        .is_empty());
    assert_eq!(read_turn(&db, 921).attention, "none");
    assert_eq!(read_turn(&db, 921).is_turn_running, 1);
    forget_tui_hook_turn_clock(921);
}

#[test]
fn running_root_without_pending_ask_marks_turn_and_clears_attention() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "root-922",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    write_done_transcript(dir.path(), "root-922");

    let db = database();
    seed(&db, 922, "antigravity", Some("root-922"), 0, "requested");
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![922]
    );
    assert_eq!(read_turn(&db, 922).is_turn_running, 1);
    assert_eq!(read_turn(&db, 922).attention, "none");
    forget_tui_hook_turn_clock(922);
}

#[test]
fn running_root_answered_question_clears_requested_attention() {
    let dir = tempfile::tempdir().expect("temp");
    let db_path = dir.path().join("conversation_summaries.db");
    let summaries = create_summaries_db(&db_path);
    upsert_summary(
        &summaries,
        "root-923",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    write_ask_transcript(dir.path(), "root-923", 1);

    let db = database();
    seed(&db, 923, "antigravity", Some("root-923"), 1, "none");
    let repository = AgentSessionRepository::new(&db);
    let mut sync = AntigravityTuiTurnSync::new();

    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_000_000),
        vec![923]
    );
    assert_eq!(read_turn(&db, 923).attention, "requested");

    // 用户回答后 transcript 推进，树仍在运行 -> 清除 attention。
    write_done_transcript(dir.path(), "root-923");
    assert_eq!(
        sync.sync_once(&repository, Some(&db_path), 20_005_000),
        vec![923]
    );
    assert_eq!(read_turn(&db, 923).attention, "none");
    assert_eq!(read_turn(&db, 923).is_turn_running, 1);
    forget_tui_hook_turn_clock(923);
}
