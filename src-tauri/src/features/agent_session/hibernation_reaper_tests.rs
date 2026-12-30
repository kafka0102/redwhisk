use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::hibernation_reaper::{sweep_hibernation_once, SessionHibernationWorkerHandle};
use super::super::transparent_wake::ensure_structured_handle_or_wake_with_factory;
use super::tests::{setup_session_list_database, test_agent_session_service};
use super::transparent_wake_tests::{
    hibernate_session, seed_running_session, setup_file_db, wake_registry, FakeWakeFactory,
    FakeWakeHandle,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};
use crate::agent::session_hibernation::SessionHibernationConfig;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::session_token_usage::{
    persist_session_token_usage_with, SessionTokenAccumulator,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentUsage, SessionTokenMerge};
use crate::types::errors::CommandErrorCode;

#[test]
fn sweep_hibernation_once_filters_db_conditions_strictly() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_file_db(temp.path());
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9201, Some("thr-ok"), &wd);
    seed_running_session(&conn, 9202, Some("thr-stopped"), &wd);
    seed_running_session(&conn, 9203, None, &wd);
    seed_running_session(&conn, 9204, Some("thr-busy"), &wd);
    seed_running_session(&conn, 9205, Some("thr-grace"), &wd);
    seed_running_session(&conn, 9206, Some("thr-deleted"), &wd);
    conn.execute(
        "UPDATE agent_sessions SET status = 'stopped' WHERE id = 9202",
        [],
    )
    .expect("stopped");
    conn.execute(
        "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = 9204",
        [],
    )
    .expect("busy");
    conn.execute(
        "UPDATE agent_sessions SET turn_ended_at = 999 WHERE id = 9205",
        [],
    )
    .expect("grace");
    conn.execute("UPDATE agent_sessions SET del = 1 WHERE id = 9206", [])
        .expect("deleted");

    let registry = AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::from_secs(1),
        max_resident_sessions: 10,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    });
    for id in 9201..=9206 {
        registry.register(
            1,
            id,
            Arc::new(FakeWakeHandle::new(
                Some("thr"),
                HibernatedRuntimeSnapshot::default(),
            )),
        );
    }

    let evicted = sweep_hibernation_once(
        temp.path(),
        &registry,
        Instant::now() + Duration::from_secs(5),
    );
    assert_eq!(evicted, vec![9201]);
    assert!(registry.is_hibernated(9201));
    for id in 9202..=9206 {
        assert!(
            !registry.is_hibernated(id),
            "session {id} must not hibernate"
        );
    }
}

#[test]
fn hibernation_worker_notifies_on_register_replacing_and_shuts_down_cleanly() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_file_db(temp.path());
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9301, Some("thr-9301"), &wd);
    seed_running_session(&conn, 9302, Some("thr-9302"), &wd);
    let registry = AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::from_secs(600),
        max_resident_sessions: 1,
        min_idle_before_overflow: Duration::from_secs(5),
        sweep_interval: Duration::from_secs(60),
    });
    let h1 = Arc::new(FakeWakeHandle::new(
        Some("thr-9301"),
        HibernatedRuntimeSnapshot::default(),
    ));
    registry.register(1, 9301, Arc::clone(&h1) as Arc<dyn AgentSessionHandle>);
    registry.touch_activity_at(9301, Instant::now() - Duration::from_secs(10));

    let worker = SessionHibernationWorkerHandle::new();
    worker.start_with_interval(
        temp.path().to_path_buf(),
        registry.clone(),
        Duration::from_secs(60),
    );
    // Double start is a no-op and must not panic or leak.
    worker.start_with_interval(
        temp.path().to_path_buf(),
        registry.clone(),
        Duration::from_secs(60),
    );
    let h2 = Arc::new(FakeWakeHandle::new(
        Some("thr-9302"),
        HibernatedRuntimeSnapshot::default(),
    ));
    super::super::register_replacing(&registry, 1, 9302, h2);

    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline && !registry.is_hibernated(9301) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(registry.is_hibernated(9301));
    assert!(!registry.is_hibernated(9302));
    worker.shutdown();
    // Repeated shutdown must stay idempotent.
    worker.shutdown();
}

#[test]
fn token_accumulator_recovers_from_db_after_hibernation_unregister_and_register() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_file_db(temp.path());
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9501, Some("thr-9501"), &wd);
    let repo = AgentSessionRepository::new(&conn);
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(9501);

    let usage_event = |input, output, cache, merge| AgentStreamEvent::UsageUpdated {
        usage: AgentUsage {
            input_tokens: Some(input),
            output_tokens: Some(output),
            context_window_max_tokens: None,
            context_window_used_tokens: None,
            session_token_input: Some(input),
            session_token_output: Some(output),
            session_token_cache: Some(cache),
            session_token_merge: merge,
        },
    };

    let mut acc = SessionTokenAccumulator::default();
    persist_session_token_usage_with(
        &repo,
        9501,
        &usage_event(150, 30, 50, SessionTokenMerge::TurnCommit),
        &mut acc,
    )
    .expect("turn 1 commit");
    assert_eq!(
        repo.read_session_token_usage(9501).expect("read t1"),
        Some((Some(150), Some(30), Some(50)))
    );

    // Simulate hibernation unregister + wake re-register losing in-memory accumulator.
    broadcaster.unregister_session(9501);
    broadcaster.register_session(9501);
    let mut resumed_acc = SessionTokenAccumulator::default();

    persist_session_token_usage_with(
        &repo,
        9501,
        &usage_event(40, 5, 10, SessionTokenMerge::TurnLatest),
        &mut resumed_acc,
    )
    .expect("turn 2 preview");
    assert_eq!(
        repo.read_session_token_usage(9501)
            .expect("read t2 preview"),
        Some((Some(190), Some(35), Some(60)))
    );

    persist_session_token_usage_with(
        &repo,
        9501,
        &usage_event(80, 20, 15, SessionTokenMerge::TurnCommit),
        &mut resumed_acc,
    )
    .expect("turn 2 commit");
    assert_eq!(
        repo.read_session_token_usage(9501).expect("read t2 commit"),
        Some((Some(230), Some(50), Some(65)))
    );
}

#[test]
fn wake_skips_blank_snapshot_fields_and_clears_missing_session_placeholder() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9110, Some("thr-9110"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9110,
        HibernatedRuntimeSnapshot {
            mode_id: Some("  ".into()),
            model: Some("".into()),
            effort: None,
            last_known_cwd: None,
        },
        Duration::from_secs(1),
    );
    let resumed = Arc::new(FakeWakeHandle::new(
        Some("thr-9110"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = FakeWakeFactory::returning(Arc::clone(&resumed));
    let svc = test_agent_session_service(&conn);
    ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9110,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .expect("wake blank snapshot succeeds");
    assert!(resumed.set_modes.lock().expect("modes").is_empty());
    assert!(resumed.set_models.lock().expect("models").is_empty());
    assert!(resumed.set_efforts.lock().expect("efforts").is_empty());

    let missing_registry = wake_registry();
    hibernate_session(
        &missing_registry,
        9199,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let missing_err = ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9199,
        &missing_registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .err()
    .expect("missing session record must fail");
    assert!(!missing_registry.is_hibernated(9199));
    assert_eq!(missing_err.code, CommandErrorCode::IssueNotFound);
    assert_eq!(missing_err.reason.as_deref(), Some("sessionNotFound"));
}
