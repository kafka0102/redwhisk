use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use super::super::transparent_wake::{
    wake_and_apply, wake_and_set_effort, wake_and_set_mode, wake_and_set_model, WakeTarget,
};
use super::tests::{setup_session_list_database, test_agent_session_service};
use super::transparent_wake_tests::{
    hibernate_session, seed_running_session, wake_registry, FakeWakeFactory, FakeWakeHandle,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::HibernatedRuntimeSnapshot;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_session_repository::AgentSessionRepository;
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
    AgentSessionPromptKind, InjectAgentSessionPromptInput, SendAgentMessageInput, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::completion_attempt::CompletionAttemptOption;
use crate::types::issue::IssueStatus;
use crate::types::issue_completion::{CloseoutAction, IssueCompletionPhase};
use crate::types::project::ProjectPrTarget;

fn completion_world(wd: String) -> CompletionWorld {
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
fn steer_and_cancel_on_hibernated_do_not_wake() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9106, Some("thr-9106"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9106,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let svc = test_agent_session_service(&conn);

    let steer_err = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 9106,
                message: "follow up".into(),
                attachments: Vec::new(),
            },
            &registry,
            &AgentSkillIndex::default(),
        )
        .expect_err("steer must return NoSteerableTurn");
    assert_eq!(steer_err.reason.as_deref(), Some("noSteerableTurn"));
    assert!(registry.is_hibernated(9106));
    assert!(registry.get(9106).is_none());

    let mut events = Vec::new();
    super::super::cancel_turn::execute_cancel_agent_turn(&conn, &registry, 1, 9106, |event| {
        events.push(event);
    })
    .expect("cancel self-heals without waking");
    assert_eq!(events.len(), 1);
    assert!(registry.is_hibernated(9106));
    assert!(registry.get(9106).is_none());

    // Live handle still routes through steer_turn instead of hitting the hibernated guard.
    let live = Arc::new(FakeWakeHandle::new(
        Some("thr-9106"),
        HibernatedRuntimeSnapshot::default(),
    ));
    registry.register(1, 9106, live);
    let live_steer_err = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 9106,
                message: "live follow up".into(),
                attachments: Vec::new(),
            },
            &registry,
            &AgentSkillIndex::default(),
        )
        .expect_err("default FakeWakeHandle returns NoSteerableTurn from steer_turn");
    assert_eq!(live_steer_err.reason.as_deref(), Some("noSteerableTurn"));
    assert!(!registry.is_hibernated(9106));
}

