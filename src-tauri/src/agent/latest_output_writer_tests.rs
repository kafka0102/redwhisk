use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use rusqlite::params;

use super::{
    apply_raw_chunk, latest_output_text, truncate_output_buffer, LatestOutputWriter,
    SessionOutputState, LATEST_OUTPUT_MAX_CHARS, OUTPUT_BUFFER_MAX_CHARS, RAW_TAIL_MAX_BYTES,
};
use crate::agent::pty_session_manager::PtyOutputEvent;
use crate::db::connection::{mark_data_dir_initialized, reset_pool_stats_for_dir, DatabaseConfig};
use crate::db::migrations::MigrationRunner;

const RAW_TAIL_TEST_UPPER_BOUND: usize = RAW_TAIL_MAX_BYTES + 4_096;

fn pending_raw_session_count(w: &LatestOutputWriter) -> usize {
    w.shared.queue.lock().expect("queue").pending_raw.len()
}

fn pending_raw_len(w: &LatestOutputWriter, session_id: i64) -> usize {
    w.shared
        .queue
        .lock()
        .expect("queue")
        .pending_raw
        .get(&session_id)
        .map(|t| t.bytes.len())
        .unwrap_or(0)
}

fn output_event(session_id: i64, sequence: u64, data: &[u8]) -> PtyOutputEvent {
    PtyOutputEvent {
        project_id: 1,
        session_id,
        sequence,
        data: data.to_vec(),
    }
}

fn state_has_session(w: &LatestOutputWriter, session_id: i64) -> bool {
    w.shared
        .states
        .lock()
        .expect("states")
        .contains_key(&session_id)
}

fn seed_running_session(data_dir: &Path, session_id: i64) {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute_batch(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1);
             INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               10, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             );",
        )
        .expect("seed project and profile");
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, is_turn_running, last_active_at, started_at, del
             ) VALUES (
               ?1, 1, 1, NULL, 'placeholder', 10,
               'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s.log', 1, 100, 100, 0
             )",
            params![session_id],
        )
        .expect("seed agent session");
    drop(db);
    mark_data_dir_initialized(data_dir);
    reset_pool_stats_for_dir(data_dir);
}

fn read_latest_output(data_dir: &Path, session_id: i64) -> Option<String> {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    db.connection
        .query_row(
            "SELECT latest_output FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .expect("query latest_output")
}

fn wait_until<F: Fn() -> bool>(timeout: Duration, predicate: F) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if predicate() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    predicate()
}

#[test]
fn extracts_latest_non_empty_output_line() {
    assert_eq!(
        latest_output_text("first line\nsecond line\n").as_deref(),
        Some("second line")
    );
    let oversized = "汉".repeat(LATEST_OUTPUT_MAX_CHARS + 50);
    let extracted = latest_output_text(&oversized).expect("oversized summary");
    assert_eq!(extracted.chars().count(), LATEST_OUTPUT_MAX_CHARS);
}

#[test]
fn strips_terminal_control_sequences_before_extracting_output() {
    let mut states = HashMap::<i64, SessionOutputState>::new();
    apply_raw_chunk(&mut states, 42, b"\x1b[2K\r\x1b[32mRunning tests\x1b[0m");

    assert_eq!(
        states
            .get(&42)
            .and_then(|state| state.pending.as_ref())
            .map(|pending| pending.text.as_str()),
        Some("Running tests")
    );
}

#[test]
fn combines_split_terminal_output_before_selecting_latest_line() {
    let mut states = HashMap::<i64, SessionOutputState>::new();
    apply_raw_chunk(&mut states, 7, b"Running pnpm ");
    apply_raw_chunk(&mut states, 7, b"test\n");

    assert_eq!(
        states
            .get(&7)
            .and_then(|state| state.pending.as_ref())
            .map(|pending| pending.text.as_str()),
        Some("Running pnpm test")
    );
}

#[test]
fn negative_and_zero_session_ids_ignore_all_events_and_never_create_db() {
    let temp = tempfile::tempdir().expect("tempdir");
    let non_existent_db_dir = temp.path().join("should-never-exist");
    let writer = LatestOutputWriter::new(non_existent_db_dir.clone());

    for seq in 1..=50_u64 {
        writer.record_terminal_output(&output_event(-1, seq, b"project terminal output\n"));
        writer.record_terminal_output(&output_event(0, seq, b"zero session output\n"));
    }

    assert_eq!(pending_raw_session_count(&writer), 0);
    assert_eq!(writer.shared.states.lock().expect("states").len(), 0);
    assert_eq!(writer.shared.db_pool.open_count(), 0);

    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(writer.shared.db_pool.open_count(), 0);
    assert!(
        !non_existent_db_dir.exists(),
        "negative/zero session_id must never trigger DatabaseConfig::open() or create db dir"
    );
}

