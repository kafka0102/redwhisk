use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use super::super::hibernation_reaper::sweep_hibernation_once;
use super::super::transparent_wake::ensure_structured_handle_or_wake_with_factory;
use super::tests::{setup_session_list_database, test_agent_session_service};
use super::transparent_wake_tests::{
    seed_running_session, setup_file_db, wake_registry, FakeWakeHandle,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle, HibernatedRuntimeSnapshot,
};
use crate::agent::session_hibernation::{
    has_registered_broadcaster_state, SessionHibernationConfig,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, SendAgentMessageInput,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

struct DelayedUnregisterHandle {
    broadcaster: AgentEventBroadcaster,
    session_id: i64,
    entered_tx: Mutex<Option<mpsc::Sender<()>>>,
    release_rx: Mutex<Option<mpsc::Receiver<()>>>,
    shutdown_done: Arc<AtomicBool>,
}

impl AgentSessionHandle for DelayedUnregisterHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {
        if let Some(tx) = self.entered_tx.lock().expect("entered_tx").take() {
            let _ = tx.send(());
        }
        if let Some(rx) = self.release_rx.lock().expect("release_rx").take() {
            let _ = rx.recv_timeout(Duration::from_secs(5));
        }
        self.broadcaster.unregister_session(self.session_id);
        self.shutdown_done.store(true, Ordering::Release);
    }
    fn thread_id(&self) -> Option<String> {
        Some("thr-old".into())
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        true
    }
}

struct SignalingWakeFactory {
    handle: Arc<FakeWakeHandle>,
    entered_tx: mpsc::Sender<()>,
    shutdown_done: Arc<AtomicBool>,
    saw_shutdown_done: Arc<AtomicBool>,
}

