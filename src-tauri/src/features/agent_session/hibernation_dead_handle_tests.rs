use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

use super::super::lifecycle::{inject_prompt_with_wake, InjectRuntimePorts, InjectWakePorts};
use super::super::transparent_wake::{
    ensure_structured_handle_or_wake_with_factory, wake_and_apply, WakeTarget,
};
use super::tests::{setup_session_list_database, test_agent_session_service};
use super::transparent_wake_tests::{seed_running_session, setup_file_db, wake_registry};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{
    AgentSessionError, AgentSessionHandle, HibernatedRuntimeSnapshot,
};
use crate::agent::session_hibernation::SessionHibernationConfig;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::features::issue::completion::commit_prompt_wake::{
    with_completion_broadcaster, with_completion_wake_factory,
};
use crate::features::issue::completion::effect_interpreter::EffectContext;
use crate::features::issue::completion::state_machine::{
    CompletionState, CompletionWorld, Effect, Transition,
};
use crate::features::issue::completion::use_case::CompletionFlow;
use crate::features::issue::IssueService;
use crate::git::operation_state::GitOperationState;
use crate::git::status::GitSnapshot;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionStatus, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::completion_attempt::CompletionAttemptOption;
use crate::types::issue::IssueStatus;
use crate::types::issue_completion::{CloseoutAction, IssueCompletionPhase};
use crate::types::project::ProjectPrTarget;

struct AliveAwareHandle {
    alive: AtomicBool,
    snapshot: HibernatedRuntimeSnapshot,
    shutdown_count: AtomicUsize,
    set_modes: Mutex<Vec<String>>,
    set_models: Mutex<Vec<String>>,
    set_efforts: Mutex<Vec<Option<String>>>,
    sent: Mutex<Vec<String>>,
    on_set_model: Option<Box<dyn Fn() + Send + Sync>>,
}

impl AliveAwareHandle {
    fn new(alive: bool, snapshot: HibernatedRuntimeSnapshot) -> Self {
        Self {
            alive: AtomicBool::new(alive),
            snapshot,
            shutdown_count: AtomicUsize::new(0),
            set_modes: Mutex::new(Vec::new()),
            set_models: Mutex::new(Vec::new()),
            set_efforts: Mutex::new(Vec::new()),
            sent: Mutex::new(Vec::new()),
            on_set_model: None,
        }
    }

    fn with_on_set_model(mut self, hook: impl Fn() + Send + Sync + 'static) -> Self {
        self.on_set_model = Some(Box::new(hook));
        self
    }

    fn shutdown_count(&self) -> usize {
        self.shutdown_count.load(Ordering::Acquire)
    }
}

impl AgentSessionHandle for AliveAwareHandle {
    fn send_message(
        &self,
        text: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sent.lock().expect("sent").push(text);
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
    fn set_model(&self, model_id: String) -> Result<(), AgentSessionError> {
        if let Some(hook) = &self.on_set_model {
            hook();
        }
        self.set_models.lock().expect("set_models").push(model_id);
        Ok(())
    }
    fn set_effort(&self, effort: Option<String>) -> Result<(), AgentSessionError> {
        self.set_efforts.lock().expect("set_efforts").push(effort);
        Ok(())
    }
    fn set_mode(&self, mode_id: &str) -> Result<(), AgentSessionError> {
        self.set_modes
            .lock()
            .expect("set_modes")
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
        self.alive.store(false, Ordering::Release);
    }
    fn thread_id(&self) -> Option<String> {
        Some("thr-alive".into())
    }
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }
    fn has_resident_process(&self) -> bool {
        true
    }
    fn is_idle_for_hibernation(&self) -> bool {
        true
    }
    fn hibernation_snapshot(&self) -> HibernatedRuntimeSnapshot {
        self.snapshot.clone()
    }
}

struct RecoveryFactory {
    calls: AtomicUsize,
    delay: Duration,
    handle: Arc<AliveAwareHandle>,
}

impl RecoveryFactory {
    fn returning(handle: Arc<AliveAwareHandle>, delay: Duration) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            delay,
            handle,
        }
    }
}