#[test]
fn empty_data_and_stale_or_duplicate_sequence_are_ignored() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    writer.record_terminal_output(&output_event(5, 1, b""));
    assert_eq!(pending_raw_session_count(&writer), 0);

    writer.record_terminal_output(&output_event(5, 10, b"accepted output\n"));
    writer.record_terminal_output(&output_event(5, 10, b"duplicate sequence\n"));
    writer.record_terminal_output(&output_event(5, 9, b"stale sequence\n"));

    assert!(
        wait_until(Duration::from_secs(2), || {
            read_latest_output(temp.path(), 5).is_some()
        }),
        "expected accepted output to flush"
    );
    assert_eq!(
        read_latest_output(temp.path(), 5).as_deref(),
        Some("accepted output")
    );
}

#[test]
fn caps_raw_tail_at_16kib_on_40kib_multibyte_utf8_and_ansi_and_flushes_quiet_window() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    let mut seq = 1_u64;
    let chunk = "\x1b[32m中文多字节流进度测试日志输出块\x1b[0m\x1b]0;正在构建\x07\n";
    let mut total_written = 0usize;
    while total_written < 40 * 1024 {
        let bytes = chunk.as_bytes();
        total_written += bytes.len();
        writer.record_terminal_output(&output_event(5, seq, bytes));
        seq += 1;
        let current_len = pending_raw_len(&writer, 5);
        assert!(
            current_len <= RAW_TAIL_TEST_UPPER_BOUND,
            "pending_raw length {current_len} exceeded bound {RAW_TAIL_TEST_UPPER_BOUND}"
        );
    }

    writer.record_terminal_output(&output_event(
        5,
        seq,
        "\x1b[36m最终中文摘要状态行 🚀\x1b[0m\n".as_bytes(),
    ));
    assert!(pending_raw_len(&writer, 5) <= RAW_TAIL_TEST_UPPER_BOUND);

    // 750ms 安静期尚未到达前不应提前落库
    std::thread::sleep(Duration::from_millis(250));
    assert_eq!(read_latest_output(temp.path(), 5), None);

    assert!(
        wait_until(Duration::from_secs(2), || {
            read_latest_output(temp.path(), 5).is_some()
        }),
        "expected quiet-window flush to persist latest output"
    );
    let persisted = read_latest_output(temp.path(), 5).expect("persisted output");
    assert_eq!(persisted, "最终中文摘要状态行 🚀");
    assert!(persisted.chars().count() <= LATEST_OUTPUT_MAX_CHARS);
}

#[test]
fn flushes_continuous_burst_within_2s_max_latency_and_truncates_buffer_safely() {
    let mut short_buf = "短文本".repeat(10);
    truncate_output_buffer(&mut short_buf);
    assert_eq!(short_buf.chars().count(), 30);

    let mut multibyte_under_char_limit = "测".repeat(2_000);
    assert!(multibyte_under_char_limit.len() > OUTPUT_BUFFER_MAX_CHARS);
    truncate_output_buffer(&mut multibyte_under_char_limit);
    assert_eq!(multibyte_under_char_limit.chars().count(), 2_000);

    let mut exact_buf = "a".repeat(OUTPUT_BUFFER_MAX_CHARS);
    truncate_output_buffer(&mut exact_buf);
    assert_eq!(exact_buf.len(), OUTPUT_BUFFER_MAX_CHARS);

    let mut long_buf = "测".repeat(OUTPUT_BUFFER_MAX_CHARS + 250);
    truncate_output_buffer(&mut long_buf);
    assert_eq!(long_buf.chars().count(), OUTPUT_BUFFER_MAX_CHARS);

    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    let started = Instant::now();
    let mut seq = 1_u64;
    while started.elapsed() < Duration::from_millis(2_350) {
        writer.record_terminal_output(&output_event(
            5,
            seq,
            format!("burst-line-{seq}\n").as_bytes(),
        ));
        seq += 1;
        std::thread::sleep(Duration::from_millis(120));
        if started.elapsed() >= Duration::from_millis(2_150)
            && read_latest_output(temp.path(), 5).is_some()
        {
            break;
        }
    }

    assert!(
        wait_until(Duration::from_millis(400), || {
            read_latest_output(temp.path(), 5).is_some()
        }),
        "continuous stream without quiet gap must flush within FLUSH_MAX_LATENCY_MS (2s)"
    );
}