impl AgentSessionProviderFactory for SignalingWakeFactory {
    fn start(&self, req: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        self.saw_shutdown_done.store(
            self.shutdown_done.load(Ordering::Acquire),
            Ordering::Release,
        );
        let _ = self.entered_tx.send(());
        Ok(StartedSession {
            handle: Arc::clone(&self.handle) as Arc<dyn AgentSessionHandle>,
            thread_id: req.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

#[test]
fn concurrent_evict_shutdown_and_wake_preserves_new_broadcaster_state() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    seed_running_session(&conn, 9601, Some("thr-9601"), &wd);
    let registry = wake_registry();
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(9601);

    let (entered_shutdown_tx, entered_shutdown_rx) = mpsc::channel();
    let (release_shutdown_tx, release_shutdown_rx) = mpsc::channel();
    let shutdown_done = Arc::new(AtomicBool::new(false));
    let old_handle = Arc::new(DelayedUnregisterHandle {
        broadcaster: broadcaster.clone(),
        session_id: 9601,
        entered_tx: Mutex::new(Some(entered_shutdown_tx)),
        release_rx: Mutex::new(Some(release_shutdown_rx)),
        shutdown_done: Arc::clone(&shutdown_done),
    });
    registry.register(1, 9601, old_handle);

    let evict_reg = registry.clone();
    let evict_thread = std::thread::spawn(move || {
        evict_reg.evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(5), |_| {
            Some("thr-9601".into())
        })
    });
    entered_shutdown_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("evict must enter old handle shutdown");

    let (wake_ready_tx, wake_ready_rx) = mpsc::channel();
    let (entered_factory_tx, entered_factory_rx) = mpsc::channel();
    let (wake_done_tx, wake_done_rx) = mpsc::channel();
    let saw_shutdown_done = Arc::new(AtomicBool::new(false));
    let new_handle = Arc::new(FakeWakeHandle::new(
        Some("thr-9601"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = SignalingWakeFactory {
        handle: new_handle,
        entered_tx: entered_factory_tx,
        shutdown_done: Arc::clone(&shutdown_done),
        saw_shutdown_done: Arc::clone(&saw_shutdown_done),
    };
    let wake_reg = registry.clone();
    let wake_bc = broadcaster.clone();
    let wake_dir = data_dir.clone();
    let wake_thread = std::thread::spawn(move || {
        let db = DatabaseConfig::new(&wake_dir).open().expect("wake db");
        let svc = test_agent_session_service(&db.connection);
        wake_ready_tx.send(()).expect("wake ready");
        let res = ensure_structured_handle_or_wake_with_factory(
            &svc, &wake_dir, 1, 9601, &wake_reg, &wake_bc, &factory,
        );
        let _ = wake_done_tx.send(());
        res
    });

    wake_ready_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("wake thread ready");
    let woke_before_shutdown = entered_factory_rx
        .recv_timeout(Duration::from_millis(200))
        .is_ok();
    if woke_before_shutdown {
        let _ = wake_done_rx.recv_timeout(Duration::from_secs(5));
    }
    release_shutdown_tx.send(()).expect("release shutdown");

    let evicted = evict_thread.join().expect("evict join");
    let wake_res = wake_thread.join().expect("wake join");
    assert_eq!(evicted, vec![9601]);
    wake_res.expect("wake succeeds");
    assert!(!woke_before_shutdown, "wake must wait for old shutdown");
    assert!(
        saw_shutdown_done.load(Ordering::Acquire),
        "old shutdown must finish before new factory start"
    );
    assert_eq!(
        has_registered_broadcaster_state(&broadcaster, 9601),
        (true, true),
        "new broadcaster cursor and persistence must survive old shutdown"
    );
}

#[test]
fn manual_resume_after_take_hibernated_waits_for_old_shutdown_and_preserves_broadcaster() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    seed_running_session(&conn, 9602, Some("thr-9602"), &wd);
    let registry = wake_registry();
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(9602);

    let (entered_shutdown_tx, entered_shutdown_rx) = mpsc::channel();
    let (release_shutdown_tx, release_shutdown_rx) = mpsc::channel();
    let shutdown_done = Arc::new(AtomicBool::new(false));
    let old_handle = Arc::new(DelayedUnregisterHandle {
        broadcaster: broadcaster.clone(),
        session_id: 9602,
        entered_tx: Mutex::new(Some(entered_shutdown_tx)),
        release_rx: Mutex::new(Some(release_shutdown_rx)),
        shutdown_done: Arc::clone(&shutdown_done),
    });
    registry.register(1, 9602, old_handle);

    let evict_reg = registry.clone();
    let evict_thread = std::thread::spawn(move || {
        evict_reg.evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(5), |_| {
            Some("thr-9602".into())
        })
    });
    entered_shutdown_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("evict must enter old handle shutdown");

    assert!(registry.take_hibernated(9602).is_some());
    assert!(!registry.is_hibernated(9602));

    let (resume_ready_tx, resume_ready_rx) = mpsc::channel();
    let (entered_factory_tx, entered_factory_rx) = mpsc::channel();
    let (resume_done_tx, resume_done_rx) = mpsc::channel();
    let saw_shutdown_done = Arc::new(AtomicBool::new(false));
    let new_handle = Arc::new(FakeWakeHandle::new(
        Some("thr-9602"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = SignalingWakeFactory {
        handle: new_handle,
        entered_tx: entered_factory_tx,
        shutdown_done: Arc::clone(&shutdown_done),
        saw_shutdown_done: Arc::clone(&saw_shutdown_done),
    };
    let resume_reg = registry.clone();
    let resume_bc = broadcaster.clone();
    let resume_dir = data_dir.clone();
    let resume_thread = std::thread::spawn(move || {
        let db = DatabaseConfig::new(&resume_dir).open().expect("resume db");
        let svc = test_agent_session_service(&db.connection);
        let session = svc
            .find_project_session_record(1, 9602)
            .expect("find session 9602");
        resume_ready_tx.send(()).expect("resume ready");
        let res = svc.resume_structured_agent_session_with_progress(
            &resume_dir,
            &session,
            1,
            None,
            false,
            &resume_reg,
            &resume_bc,
            &factory,
            None,
        );
        let _ = resume_done_tx.send(());
        res
    });

    resume_ready_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("resume thread ready");
    let resumed_before_shutdown = entered_factory_rx
        .recv_timeout(Duration::from_millis(200))
        .is_ok();
    if resumed_before_shutdown {
        let _ = resume_done_rx.recv_timeout(Duration::from_secs(5));
    }
    release_shutdown_tx.send(()).expect("release shutdown");

    let evicted = evict_thread.join().expect("evict join");
    let resume_res = resume_thread.join().expect("resume join");
    assert_eq!(evicted, vec![9602]);
    resume_res.expect("manual resume succeeds");
    assert!(
        !resumed_before_shutdown,
        "manual resume must wait for old shutdown"
    );
    assert!(
        saw_shutdown_done.load(Ordering::Acquire),
        "old shutdown must finish before manual resume starts factory"
    );
    assert_eq!(
        has_registered_broadcaster_state(&broadcaster, 9602),
        (true, true),
        "new broadcaster cursor and persistence must survive old shutdown"
    );
}

struct SteerRecordingHandle {
    steered: Mutex<Vec<String>>,
}

impl AgentSessionHandle for SteerRecordingHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn steer_turn_with_context(
        &self,
        text: String,
        _: Vec<AgentMessageAttachment>,
        _: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        self.steered.lock().expect("steered").push(text);
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some("thr-steer".into())
    }
}

#[test]
fn steer_agent_turn_routes_active_ok_and_non_hibernated_miss_correctly() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9701, Some("thr-9701"), &wd);
    seed_running_session(&conn, 9702, Some("thr-9702"), &wd);
    let registry = wake_registry();
    let active = Arc::new(SteerRecordingHandle {
        steered: Mutex::new(Vec::new()),
    });
    registry.register(1, 9701, Arc::clone(&active) as Arc<dyn AgentSessionHandle>);
    let svc = test_agent_session_service(&conn);

    let has_issue = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 9701,
                message: "steer live".into(),
                attachments: Vec::new(),
            },
            &registry,
            &AgentSkillIndex::default(),
        )
        .expect("active steer must succeed");
    assert!(has_issue);
    assert_eq!(*active.steered.lock().expect("steered"), vec!["steer live"]);

    let miss_err = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 9702,
                message: "steer miss".into(),
                attachments: Vec::new(),
            },
            &registry,
            &AgentSkillIndex::default(),
        )
        .expect_err("non-hibernated miss must fail");
    assert_eq!(miss_err.code, CommandErrorCode::AgentSessionNotRunning);
    assert_eq!(miss_err.reason.as_deref(), Some("noStructuredSession"));
}

