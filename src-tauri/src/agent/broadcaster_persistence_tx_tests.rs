use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{params, Connection};

use super::{
    persist_stream_event_to_db, BroadcasterDbPool, StreamDbPersistInput, UsageListBroadcastThrottle,
};
use crate::agent::broadcaster_lifecycle::TurnRunningDecision;
use crate::agent::session_token_usage::SessionTokenAccumulator;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentUsage};

fn seed_running_session(data_dir: &Path) -> i64 {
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
               '', '', 0, 'json', 1
             );
             INSERT INTO agent_sessions (
               id, project_id, number, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, is_turn_running, last_active_at, started_at, del
             ) VALUES (
               1, 1, 1, NULL, 'placeholder', 10,
               'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s1.jsonl', 1, 100, 100, 0
             );",
        )
        .expect("seed");
    1
}

fn base_input<'a>(
    session_id: i64,
    event: &'a AgentStreamEvent,
    decision: TurnRunningDecision,
    updated_at: i64,
) -> StreamDbPersistInput<'a> {
    StreamDbPersistInput {
        session_id,
        event,
        decision,
        latest_output: None,
        resume_session_id: None,
        has_session_token_usage: false,
        title_candidate: None,
        updated_at,
        capture_turn_source: false,
        token_accumulator: SessionTokenAccumulator::default(),
    }
}

#[derive(Debug, PartialEq, Eq)]
struct SessionSnapshot {
    latest_output: Option<String>,
    is_turn_running: bool,
    turn_started_at: Option<i64>,
    turn_ended_at: Option<i64>,
    provider_session_id: Option<String>,
    token_input: Option<i64>,
    token_output: Option<i64>,
    token_cache: Option<i64>,
    title: Option<String>,
    last_active_at: i64,
}

fn read_session_snapshot(conn: &Connection, session_id: i64) -> SessionSnapshot {
    conn.query_row(
        "SELECT latest_output, is_turn_running, turn_started_at, turn_ended_at,
                provider_session_id, token_input, token_output, token_cache,
                title, last_active_at
         FROM agent_sessions WHERE id = ?1",
        params![session_id],
        |row| {
            let running: i64 = row.get(1)?;
            Ok(SessionSnapshot {
                latest_output: row.get(0)?,
                is_turn_running: running != 0,
                turn_started_at: row.get(2)?,
                turn_ended_at: row.get(3)?,
                provider_session_id: row.get(4)?,
                token_input: row.get(5)?,
                token_output: row.get(6)?,
                token_cache: row.get(7)?,
                title: row.get(8)?,
                last_active_at: row.get(9)?,
            })
        },
    )
    .expect("query session snapshot")
}

fn read_data_version(conn: &Connection) -> i64 {
    conn.query_row("PRAGMA data_version", [], |row| row.get(0))
        .expect("read data_version")
}

#[test]
fn persist_stream_event_to_db_commits_multi_field_atomically_in_single_tx() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    let observer = DatabaseConfig::new(dir.path()).open().expect("observer db");
    let version_before = read_data_version(&observer.connection);

    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let event = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t_atomic".into()),
        usage: Some(AgentUsage {
            session_token_input: Some(11),
            session_token_output: Some(22),
            session_token_cache: Some(33),
            ..Default::default()
        }),
        stop_reason: None,
        subtype: None,
    };
    let output = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            latest_output: Some("atomic output"),
            resume_session_id: Some("prov_atomic"),
            has_session_token_usage: true,
            title_candidate: Some("Atomic Title"),
            ..base_input(session_id, &event, TurnRunningDecision::EndedWithGrace, 250)
        },
        Instant::now(),
    )
    .expect("atomic multi-field persist");
    assert!(output.should_refresh_list);
    assert_eq!(read_data_version(&observer.connection) - version_before, 1);

    let snap = read_session_snapshot(&observer.connection, session_id);
    assert_eq!(snap.latest_output.as_deref(), Some("atomic output"));
    assert_eq!(snap.turn_ended_at, Some(250));
    assert_eq!(snap.provider_session_id.as_deref(), Some("prov_atomic"));
    assert_eq!(
        (snap.token_input, snap.token_output, snap.token_cache),
        (Some(11), Some(22), Some(33))
    );
    assert_eq!(snap.title.as_deref(), Some("Atomic Title"));
    // record_turn_completed 置 250，update_auto_title_if_unlocked 再递增至 251；
    // update_latest_output 不再改写 last_active_at。
    assert_eq!(snap.last_active_at, 251);
}

