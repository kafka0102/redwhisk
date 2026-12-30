use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::super::hibernation_reaper::{sweep_hibernation_once, SessionHibernationWorkerHandle};
use super::tests::test_agent_session_service;
use super::transparent_wake_tests::{hibernate_session, seed_running_session, setup_file_db};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle, HibernatedRuntimeSnapshot,
};
use crate::agent::session_hibernation::{SessionHibernationConfig, DEFAULT_MAX_RESIDENT_SESSIONS};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, SendAgentMessageInput,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

struct DropShutdownWorker(SessionHibernationWorkerHandle);

impl Drop for DropShutdownWorker {
    fn drop(&mut self) {
        self.0.shutdown();
    }
}

struct BusyResidentHandle;

impl AgentSessionHandle for BusyResidentHandle {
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
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some("thr-busy".into())
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        false
    }
}

struct ShutdownAwareHandle {
    thread_id: String,
    mode_id: Mutex<Option<String>>,
    set_mode_delay: Duration,
    closed: AtomicBool,
    shutdown_count: AtomicUsize,
    sent_messages: Mutex<Vec<String>>,
}

impl ShutdownAwareHandle {
    fn new(thread_id: &str, mode_id: Option<&str>, set_mode_delay: Duration) -> Self {
        Self {
            thread_id: thread_id.to_string(),
            mode_id: Mutex::new(mode_id.map(str::to_string)),
            set_mode_delay,
            closed: AtomicBool::new(false),
            shutdown_count: AtomicUsize::new(0),
            sent_messages: Mutex::new(Vec::new()),
        }
    }

    fn shutdown_count(&self) -> usize {
        self.shutdown_count.load(Ordering::Acquire)
    }

    fn sent_messages(&self) -> Vec<String> {
        self.sent_messages.lock().expect("sent_messages").clone()
    }
}

impl AgentSessionHandle for ShutdownAwareHandle {
    fn send_message(
        &self,
        text: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(AgentSessionError::NotRunning(
                "agy acp channel closed: antigravity session is closed".into(),
            ));
        }
        self.sent_messages.lock().expect("sent_messages").push(text);
        Ok(())
    }
    fn send_message_with_context(
        &self,
        text: String,
        attachments: Vec<AgentMessageAttachment>,
        _: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        self.send_message(text, attachments)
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
    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        if !self.set_mode_delay.is_zero() {
            std::thread::sleep(self.set_mode_delay);
        }
        *self.mode_id.lock().expect("mode_id") = Some(mode_id.to_string());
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
        self.closed.store(true, Ordering::Release);
    }
    fn thread_id(&self) -> Option<String> {
        Some(self.thread_id.clone())
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        true
    }
    fn hibernation_snapshot(&self) -> HibernatedRuntimeSnapshot {
        HibernatedRuntimeSnapshot {
            mode_id: self.mode_id.lock().expect("mode_id").clone(),
            model: None,
            effort: None,
            last_known_cwd: None,
        }
    }
}

struct CountingWakeFactory {
    calls: AtomicUsize,
    handle: Arc<ShutdownAwareHandle>,
}

impl CountingWakeFactory {
    fn new(handle: Arc<ShutdownAwareHandle>) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            handle,
        }
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::Acquire)
    }
}

impl AgentSessionProviderFactory for CountingWakeFactory {
    fn start(&self, req: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        self.calls.fetch_add(1, Ordering::AcqRel);
        Ok(StartedSession {
            handle: Arc::clone(&self.handle) as Arc<dyn AgentSessionHandle>,
            thread_id: req.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

fn seed_busy_residents(
    conn: &rusqlite::Connection,
    registry: &AgentSessionRegistry,
    wd: &str,
    base_id: i64,
) {
    for offset in 0..DEFAULT_MAX_RESIDENT_SESSIONS {
        let id = base_id + offset as i64;
        seed_running_session(conn, id, Some(&format!("thr-busy-{id}")), wd);
        conn.execute(
            "UPDATE agent_sessions SET is_turn_running = 1 WHERE id = ?1",
            [id],
        )
        .expect("mark busy session");
        registry.register(1, id, Arc::new(BusyResidentHandle));
    }
}

#[test]
fn send_agent_message_survives_overflow_reaper_triggered_by_transparent_wake() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    let registry =
        AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig::default());

    let target_id = 9950;
    seed_running_session(&conn, target_id, Some("thr-target"), &wd);
    hibernate_session(
        &registry,
        target_id,
        HibernatedRuntimeSnapshot {
            mode_id: Some("full-access".into()),
            model: None,
            effort: None,
            last_known_cwd: None,
        },
        Duration::from_secs(15 * 60),
    );
    seed_busy_residents(&conn, &registry, &wd, 9900);

    let worker = SessionHibernationWorkerHandle::new();
    worker.start_with_interval(data_dir.clone(), registry.clone(), Duration::from_secs(60));
    let _worker_guard = DropShutdownWorker(worker);

    let resumed = Arc::new(ShutdownAwareHandle::new(
        "thr-target",
        Some("auto"),
        Duration::from_millis(150),
    ));
    let factory = CountingWakeFactory::new(Arc::clone(&resumed));
    let svc = test_agent_session_service(&conn);
    let result = svc.send_agent_message_with_wake_and_factory(
        SendAgentMessageInput {
            project_id: 1,
            session_id: target_id,
            message: "hello after wake".into(),
            attachments: Vec::new(),
        },
        &data_dir,
        &registry,
        &AgentEventBroadcaster::new(),
        &AgentSkillIndex::default(),
        &factory,
    );

    assert!(result.is_ok(), "unexpected error: {:?}", result.err());
    assert_eq!(resumed.shutdown_count(), 0, "woken handle was killed");
    assert!(!registry.is_hibernated(target_id));
    assert_eq!(resumed.sent_messages(), vec!["hello after wake"]);
}

#[test]
fn standalone_new_session_survives_overflow_sweep_before_first_message() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    let registry =
        AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig::default());

    seed_busy_residents(&conn, &registry, &wd, 9920);
    let new_session_id = 9960;
    seed_running_session(&conn, new_session_id, Some("thr-new"), &wd);
    let handle = Arc::new(ShutdownAwareHandle::new(
        "thr-new",
        Some("auto"),
        Duration::ZERO,
    ));
    super::super::register_replacing(
        &registry,
        1,
        new_session_id,
        Arc::clone(&handle) as Arc<dyn AgentSessionHandle>,
    );

    let evicted = sweep_hibernation_once(
        &data_dir,
        &registry,
        Instant::now() + Duration::from_secs(5),
    );
    assert!(evicted.is_empty(), "new session evicted: {evicted:?}");
    assert!(!registry.is_hibernated(new_session_id));
    assert_eq!(handle.shutdown_count(), 0);

    let unused_factory = CountingWakeFactory::new(Arc::new(ShutdownAwareHandle::new(
        "thr-unused",
        Some("auto"),
        Duration::ZERO,
    )));
    let svc = test_agent_session_service(&conn);
    svc.send_agent_message_with_wake_and_factory(
        SendAgentMessageInput {
            project_id: 1,
            session_id: new_session_id,
            message: "first standalone message".into(),
            attachments: Vec::new(),
        },
        &data_dir,
        &registry,
        &AgentEventBroadcaster::new(),
        &AgentSkillIndex::default(),
        &unused_factory,
    )
    .expect("first message must reuse registered handle");
    assert_eq!(unused_factory.calls(), 0);
    assert_eq!(handle.sent_messages(), vec!["first standalone message"]);
}
