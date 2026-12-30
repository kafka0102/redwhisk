use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use super::super::transparent_wake::ensure_structured_handle_or_wake_with_factory;
use super::tests::{
    insert_session_list_row, setup_session_list_database, test_agent_session_service,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{
    AgentSessionError, AgentSessionHandle, HibernatedRuntimeSnapshot,
};
use crate::agent::session_hibernation::SessionHibernationConfig;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{mark_data_dir_initialized, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionStatus,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

pub(super) struct FakeWakeHandle {
    thread_id: Option<String>,
    snapshot: Mutex<HibernatedRuntimeSnapshot>,
    pub(super) sent: Mutex<Vec<String>>,
    pub(super) set_modes: Mutex<Vec<String>>,
    pub(super) set_models: Mutex<Vec<String>>,
    pub(super) set_efforts: Mutex<Vec<Option<String>>>,
    shutdown_count: AtomicUsize,
}

impl FakeWakeHandle {
    pub(super) fn new(thread_id: Option<&str>, snapshot: HibernatedRuntimeSnapshot) -> Self {
        Self {
            thread_id: thread_id.map(str::to_string),
            snapshot: Mutex::new(snapshot),
            sent: Mutex::new(Vec::new()),
            set_modes: Mutex::new(Vec::new()),
            set_models: Mutex::new(Vec::new()),
            set_efforts: Mutex::new(Vec::new()),
            shutdown_count: AtomicUsize::new(0),
        }
    }
}

impl AgentSessionHandle for FakeWakeHandle {
    fn send_message(
        &self,
        text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sent.lock().expect("sent").push(text);
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _request_id: &str,
        _decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        self.set_models.lock().expect("models").push(model_id);
        Ok(())
    }
    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError> {
        self.set_efforts.lock().expect("efforts").push(effort);
        Ok(())
    }
    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        self.set_modes
            .lock()
            .expect("modes")
            .push(mode_id.to_string());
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
        self.shutdown_count.fetch_add(1, Ordering::AcqRel);
    }
    fn thread_id(&self) -> Option<String> {
        self.thread_id.clone()
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        true
    }
    fn hibernation_snapshot(&self) -> HibernatedRuntimeSnapshot {
        self.snapshot.lock().expect("snapshot").clone()
    }
}

pub(super) struct FakeWakeFactory {
    pub(super) calls: AtomicUsize,
    pub(super) handle: Option<Arc<FakeWakeHandle>>,
    pub(super) error_message: Option<&'static str>,
    pub(super) delay: Duration,
}

impl FakeWakeFactory {
    pub(super) fn returning(handle: Arc<FakeWakeHandle>) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            handle: Some(handle),
            error_message: None,
            delay: Duration::ZERO,
        }
    }

    pub(super) fn failing(message: &'static str) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            handle: None,
            error_message: Some(message),
            delay: Duration::ZERO,
        }
    }
}

impl AgentSessionProviderFactory for FakeWakeFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        self.calls.fetch_add(1, Ordering::AcqRel);
        if !self.delay.is_zero() {
            std::thread::sleep(self.delay);
        }
        if let Some(msg) = self.error_message {
            return Err(AgentSessionError::Other(msg.to_string()));
        }
        let handle = Arc::clone(self.handle.as_ref().expect("fake handle"));
        let thread_id = request.resume_thread_id.or_else(|| handle.thread_id());
        Ok(StartedSession {
            handle: handle as Arc<dyn AgentSessionHandle>,
            thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

pub(super) fn setup_file_db(dir: &std::path::Path) -> Connection {
    let db = DatabaseConfig::new(dir).open().expect("open file db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute_batch(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp', 1, 1);
             INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
             VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'auto', 0, '', '', 0);",
        )
        .expect("seed base");
    drop(db);
    mark_data_dir_initialized(dir);
    DatabaseConfig::new(dir)
        .open()
        .expect("reopen file db")
        .connection
}

pub(super) fn seed_running_session(
    conn: &Connection,
    session_id: i64,
    provider_session_id: Option<&str>,
    working_dir: &str,
) {
    insert_session_list_row(
        conn,
        session_id,
        Some(session_id + 1000),
        Some("wake issue"),
        Some("review"),
        AgentSessionStatus::Running,
        100,
        None,
    );
    conn.execute(
        "UPDATE agent_sessions
         SET provider_session_id = ?2, display_mode = 'json', working_dir = ?3,
             command_snapshot = 'codex', is_turn_running = 0, turn_ended_at = NULL
         WHERE id = ?1",
        params![session_id, provider_session_id, working_dir],
    )
    .expect("update session");
}

pub(super) fn wake_registry() -> AgentSessionRegistry {
    AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::from_secs(1),
        max_resident_sessions: 4,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    })
}

pub(super) fn hibernate_session(
    registry: &AgentSessionRegistry,
    session_id: i64,
    snapshot: HibernatedRuntimeSnapshot,
    ttl: Duration,
) {
    let old = Arc::new(FakeWakeHandle::new(Some("thr-old"), snapshot));
    registry.register(1, session_id, old);
    let evicted = registry
        .evict_idle_and_overflow_at(Instant::now() + ttl + Duration::from_secs(1), |_| {
            Some("thr-old".to_string())
        });
    assert_eq!(evicted, vec![session_id]);
    assert!(registry.is_hibernated(session_id));
}

