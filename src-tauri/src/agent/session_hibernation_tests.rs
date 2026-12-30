use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::*;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::claude_streaming::session::{ClaudeSessionConfig, ClaudeSessionHandle};
use crate::agent::opencode_streaming::session::{OpenCodeSessionConfig, OpenCodeSessionHandle};
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_hibernation::{
    DEFAULT_HIBERNATION_SWEEP_INTERVAL, DEFAULT_IDLE_HIBERNATION_TTL,
    DEFAULT_MAX_RESIDENT_SESSIONS, DEFAULT_MIN_IDLE_BEFORE_OVERFLOW,
};
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

pub(super) struct ConfigurableResidentHandle {
    resident: bool,
    idle: AtomicBool,
    snapshot: Mutex<HibernatedRuntimeSnapshot>,
    idle_calls: AtomicUsize,
    shutdown_count: AtomicUsize,
    on_idle_check: Mutex<Option<Box<dyn Fn(usize) -> Option<bool> + Send>>>,
    on_shutdown: Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl ConfigurableResidentHandle {
    pub(super) fn resident(idle: bool) -> Self {
        Self {
            resident: true,
            idle: AtomicBool::new(idle),
            snapshot: Mutex::new(HibernatedRuntimeSnapshot::default()),
            idle_calls: AtomicUsize::new(0),
            shutdown_count: AtomicUsize::new(0),
            on_idle_check: Mutex::new(None),
            on_shutdown: Mutex::new(None),
        }
    }

    fn non_resident(idle: bool) -> Self {
        Self {
            resident: false,
            ..Self::resident(idle)
        }
    }

    fn with_snapshot(self, snapshot: HibernatedRuntimeSnapshot) -> Self {
        *self.snapshot.lock().expect("snapshot") = snapshot;
        self
    }

    pub(super) fn with_on_idle_check(
        self,
        hook: impl Fn(usize) -> Option<bool> + Send + 'static,
    ) -> Self {
        *self.on_idle_check.lock().expect("on_idle_check") = Some(Box::new(hook));
        self
    }

    pub(super) fn with_on_shutdown(self, hook: impl Fn() + Send + 'static) -> Self {
        *self.on_shutdown.lock().expect("on_shutdown") = Some(Box::new(hook));
        self
    }

    pub(super) fn shutdown_count(&self) -> usize {
        self.shutdown_count.load(Ordering::Acquire)
    }

    pub(super) fn idle_calls(&self) -> usize {
        self.idle_calls.load(Ordering::Acquire)
    }
}

impl AgentSessionHandle for ConfigurableResidentHandle {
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
        self.shutdown_count.fetch_add(1, Ordering::AcqRel);
        if let Some(cb) = self.on_shutdown.lock().expect("on_shutdown").as_ref() {
            cb();
        }
    }
    fn thread_id(&self) -> Option<String> {
        None
    }
    fn has_resident_process(&self) -> bool {
        self.resident
    }
    fn is_idle_for_hibernation(&self) -> bool {
        let call = self.idle_calls.fetch_add(1, Ordering::AcqRel) + 1;
        if let Some(cb) = self.on_idle_check.lock().expect("on_idle_check").as_ref() {
            if let Some(override_result) = cb(call) {
                return override_result;
            }
        }
        self.idle.load(Ordering::Acquire)
    }
    fn hibernation_snapshot(&self) -> HibernatedRuntimeSnapshot {
        self.snapshot.lock().expect("snapshot").clone()
    }
}

pub(super) fn test_config(
    idle_ttl: Duration,
    max_resident_sessions: usize,
) -> SessionHibernationConfig {
    SessionHibernationConfig {
        idle_ttl,
        max_resident_sessions,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    }
}

pub(super) fn register_at(
    registry: &AgentSessionRegistry,
    project_id: i64,
    session_id: i64,
    handle: Arc<ConfigurableResidentHandle>,
    at: Instant,
) {
    registry.register(project_id, session_id, handle);
    registry.touch_activity_at(session_id, at);
}