#[test]
fn reuses_single_db_connection_and_reopens_after_connection_failure() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    writer.record_terminal_output(&output_event(5, 1, b"first flush\n"));
    assert!(wait_until(Duration::from_secs(2), || {
        read_latest_output(temp.path(), 5).as_deref() == Some("first flush")
    }));
    assert_eq!(writer.shared.db_pool.open_count(), 1);

    writer.record_terminal_output(&output_event(5, 2, b"second flush\n"));
    assert!(wait_until(Duration::from_secs(2), || {
        read_latest_output(temp.path(), 5).as_deref() == Some("second flush")
    }));
    assert_eq!(
        writer.shared.db_pool.open_count(),
        1,
        "subsequent flushes must reuse the single SQLite connection"
    );

    writer
        .shared
        .db_pool
        .invalidate_connection_for_test(&writer.shared.data_dir);
    writer.record_terminal_output(&output_event(5, 3, b"recovered after broken conn\n"));
    assert!(wait_until(Duration::from_secs(2), || {
        read_latest_output(temp.path(), 5).as_deref() == Some("recovered after broken conn")
    }));
    assert_eq!(
        writer.shared.db_pool.open_count(),
        2,
        "broken connection must be discarded, reopened, and retried once"
    );
}

#[test]
fn finish_session_flushes_running_immediately_clears_state_and_ignores_non_positive() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    writer.finish_session(-1);
    writer.finish_session(0);
    assert_eq!(
        writer.shared.finish_dispatch_count.load(Ordering::SeqCst),
        0
    );
    assert_eq!(writer.shared.db_pool.open_count(), 0);

    writer.record_terminal_output(&output_event(5, 1, b"final line before exit\n"));
    let start = Instant::now();
    writer.finish_session(5);

    assert!(
        start.elapsed() < Duration::from_millis(500),
        "finish_session must flush immediately without waiting 750ms quiet window"
    );
    assert_eq!(
        writer.shared.finish_dispatch_count.load(Ordering::SeqCst),
        1
    );
    assert_eq!(
        read_latest_output(temp.path(), 5).as_deref(),
        Some("final line before exit")
    );
    assert_eq!(pending_raw_session_count(&writer), 0);
    assert!(!state_has_session(&writer, 5));
}

#[test]
fn clone_keeps_worker_alive_until_last_clone_drops_and_flushes_on_drop() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer_1 = LatestOutputWriter::new(temp.path().to_path_buf());
    let writer_2 = writer_1.clone();
    let exited_flag = writer_2.shared.worker_exited.clone();

    drop(writer_1);
    std::thread::sleep(Duration::from_millis(40));
    assert!(
        !exited_flag.load(Ordering::SeqCst),
        "worker must remain alive while cloned LatestOutputWriter exists"
    );

    writer_2.record_terminal_output(&output_event(5, 1, b"flushed on final drop\n"));
    drop(writer_2);

    assert!(
        exited_flag.load(Ordering::SeqCst),
        "worker must exit and join after last LatestOutputWriter drops"
    );
    assert_eq!(
        read_latest_output(temp.path(), 5).as_deref(),
        Some("flushed on final drop")
    );
}

#[test]
fn flush_updates_updates_latest_output_without_advancing_last_active_at() {
    let temp = tempfile::tempdir().expect("tempdir");
    seed_running_session(temp.path(), 5);
    let writer = LatestOutputWriter::new(temp.path().to_path_buf());

    writer.record_terminal_output(&output_event(5, 1, b"terminal progress line\n"));
    writer.finish_session(5);

    let db = DatabaseConfig::new(temp.path()).open().expect("open db");
    let (latest_output, last_active_at): (Option<String>, i64) = db
        .connection
        .query_row(
            "SELECT latest_output, last_active_at FROM agent_sessions WHERE id = 5",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("query latest_output and last_active_at");
    assert_eq!(latest_output.as_deref(), Some("terminal progress line"));
    assert_eq!(last_active_at, 100);
}