impl AgentSessionProviderFactory for RecoveryFactory {
    fn start(&self, req: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        self.calls.fetch_add(1, Ordering::AcqRel);
        if !self.delay.is_zero() {
            // allow-test-sleep: hold factory.start open so the barrier-released second thread contends on wake_lock
            std::thread::sleep(self.delay);
        }
        Ok(StartedSession {
            handle: Arc::clone(&self.handle) as Arc<dyn AgentSessionHandle>,
            thread_id: req.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

fn minimal_completion_world(wd: String) -> CompletionWorld {
    CompletionWorld {
        issue_status: IssueStatus::Review,
        workspace_mode: WorkspaceMode::CurrentBranch,
        workspace_missing: false,
        owner: WorktreeOwner::External,
        target_branch: None,
        current_branch: None,
        branch_mismatch: false,
        forge_known: false,
        worktree_has_no_new_commits: false,
        actual_path: wd,
        drifted: false,
        session_closed_out: false,
        missing_worktree_error: None,
        snapshot: GitSnapshot {
            head: "deadbeef".into(),
            status_porcelain: String::new(),
            changed_files: vec![],
            operation_state: GitOperationState::None,
            is_clean: true,
        },
        attempt_option: CompletionAttemptOption::CompleteManual,
        confirm_completion_action: true,
        saved_closeout_action: CloseoutAction::MergeToBase,
        saved_pr_target: ProjectPrTarget::IssueBase,
        repo_default_branch: None,
        saved_closeout_draft: true,
    }
}

#[test]
fn dead_handle_recovers_singleflight_and_restores_snapshot() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    seed_running_session(&conn, 9970, Some("thr-9970"), &wd);
    let registry = wake_registry();
    let saved = HibernatedRuntimeSnapshot {
        mode_id: Some("full-access".into()),
        model: Some("gemini-4".into()),
        effort: Some("high".into()),
        last_known_cwd: None,
    };
    let dead = Arc::new(AliveAwareHandle::new(false, saved));
    registry.register(1, 9970, Arc::clone(&dead) as Arc<dyn AgentSessionHandle>);

    let fresh = Arc::new(AliveAwareHandle::new(
        true,
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = Arc::new(RecoveryFactory::returning(
        Arc::clone(&fresh),
        Duration::from_millis(60),
    ));
    let bc = AgentEventBroadcaster::new();
    let barrier = Arc::new(Barrier::new(2));

    let mut joins = Vec::new();
    for _ in 0..2 {
        let dir = data_dir.clone();
        let reg = registry.clone();
        let bc = bc.clone();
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
                9970,
                &reg,
                &bc,
                fac.as_ref(),
            )
            .expect("dead handle recovery succeeds")
        }));
    }
    let l1 = joins.remove(0).join().expect("t1");
    let l2 = joins.remove(0).join().expect("t2");
    assert_eq!(factory.calls.load(Ordering::Acquire), 1);
    assert_eq!(dead.shutdown_count(), 1);
    assert!(Arc::ptr_eq(l1.handle(), l2.handle()));
    assert!(l1.handle().is_alive());
    assert_eq!(*fresh.set_modes.lock().expect("modes"), vec!["full-access"]);
    assert_eq!(*fresh.set_models.lock().expect("models"), vec!["gemini-4"]);
    assert_eq!(
        *fresh.set_efforts.lock().expect("efforts"),
        vec![Some("high".into())]
    );
}

#[test]
fn dead_handle_without_provider_session_id_marks_stopped_and_clears_starting() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9971, None, &wd);
    let registry = wake_registry();
    let dead = Arc::new(AliveAwareHandle::new(
        false,
        HibernatedRuntimeSnapshot::default(),
    ));
    registry.register(1, 9971, Arc::clone(&dead) as Arc<dyn AgentSessionHandle>);
    let fresh = Arc::new(AliveAwareHandle::new(
        true,
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = RecoveryFactory::returning(fresh, Duration::ZERO);
    let svc = test_agent_session_service(&conn);

    let err = ensure_structured_handle_or_wake_with_factory(
        &svc,
        temp.path(),
        1,
        9971,
        &registry,
        &AgentEventBroadcaster::new(),
        &factory,
    )
    .err()
    .expect("dead handle without provider_session_id must fail");
    assert_eq!(err.reason.as_deref(), Some("missingResumeSessionId"));
    assert_eq!(dead.shutdown_count(), 1);
    assert_eq!(factory.calls.load(Ordering::Acquire), 0);
    assert!(!registry.is_starting(9971));
    assert!(!registry.contains(9971));
    let row = AgentSessionRepository::new(&conn)
        .find_by_id(9971)
        .expect("query")
        .expect("exists");
    assert_eq!(row.status, AgentSessionStatus::Stopped);
}

#[test]
fn inject_prompt_and_commit_prompt_recover_dead_handle_and_respect_missing_wake() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9972, Some("thr-9972"), &wd);
    seed_running_session(&conn, 9973, Some("thr-9973"), &wd);
    let registry = wake_registry();
    let pty = PtySessionManager::new();
    let dead_a = Arc::new(AliveAwareHandle::new(
        false,
        HibernatedRuntimeSnapshot::default(),
    ));
    registry.register(1, 9972, Arc::clone(&dead_a) as Arc<dyn AgentSessionHandle>);

    let err = inject_prompt_with_wake(
        "json",
        9972,
        "ping",
        InjectRuntimePorts {
            pty: &pty,
            registry: &registry,
        },
        None,
    )
    .expect_err("dead handle without wake port must fail");
    assert_eq!(err.reason.as_deref(), Some("notRunningForInject"));
    assert_eq!(dead_a.shutdown_count(), 0);

    let fresh_a = Arc::new(AliveAwareHandle::new(
        true,
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory_a = RecoveryFactory::returning(Arc::clone(&fresh_a), Duration::ZERO);
    let svc = test_agent_session_service(&conn);
    let bc = AgentEventBroadcaster::new();
    inject_prompt_with_wake(
        "json",
        9972,
        "ping after recovery",
        InjectRuntimePorts {
            pty: &pty,
            registry: &registry,
        },
        Some(InjectWakePorts {
            service: &svc,
            data_dir: temp.path(),
            project_id: 1,
            broadcaster: &bc,
            factory: &factory_a,
        }),
    )
    .expect("dead handle with wake port must recover");
    assert_eq!(dead_a.shutdown_count(), 1);
    assert_eq!(
        *fresh_a.sent.lock().expect("sent"),
        vec!["ping after recovery"]
    );

    let dead_b = Arc::new(AliveAwareHandle::new(
        false,
        HibernatedRuntimeSnapshot::default(),
    ));
    registry.register(1, 9973, Arc::clone(&dead_b) as Arc<dyn AgentSessionHandle>);
    let fresh_b = Arc::new(AliveAwareHandle::new(
        true,
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory_b = Arc::new(RecoveryFactory::returning(
        Arc::clone(&fresh_b),
        Duration::ZERO,
    ));
    let issue = crate::db::issue_repository::IssueRepository::new(&conn)
        .find_by_id(10973)
        .expect("find issue")
        .expect("issue exists");
    let session = AgentSessionRepository::new(&conn)
        .find_by_id(9973)
        .expect("find session")
        .expect("session exists");
    let issue_svc = IssueService::new(
        crate::db::issue_repository::IssueRepository::new(&conn),
        crate::db::project_repository::ProjectRepository::new(&conn),
    );
    let world = minimal_completion_world(wd);
    let ctx = EffectContext {
        repo_path: temp.path().to_str().expect("utf8 path"),
        issue: &issue,
        session: &session,
        world: &world,
        agent_registry: &registry,
        secret_store: None,
    };
    let tx = Transition {
        new_state: CompletionState {
            phase: IssueCompletionPhase::AutoCommitting,
            ..CompletionState::detecting()
        },
        effects: vec![Effect::InjectCommitPrompt],
    };
    with_completion_broadcaster(&bc, || {
        with_completion_wake_factory(
            Arc::clone(&factory_b) as Arc<dyn AgentSessionProviderFactory>,
            || {
                CompletionFlow::new(&issue_svc)
                    .interpret_effects(&ctx, tx)
                    .expect("commit prompt recovers dead handle")
            },
        )
    });
    assert_eq!(dead_b.shutdown_count(), 1);
    assert_eq!(fresh_b.sent.lock().expect("sent").len(), 1);
}

#[test]
fn wake_and_apply_holds_lease_against_concurrent_eviction() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9974, Some("thr-9974"), &wd);
    let registry = AgentSessionRegistry::with_hibernation_config(SessionHibernationConfig {
        idle_ttl: Duration::ZERO,
        max_resident_sessions: 0,
        min_idle_before_overflow: Duration::ZERO,
        sweep_interval: Duration::from_secs(30),
    });
    let evict_reg = registry.clone();
    let evicted_during_op = Arc::new(Mutex::new(Vec::new()));
    let evicted_clone = Arc::clone(&evicted_during_op);
    let live = Arc::new(
        AliveAwareHandle::new(true, HibernatedRuntimeSnapshot::default()).with_on_set_model(
            move || {
                let evicted = evict_reg
                    .evict_idle_and_overflow_at(Instant::now() + Duration::from_secs(10), |_| {
                        Some("thr-9974".into())
                    });
                *evicted_clone.lock().expect("evicted") = evicted;
            },
        ),
    );
    registry.register(1, 9974, Arc::clone(&live) as Arc<dyn AgentSessionHandle>);
    let factory = RecoveryFactory::returning(Arc::clone(&live), Duration::ZERO);
    let svc = test_agent_session_service(&conn);
    let bc = AgentEventBroadcaster::new();
    let target = WakeTarget {
        service: &svc,
        data_dir: temp.path(),
        project_id: 1,
        session_id: 9974,
        agent_sessions: &registry,
        broadcaster: &bc,
        factory: &factory,
    };
    wake_and_apply(&target, |handle| handle.set_model("next-model".into()))
        .expect("wake_and_apply succeeds");
    assert!(evicted_during_op.lock().expect("evicted").is_empty());
    assert_eq!(live.shutdown_count(), 0);
    assert_eq!(*live.set_models.lock().expect("models"), vec!["next-model"]);
}