#[test]
fn hibernated_send_and_inject_wake_and_dispatch_prompt() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9107, Some("thr-9107"), &wd);
    seed_running_session(&conn, 9108, Some("thr-9108"), &wd);
    let registry = wake_registry();
    let snap = HibernatedRuntimeSnapshot {
        mode_id: Some("full-access".into()),
        model: Some("model-b".into()),
        effort: Some("high".into()),
        last_known_cwd: None,
    };
    hibernate_session(&registry, 9107, snap.clone(), Duration::from_secs(1));
    hibernate_session(&registry, 9108, snap, Duration::from_secs(1));
    let svc = test_agent_session_service(&conn);
    let bc = AgentEventBroadcaster::new();

    let h_send = Arc::new(FakeWakeHandle::new(
        Some("thr-9107"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let f_send = FakeWakeFactory::returning(Arc::clone(&h_send));
    svc.send_agent_message_with_wake_and_factory(
        SendAgentMessageInput {
            project_id: 1,
            session_id: 9107,
            message: "hello wake".into(),
            attachments: Vec::new(),
        },
        temp.path(),
        &registry,
        &bc,
        &AgentSkillIndex::default(),
        &f_send,
    )
    .expect("send wakes hibernated session");
    assert_eq!(*h_send.sent.lock().expect("sent"), vec!["hello wake"]);
    assert_eq!(
        *h_send.set_modes.lock().expect("modes"),
        vec!["full-access"]
    );
    assert_eq!(*h_send.set_models.lock().expect("models"), vec!["model-b"]);
    assert_eq!(
        *h_send.set_efforts.lock().expect("efforts"),
        vec![Some("high".into())]
    );

    let h_inject = Arc::new(FakeWakeHandle::new(
        Some("thr-9108"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let f_inject = FakeWakeFactory::returning(Arc::clone(&h_inject));
    svc.inject_session_prompt_with_wake_and_factory(
        InjectAgentSessionPromptInput {
            project_id: 1,
            session_id: 9108,
            prompt: "inject wake".into(),
            kind: AgentSessionPromptKind::FollowUp,
        },
        temp.path(),
        &PtySessionManager::new(),
        &registry,
        &bc,
        &f_inject,
    )
    .expect("inject wakes hibernated session");
    assert_eq!(*h_inject.sent.lock().expect("sent"), vec!["inject wake"]);
}

#[test]
fn inject_prompt_rejects_empty_prompt_and_non_hibernated_miss_without_waking() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9120, Some("thr-9120"), &wd);
    seed_running_session(&conn, 9121, Some("thr-9121"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9120,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let svc = test_agent_session_service(&conn);
    let bc = AgentEventBroadcaster::new();
    let factory = FakeWakeFactory::failing("must not spawn");

    let empty_err = svc
        .inject_session_prompt_with_wake_and_factory(
            InjectAgentSessionPromptInput {
                project_id: 1,
                session_id: 9120,
                prompt: "   ".into(),
                kind: AgentSessionPromptKind::FollowUp,
            },
            temp.path(),
            &PtySessionManager::new(),
            &registry,
            &bc,
            &factory,
        )
        .expect_err("empty prompt must fail before waking");
    assert_eq!(empty_err.reason.as_deref(), Some("injectedPromptRequired"));
    assert!(registry.is_hibernated(9120));

    let miss_err = svc
        .inject_session_prompt_with_wake_and_factory(
            InjectAgentSessionPromptInput {
                project_id: 1,
                session_id: 9121,
                prompt: "valid".into(),
                kind: AgentSessionPromptKind::FollowUp,
            },
            temp.path(),
            &PtySessionManager::new(),
            &registry,
            &bc,
            &factory,
        )
        .expect_err("miss must preserve notRunningForInject");
    assert_eq!(miss_err.reason.as_deref(), Some("notRunningForInject"));
    assert_eq!(factory.calls.load(Ordering::Acquire), 0);
}

#[test]
fn effect_inject_commit_prompt_wakes_hibernated_and_guards_missing_broadcaster() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9109, Some("thr-9109"), &wd);
    let registry = wake_registry();
    hibernate_session(
        &registry,
        9109,
        HibernatedRuntimeSnapshot::default(),
        Duration::from_secs(1),
    );
    let issue = crate::db::issue_repository::IssueRepository::new(&conn)
        .find_by_id(10109)
        .expect("find issue")
        .expect("issue exists");
    let session = AgentSessionRepository::new(&conn)
        .find_by_id(9109)
        .expect("find session")
        .expect("session exists");
    let issue_svc = IssueService::new(
        crate::db::issue_repository::IssueRepository::new(&conn),
        crate::db::project_repository::ProjectRepository::new(&conn),
    );
    let world = completion_world(wd);
    let ctx = EffectContext {
        repo_path: temp.path().to_str().expect("utf8 path"),
        issue: &issue,
        session: &session,
        world: &world,
        agent_registry: &registry,
        secret_store: None,
    };
    let make_tx = || Transition {
        new_state: CompletionState {
            phase: IssueCompletionPhase::AutoCommitting,
            ..CompletionState::detecting()
        },
        effects: vec![Effect::InjectCommitPrompt],
    };

    let no_bc = CompletionFlow::new(&issue_svc)
        .interpret_effects(&ctx, make_tx())
        .err()
        .expect("hibernated effect without broadcaster must fail explicitly");
    assert_eq!(no_bc.reason.as_deref(), Some("noStructuredSession"));
    assert!(registry.is_hibernated(9109));

    let resumed = Arc::new(FakeWakeHandle::new(
        Some("thr-9109"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let factory = Arc::new(FakeWakeFactory::returning(Arc::clone(&resumed)));
    let bc = AgentEventBroadcaster::new();
    with_completion_broadcaster(&bc, || {
        with_completion_wake_factory(
            Arc::clone(&factory) as Arc<dyn AgentSessionProviderFactory>,
            || {
                CompletionFlow::new(&issue_svc)
                    .interpret_effects(&ctx, make_tx())
                    .expect("effect wake must succeed")
            },
        )
    });
    assert_eq!(resumed.sent.lock().expect("sent").len(), 1);
    assert_eq!(factory.calls.load(Ordering::Acquire), 1);
}

#[test]
fn wake_config_helpers_reject_miss_and_wake_hibernated_sessions() {
    let temp = tempfile::tempdir().expect("temp dir");
    let conn = setup_session_list_database();
    let wd = temp.path().to_string_lossy().to_string();
    seed_running_session(&conn, 9401, Some("thr-9401"), &wd);
    seed_running_session(&conn, 9402, Some("thr-9402"), &wd);
    seed_running_session(&conn, 9403, Some("thr-9403"), &wd);
    seed_running_session(&conn, 9404, Some("thr-9404"), &wd);
    let registry = wake_registry();
    let svc = test_agent_session_service(&conn);
    let bc = AgentEventBroadcaster::new();

    assert_eq!(
        wake_and_set_model(&svc, temp.path(), 1, 9401, "m".into(), &registry, &bc)
            .expect_err("model miss")
            .reason
            .as_deref(),
        Some("noStructuredSession")
    );
    assert_eq!(
        wake_and_set_effort(
            &svc,
            temp.path(),
            1,
            9401,
            Some("high".into()),
            &registry,
            &bc
        )
        .expect_err("effort miss")
        .reason
        .as_deref(),
        Some("noStructuredSession")
    );
    assert_eq!(
        wake_and_set_mode(&svc, temp.path(), 1, 9401, "auto", &registry, &bc)
            .expect_err("mode miss")
            .reason
            .as_deref(),
        Some("noStructuredSession")
    );

    for sid in [9402, 9403, 9404] {
        hibernate_session(
            &registry,
            sid,
            HibernatedRuntimeSnapshot::default(),
            Duration::from_secs(1),
        );
    }
    let hm = Arc::new(FakeWakeHandle::new(
        Some("thr-9402"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let fm = FakeWakeFactory::returning(Arc::clone(&hm));
    wake_and_apply(
        &WakeTarget {
            service: &svc,
            data_dir: temp.path(),
            project_id: 1,
            session_id: 9402,
            agent_sessions: &registry,
            broadcaster: &bc,
            factory: &fm,
        },
        |handle| handle.set_model("gpt-5".into()),
    )
    .expect("wake set model");
    assert_eq!(*hm.set_models.lock().expect("models"), vec!["gpt-5"]);

    let he = Arc::new(FakeWakeHandle::new(
        Some("thr-9403"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let fe = FakeWakeFactory::returning(Arc::clone(&he));
    wake_and_apply(
        &WakeTarget {
            service: &svc,
            data_dir: temp.path(),
            project_id: 1,
            session_id: 9403,
            agent_sessions: &registry,
            broadcaster: &bc,
            factory: &fe,
        },
        |handle| handle.set_effort(Some("high".into())),
    )
    .expect("wake set effort");
    assert_eq!(
        *he.set_efforts.lock().expect("efforts"),
        vec![Some("high".into())]
    );

    let hmd = Arc::new(FakeWakeHandle::new(
        Some("thr-9404"),
        HibernatedRuntimeSnapshot::default(),
    ));
    let fmd = FakeWakeFactory::returning(Arc::clone(&hmd));
    wake_and_apply(
        &WakeTarget {
            service: &svc,
            data_dir: temp.path(),
            project_id: 1,
            session_id: 9404,
            agent_sessions: &registry,
            broadcaster: &bc,
            factory: &fmd,
        },
        |handle| handle.set_mode("full-access"),
    )
    .expect("wake set mode");
    assert_eq!(*hmd.set_modes.lock().expect("modes"), vec!["full-access"]);
}
