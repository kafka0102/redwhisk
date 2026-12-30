use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use super::super::lifecycle::{inject_prompt_with_wake, InjectRuntimePorts, InjectWakePorts};
use super::super::transparent_wake::ensure_structured_handle_or_wake_with_factory;
use super::tests::test_agent_session_service;
use super::transparent_wake_tests::{seed_running_session, setup_file_db, wake_registry};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{
    AgentSessionError, AgentSessionHandle, HibernatedRuntimeSnapshot,
};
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
    AgentMessageAttachment, AgentPermissionDecision, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::completion_attempt::CompletionAttemptOption;
use crate::types::issue::IssueStatus;
use crate::types::issue_completion::{CloseoutAction, IssueCompletionPhase};
use crate::types::project::ProjectPrTarget;

struct SimpleHandle {
    alive: AtomicBool,
    sent: Mutex<Vec<String>>,
}

impl SimpleHandle {
    fn new(alive: bool) -> Self {
        Self {
            alive: AtomicBool::new(alive),
            sent: Mutex::new(Vec::new()),
        }
    }
}

impl AgentSessionHandle for SimpleHandle {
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
        self.alive.store(false, Ordering::Release);
    }
    fn thread_id(&self) -> Option<String> {
        Some("thr-starting".into())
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
        HibernatedRuntimeSnapshot::default()
    }
}

struct BlockingRecoveryFactory {
    calls: AtomicUsize,
    entered_tx: Mutex<Option<mpsc::Sender<()>>>,
    release_rx: Mutex<Option<mpsc::Receiver<()>>>,
    handle: Arc<SimpleHandle>,
}

impl BlockingRecoveryFactory {
    fn new(
        handle: Arc<SimpleHandle>,
        entered_tx: mpsc::Sender<()>,
        release_rx: mpsc::Receiver<()>,
    ) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            entered_tx: Mutex::new(Some(entered_tx)),
            release_rx: Mutex::new(Some(release_rx)),
            handle,
        }
    }
}