#[test]
fn default_hibernation_constants_and_handle_defaults_match_spec() {
    assert_eq!(DEFAULT_IDLE_HIBERNATION_TTL, Duration::from_secs(15 * 60));
    assert_eq!(DEFAULT_MAX_RESIDENT_SESSIONS, 6);
    assert_eq!(DEFAULT_MIN_IDLE_BEFORE_OVERFLOW, Duration::from_secs(60));
    assert_eq!(DEFAULT_HIBERNATION_SWEEP_INTERVAL, Duration::from_secs(30));
    assert_eq!(
        SessionHibernationConfig::default(),
        SessionHibernationConfig {
            idle_ttl: DEFAULT_IDLE_HIBERNATION_TTL,
            max_resident_sessions: DEFAULT_MAX_RESIDENT_SESSIONS,
            min_idle_before_overflow: DEFAULT_MIN_IDLE_BEFORE_OVERFLOW,
            sweep_interval: DEFAULT_HIBERNATION_SWEEP_INTERVAL,
        }
    );

    let stub = RecordingStubHandle::new();
    assert!(stub.is_alive());
    assert!(!stub.has_resident_process());
    assert!(!stub.is_idle_for_hibernation());
    assert_eq!(
        stub.hibernation_snapshot(),
        HibernatedRuntimeSnapshot::default()
    );
}

#[test]
fn claude_and_opencode_report_non_resident_process() {
    let claude = ClaudeSessionHandle::start(ClaudeSessionConfig {
        project_id: 1,
        session_id: 10,
        binary: "claude".into(),
        cwd: "/tmp".into(),
        model: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        config_home: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("claude start");
    let opencode = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 11,
        binary: "opencode".into(),
        cwd: "/tmp".into(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("opencode start");

    assert!(!claude.has_resident_process());
    assert!(!claude.is_idle_for_hibernation());
    assert!(!opencode.has_resident_process());
    assert!(!opencode.is_idle_for_hibernation());
}

#[test]
fn evict_respects_ttl_boundary_and_retains_hibernated_placeholder_atomically() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(60), 4));
    let snapshot = HibernatedRuntimeSnapshot {
        mode_id: Some("full-access".into()),
        model: Some("gpt-5".into()),
        effort: Some("high".into()),
        last_known_cwd: Some("/work/app".into()),
    };
    let saw_hibernated_outside_lock = Arc::new(AtomicBool::new(false));
    let probe_flag = Arc::clone(&saw_hibernated_outside_lock);
    let reg_probe = registry.clone();
    let handle = Arc::new(
        ConfigurableResidentHandle::resident(true)
            .with_snapshot(snapshot.clone())
            .with_on_shutdown(move || {
                let ok = reg_probe.contains(1)
                    && reg_probe.is_hibernated(1)
                    && reg_probe.get(1).is_none();
                probe_flag.store(ok, Ordering::Release);
            }),
    );
    register_at(&registry, 7, 1, Arc::clone(&handle), base);

    let early = registry
        .evict_idle_and_overflow_at(base + Duration::from_secs(59), |_| Some("prov-1".into()));
    assert!(early.is_empty());
    assert_eq!(handle.shutdown_count(), 0);
    assert!(registry.get(1).is_some());
    assert!(!registry.is_hibernated(1));

    let evicted = registry
        .evict_idle_and_overflow_at(base + Duration::from_secs(60), |_| Some("prov-1".into()));
    assert_eq!(evicted, vec![1]);
    assert_eq!(handle.shutdown_count(), 1);
    assert!(saw_hibernated_outside_lock.load(Ordering::Acquire));
    assert!(registry.contains(1));
    assert!(registry.is_hibernated(1));
    assert!(registry.get(1).is_none());
    assert!(registry.session_ids().contains(&1));
    assert_eq!(registry.hibernated_snapshot(1), Some(snapshot.clone()));

    let entry = registry.take_hibernated(1).expect("hibernated entry");
    assert_eq!(entry.project_id, 7);
    assert_eq!(entry.provider_session_id, "prov-1");
    assert_eq!(entry.hibernated_at, base + Duration::from_secs(60));
    assert_eq!(entry.snapshot, snapshot);
    assert!(!registry.contains(1));
    assert!(!registry.is_hibernated(1));
}

#[test]
fn evict_skips_non_resident_unresumable_and_busy_sessions() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(10), 0));
    let non_res = Arc::new(ConfigurableResidentHandle::non_resident(true));
    let no_resume = Arc::new(ConfigurableResidentHandle::resident(true));
    let blank_resume = Arc::new(ConfigurableResidentHandle::resident(true));
    let busy = Arc::new(ConfigurableResidentHandle::resident(false));
    register_at(&registry, 1, 1, Arc::clone(&non_res), base);
    register_at(&registry, 1, 2, Arc::clone(&no_resume), base);
    register_at(&registry, 1, 3, Arc::clone(&blank_resume), base);
    register_at(&registry, 1, 4, Arc::clone(&busy), base);

    let can_resume_called_for_non_resident = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&can_resume_called_for_non_resident);
    let evicted =
        registry.evict_idle_and_overflow_at(base + Duration::from_secs(60), |id| match id {
            1 => {
                flag.store(true, Ordering::Release);
                Some("prov-1".into())
            }
            2 => None,
            3 => Some("   ".into()),
            _ => Some(format!("prov-{id}")),
        });

    assert!(evicted.is_empty());
    assert!(!can_resume_called_for_non_resident.load(Ordering::Acquire));
    assert_eq!(non_res.idle_calls(), 0);
    assert_eq!(non_res.shutdown_count(), 0);
    assert_eq!(no_resume.shutdown_count(), 0);
    assert_eq!(blank_resume.shutdown_count(), 0);
    assert_eq!(busy.shutdown_count(), 0);
}