#[test]
fn singleflight_concurrent_wake_spawns_only_once() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    seed_running_session(&conn, 9101, Some("thr-9101"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9101,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let resumed = Arc::new(FakeWakeHandle::new(
        Some("thr-9101"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = Arc::new(FakeWakeFactory {
        calls: AtomicUsize::new(0),
        handle: Some(Arc::clone(&resumed)),
        error_message: None,
        delay: Duration::from_millis(60),
    });
    let broadcaster = AgentEventBroadcaster::new();
    let barrier = Arc::new(Barrier::new(2));

    let mut joins = Vec::new();
    for _ in 0..2 {
        let dir = data_dir.clone();
        let reg = registry.clone();
        let bc = broadcaster.clone();
        let fac = Arc::clone(&factory);
        let bar = Arc::clone(&barrier);
        joins.push(std::thread::spawn(move || {
            let db = DatabaseConfig::new(&dir).open().expect("thread db");
            let svc = test_agent_session_service(&db.connection);
            bar.wait();
            ensure_structured_handle_or_wake_with_factory(
                &svc,
                &dir,
                1,
                9101,
                &reg,
                &bc,
                fac.as_ref(),
            )
            .expect("wake should succeed")
        }));
    }
    let h1 = joins.remove(0).join().expect("t1");
    let h2 = joins.remove(0).join().expect("t2");
    assert_eq!(factory.calls.load(Ordering::Acquire), 1);
    assert!(Arc::ptr_eq(h1.handle(), h2.handle()));
    assert!(!registry.is_hibernated(9101));
}

#[test]
fn non_hibernated_miss_returns_no_structured_session_without_spawning() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9102, Some("thr-9102"), &wd);
    let svc = test_agent_session_service(&conn);
    let registry = AgentSessionRegistry::new();
    let factory = FakeWakeFactory::failing("should not spawn");

    let err = ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9102,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .err()
    .expect("must fail when not hibernated");
    assert_eq!(err.code, CommandErrorCode::AgentSessionNotRunning);
    assert_eq!(err.reason.as_deref(), Some("noStructuredSession"));
    assert_eq!(factory.calls.load(Ordering::Acquire), 0);
}

#[test]
fn live_handle_fast_path_touches_activity_without_spawning() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9103, Some("thr-9103"), &wd);
    let registry = AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::from_millis(50),
        max_resident_sessions: 4,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    });
    let live = Arc::new(FakeWakeHandle::new(
        Some("thr-9103"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let before = Instant::now();
    registry.register(1, 9103, live);
    registry.touch_activity_at(9103, before - Duration::from_secs(10));
    let svc = test_agent_session_service(&conn);
    let factory = FakeWakeFactory::failing("must not respawn live handle");

    ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9103,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .expect("live handle succeeds");
    assert_eq!(factory.calls.load(Ordering::Acquire), 0);
    let evicted = registry.evict_idle_and_overflow_at(before, |_| Some("thr-9103".into()));
    assert!(evicted.is_empty(), "activity timestamp must be refreshed");
}

#[test]
fn wake_restores_mode_model_and_effort_only_when_different() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9104, Some("thr-9104"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9104,
        HibernatedRuntimeSnapshot {
            mode_id: Some("full-access".into()),
            model: Some("gpt-5-codex".into()),
            effort: Some("high".into()),
            last_known_cwd: None,
        },
        Duration::from_secs(1),
    );
    let resumed = Arc::new(FakeWakeHandle::new(
        Some("thr-9104"),
        HibernatedRuntimeSnapshot {
            mode_id: Some("auto".into()),
            model: Some("gpt-5-codex".into()),
            effort: Some("medium".into()),
            last_known_cwd: None,
        },
    ));
    let factory = FakeWakeFactory::returning(Arc::clone(&resumed));
    let svc = test_agent_session_service(&conn);

    ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9104,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .expect("wake succeeds");
    assert_eq!(
        *resumed.set_modes.lock().expect("modes"),
        vec!["full-access"]
    );
    assert!(resumed.set_models.lock().expect("models").is_empty());
    assert_eq!(
        *resumed.set_efforts.lock().expect("efforts"),
        vec![Some("high".into())]
    );
}

#[test]
fn wake_failure_clears_hibernated_placeholder_and_marks_session_stopped() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9105, Some("thr-9105"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9105,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let factory = FakeWakeFactory::failing("spawn exploded");
    let svc = test_agent_session_service(&conn);

    let err = ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9105,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .err()
    .expect("must propagate wake error");
    assert!(!registry.is_hibernated(9105));
    assert!(!registry.contains(9105));
    assert_ne!(err.reason.as_deref(), Some("noStructuredSession"));
    let row = AgentSessionRepository::new(&conn)
        .find_by_id(9105)
        .expect("query")
        .expect("exists");
    assert_eq!(row.status, AgentSessionStatus::Stopped);

    let second = ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9105,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .err()
    .expect("second call must not retry spawn");
    assert_eq!(second.reason.as_deref(), Some("noStructuredSession"));
    assert_eq!(factory.calls.load(Ordering::Acquire), 1);
}