impl AgentSessionProviderFactory for BlockingRecoveryFactory {
    fn start(&self, req: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        self.calls.fetch_add(1, Ordering::AcqRel);
        if let Some(tx) = self.entered_tx.lock().expect("entered_tx").take() {
            let _ = tx.send(());
        }
        if let Some(rx) = self.release_rx.lock().expect("release_rx").take() {
            let _ = rx.recv_timeout(Duration::from_secs(5));
        }
        Ok(StartedSession {
            handle: Arc::clone(&self.handle) as Arc<dyn AgentSessionHandle>,
            thread_id: req.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

fn minimal_world(wd: String) -> CompletionWorld {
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

fn run_starting_wait_scenario(
    session_id: i64,
    waiter: impl FnOnce(
            std::path::PathBuf,
            crate::agent::session_registry::AgentSessionRegistry,
            AgentEventBroadcaster,
            Arc<BlockingRecoveryFactory>,
            Arc<SimpleHandle>,
        ) + Send
        + 'static,
) {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().to_path_buf();
    let conn = setup_file_db(&data_dir);
    let wd = data_dir.to_string_lossy().to_string();
    seed_running_session(&conn, session_id, Some(&format!("thr-{session_id}")), &wd);

    let registry = wake_registry();
    let dead = Arc::new(SimpleHandle::new(false));
    registry.register(1, session_id, dead);
    let fresh = Arc::new(SimpleHandle::new(true));
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let factory = Arc::new(BlockingRecoveryFactory::new(
        Arc::clone(&fresh),
        entered_tx,
        release_rx,
    ));
    let bc = AgentEventBroadcaster::new();

    let (t1_dir, t1_reg, t1_bc, t1_fac) = (
        data_dir.clone(),
        registry.clone(),
        bc.clone(),
        Arc::clone(&factory),
    );
    let t1 = std::thread::spawn(move || {
        let db = DatabaseConfig::new(&t1_dir).open().expect("t1 db");
        let svc = test_agent_session_service(&db.connection);
        ensure_structured_handle_or_wake_with_factory(
            &svc,
            &t1_dir,
            1,
            session_id,
            &t1_reg,
            &t1_bc,
            t1_fac.as_ref(),
        )
        .expect("t1 recovery succeeds")
        .handle()
        .clone()
    });

    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("t1 entered factory.start");
    assert!(registry.get(session_id).is_none());
    assert!(!registry.is_hibernated(session_id));
    assert!(registry.is_starting(session_id));

    let t2 = std::thread::spawn(move || waiter(data_dir, registry, bc, factory, fresh));
    // allow-test-sleep: let waiter thread reach wake_lock before releasing in-flight recovery
    std::thread::sleep(Duration::from_millis(80));
    release_tx.send(()).expect("release t1");

    let _h1 = t1.join().expect("join t1");
    t2.join().expect("join t2");
}

#[test]
fn starting_session_waits_for_inflight_recovery_across_all_three_wake_entries() {
    // 1. transparent_wake::ensure_structured_handle_or_wake_with_factory
    run_starting_wait_scenario(9981, |dir, reg, bc, fac, fresh| {
        let db = DatabaseConfig::new(&dir).open().expect("t2 db");
        let svc = test_agent_session_service(&db.connection);
        let lease = ensure_structured_handle_or_wake_with_factory(
            &svc,
            &dir,
            1,
            9981,
            &reg,
            &bc,
            fac.as_ref(),
        )
        .expect("t2 waits and reuses recovered handle");
        assert!(Arc::ptr_eq(
            lease.handle(),
            &(Arc::clone(&fresh) as Arc<dyn AgentSessionHandle>)
        ));
        assert_eq!(fac.calls.load(Ordering::Acquire), 1);
    });

    // 2. lifecycle::inject_prompt_with_wake
    run_starting_wait_scenario(9982, |dir, reg, bc, fac, fresh| {
        let db = DatabaseConfig::new(&dir).open().expect("t2 db");
        let svc = test_agent_session_service(&db.connection);
        let pty = PtySessionManager::new();
        inject_prompt_with_wake(
            "json",
            9982,
            "inject during starting",
            InjectRuntimePorts {
                pty: &pty,
                registry: &reg,
            },
            Some(InjectWakePorts {
                service: &svc,
                data_dir: &dir,
                project_id: 1,
                broadcaster: &bc,
                factory: fac.as_ref(),
            }),
        )
        .expect("inject waits for recovery");
        assert_eq!(
            *fresh.sent.lock().expect("sent"),
            vec!["inject during starting"]
        );
        assert_eq!(fac.calls.load(Ordering::Acquire), 1);
    });

    // 3. issue::completion::commit_prompt_wake (Effect::InjectCommitPrompt)
    run_starting_wait_scenario(9983, |dir, reg, bc, fac, fresh| {
        let db = DatabaseConfig::new(&dir).open().expect("t2 db");
        let issue = crate::db::issue_repository::IssueRepository::new(&db.connection)
            .find_by_id(10983)
            .expect("find issue")
            .expect("issue exists");
        let session = AgentSessionRepository::new(&db.connection)
            .find_by_id(9983)
            .expect("find session")
            .expect("session exists");
        let issue_svc = IssueService::new(
            crate::db::issue_repository::IssueRepository::new(&db.connection),
            crate::db::project_repository::ProjectRepository::new(&db.connection),
        );
        let world = minimal_world(dir.to_string_lossy().to_string());
        let ctx = EffectContext {
            repo_path: dir.to_str().expect("utf8 path"),
            issue: &issue,
            session: &session,
            world: &world,
            agent_registry: &reg,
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
                Arc::clone(&fac) as Arc<dyn AgentSessionProviderFactory>,
                || {
                    CompletionFlow::new(&issue_svc)
                        .interpret_effects(&ctx, tx)
                        .expect("commit prompt waits for recovery")
                },
            )
        });
        assert_eq!(fresh.sent.lock().expect("sent").len(), 1);
        assert_eq!(fac.calls.load(Ordering::Acquire), 1);
    });
}