#[test]
fn evict_overflow_selects_oldest_idle_resident_only_after_ttl_evictions() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(100), 2));
    let non_res = Arc::new(ConfigurableResidentHandle::non_resident(true));
    let busy = Arc::new(ConfigurableResidentHandle::resident(false));
    let h_oldest = Arc::new(ConfigurableResidentHandle::resident(true));
    let h_mid = Arc::new(ConfigurableResidentHandle::resident(true));
    let h_newest = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&registry, 1, 10, Arc::clone(&non_res), base);
    register_at(
        &registry,
        1,
        11,
        Arc::clone(&busy),
        base + Duration::from_secs(5),
    );
    register_at(
        &registry,
        1,
        12,
        Arc::clone(&h_oldest),
        base + Duration::from_secs(10),
    );
    register_at(
        &registry,
        1,
        13,
        Arc::clone(&h_mid),
        base + Duration::from_secs(20),
    );
    register_at(
        &registry,
        1,
        14,
        Arc::clone(&h_newest),
        base + Duration::from_secs(30),
    );

    let evicted = registry.evict_idle_and_overflow_at(base + Duration::from_secs(40), |id| {
        Some(format!("prov-{id}"))
    });
    assert_eq!(evicted, vec![12, 13]);
    assert_eq!(non_res.shutdown_count(), 0);
    assert_eq!(busy.shutdown_count(), 0);
    assert_eq!(h_oldest.shutdown_count(), 1);
    assert_eq!(h_mid.shutdown_count(), 1);
    assert_eq!(h_newest.shutdown_count(), 0);

    let reg_ttl =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(50), 2));
    let ttl_old = Arc::new(ConfigurableResidentHandle::resident(true));
    let ttl_a = Arc::new(ConfigurableResidentHandle::resident(true));
    let ttl_b = Arc::new(ConfigurableResidentHandle::resident(true));
    register_at(&reg_ttl, 1, 21, Arc::clone(&ttl_old), base);
    register_at(
        &reg_ttl,
        1,
        22,
        Arc::clone(&ttl_a),
        base + Duration::from_secs(30),
    );
    register_at(
        &reg_ttl,
        1,
        23,
        Arc::clone(&ttl_b),
        base + Duration::from_secs(40),
    );

    let ttl_evicted = reg_ttl.evict_idle_and_overflow_at(base + Duration::from_secs(60), |id| {
        Some(format!("prov-{id}"))
    });
    assert_eq!(ttl_evicted, vec![21]);
    assert_eq!(ttl_a.shutdown_count(), 0);
    assert_eq!(ttl_b.shutdown_count(), 0);
}

#[test]
fn register_unregister_and_shutdown_project_clear_hibernated_entries() {
    let base = Instant::now();
    let registry =
        AgentSessionRegistry::with_hibernation_config(test_config(Duration::from_secs(10), 4));
    let cloned = registry.clone();
    register_at(
        &registry,
        1,
        1,
        Arc::new(ConfigurableResidentHandle::resident(true)),
        base,
    );
    register_at(
        &registry,
        1,
        2,
        Arc::new(ConfigurableResidentHandle::resident(true)),
        base,
    );
    register_at(
        &registry,
        2,
        3,
        Arc::new(ConfigurableResidentHandle::resident(true)),
        base,
    );
    assert_eq!(
        registry.evict_idle_and_overflow_at(base + Duration::from_secs(20), |id| {
            Some(format!("prov-{id}"))
        }),
        vec![1, 2, 3]
    );
    assert!(cloned.is_hibernated(1));

    registry.register(1, 1, Arc::new(RecordingStubHandle::new()));
    assert!(!registry.is_hibernated(1));
    assert!(registry.get(1).is_some());

    assert!(registry.unregister(2).is_none());
    assert!(!registry.contains(2));
    assert!(!registry.is_hibernated(2));

    assert_eq!(registry.shutdown_project(2), vec![3]);
    assert!(!registry.contains(3));
    assert!(!registry.is_hibernated(3));
    assert!(registry.contains(1));
}