#[test]
fn persist_stream_event_to_db_rolls_back_all_writes_when_mid_tx_step_fails() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    let observer = DatabaseConfig::new(dir.path()).open().expect("observer db");
    observer
        .connection
        .execute_batch(
            "UPDATE agent_sessions SET is_turn_running = 0 WHERE id = 1;
             CREATE TRIGGER fail_token_input_update
             BEFORE UPDATE OF token_input ON agent_sessions
             BEGIN
                 SELECT RAISE(ABORT, 'simulated token usage failure');
             END;",
        )
        .expect("seed idle state and trigger");
    let before = read_session_snapshot(&observer.connection, session_id);

    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let event = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t_fail".into()),
        usage: Some(AgentUsage {
            session_token_input: Some(9),
            session_token_output: Some(8),
            session_token_cache: Some(7),
            ..Default::default()
        }),
        stop_reason: None,
        subtype: None,
    };
    let res = persist_stream_event_to_db(
        &pool,
        dir.path(),
        &throttle,
        StreamDbPersistInput {
            latest_output: Some("should rollback"),
            resume_session_id: Some("prov_rollback"),
            has_session_token_usage: true,
            title_candidate: Some("Should Not Persist"),
            ..base_input(session_id, &event, TurnRunningDecision::Running, 300)
        },
        Instant::now(),
    );
    assert!(res.is_none());
    assert_eq!(
        read_session_snapshot(&observer.connection, session_id),
        before
    );
}

#[test]
fn update_latest_output_keeps_last_active_at_while_turn_lifecycle_advances_it() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    let db = DatabaseConfig::new(dir.path()).open().expect("open db");
    let repo = AgentSessionRepository::new(&db.connection);

    assert_eq!(
        repo.update_latest_output(session_id, "stream chunk")
            .expect("update"),
        1
    );
    let after_output = read_session_snapshot(&db.connection, session_id);
    assert_eq!(after_output.latest_output.as_deref(), Some("stream chunk"));
    assert_eq!(after_output.last_active_at, 100);

    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let started = AgentStreamEvent::TurnStarted { turn_id: None };
    let completed = AgentStreamEvent::TurnCompleted {
        turn_id: None,
        usage: None,
        stop_reason: None,
        subtype: None,
    };

    let mut prev = after_output.last_active_at;
    for (event, decision, ts) in [
        (&started, TurnRunningDecision::Running, 100),
        (&completed, TurnRunningDecision::EndedWithGrace, 100),
        (&completed, TurnRunningDecision::EndedImmediately, 100),
    ] {
        persist_stream_event_to_db(
            &pool,
            dir.path(),
            &throttle,
            base_input(session_id, event, decision, ts),
            Instant::now(),
        )
        .expect("lifecycle persist");
        let next = read_session_snapshot(&db.connection, session_id).last_active_at;
        assert!(next > prev, "expected {next} > {prev}");
        prev = next;
    }
}

#[test]
fn set_provider_session_id_if_empty_writes_only_when_empty_and_keeps_first_via_broadcaster() {
    let dir = tempfile::tempdir().expect("temp dir");
    let session_id = seed_running_session(dir.path());
    let db = DatabaseConfig::new(dir.path()).open().expect("open db");
    let repo = AgentSessionRepository::new(&db.connection);

    assert_eq!(
        repo.set_provider_session_id_if_empty(session_id, "prov_first")
            .expect("first set"),
        1
    );
    assert_eq!(
        read_session_snapshot(&db.connection, session_id)
            .provider_session_id
            .as_deref(),
        Some("prov_first")
    );
    assert_eq!(
        repo.set_provider_session_id_if_empty(session_id, "prov_second")
            .expect("second set ignored"),
        0
    );
    assert_eq!(
        repo.update_provider_session_id(session_id, "prov_third")
            .expect("update_provider_session_id")
            .and_then(|s| s.provider_session_id)
            .as_deref(),
        Some("prov_first")
    );

    let dir2 = tempfile::tempdir().expect("temp dir 2");
    let sid2 = seed_running_session(dir2.path());
    let pool = BroadcasterDbPool::default();
    let throttle = Mutex::new(UsageListBroadcastThrottle::default());
    let thread_ev = AgentStreamEvent::ThreadStarted {
        thread_id: "thr_first".into(),
    };
    persist_stream_event_to_db(
        &pool,
        dir2.path(),
        &throttle,
        StreamDbPersistInput {
            resume_session_id: Some("thr_first"),
            ..base_input(sid2, &thread_ev, TurnRunningDecision::None, 200)
        },
        Instant::now(),
    )
    .expect("broadcaster first resume id");
    persist_stream_event_to_db(
        &pool,
        dir2.path(),
        &throttle,
        StreamDbPersistInput {
            resume_session_id: Some("thr_second"),
            ..base_input(sid2, &thread_ev, TurnRunningDecision::None, 210)
        },
        Instant::now(),
    )
    .expect("broadcaster second resume id ignored");
    let verify = DatabaseConfig::new(dir2.path()).open().expect("verify db");
    assert_eq!(
        read_session_snapshot(&verify.connection, sid2)
            .provider_session_id
            .as_deref(),
        Some("thr_first")
    );
}