#[test]
fn sweep_hibernation_once_fails_closed_when_turn_in_progress_query_errors() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_file_db(temp.path());
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9801, Some("thr-9801"), &wd);
    conn.execute_batch(
        "DROP INDEX IF EXISTS idx_agent_sessions_running_json_turn;
         ALTER TABLE agent_sessions DROP COLUMN is_turn_running;",
    )
    .expect("drop is_turn_running to force query Err");
    let repo = AgentSessionRepository::new(&conn);
    assert!(
        repo.find_by_id(9801)
            .expect("find_by_id succeeds")
            .is_some(),
        "find_by_id must still succeed"
    );
    assert!(
        repo.is_turn_in_progress(9801).is_err(),
        "is_turn_in_progress must return Err"
    );

    let registry = AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::from_secs(1),
        max_resident_sessions: 10,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    });
    registry.register(
        1,
        9801,
        Arc::new(FakeWakeHandle::new(
            Some("thr-9801"),
            HibernatedRuntimeSnapshot::default(),
        )),
    );

    let evicted = sweep_hibernation_once(
        temp.path(),
        &registry,
        Instant::now() + Duration::from_secs(5),
    );
    assert!(evicted.is_empty(), "Err must fail-closed and skip eviction");
    assert!(!registry.is_hibernated(9801));
}
