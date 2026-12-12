use std::path::Path;
use std::sync::Arc;

use rusqlite::{params, Connection};

use super::launch::OwnedWorktreeCleanupGuard;
use super::multi_session_launch::is_multi_session_launch;
use super::service::AgentSessionService;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionKind, StartAgentSessionInput,
    StartAgentSessionResult, WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::IssueStatus;

pub(super) struct OkHandle;

impl AgentSessionHandle for OkHandle {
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
        Some("thread-ok".to_string())
    }
}

pub(super) struct OkProviderFactory;

impl AgentSessionProviderFactory for OkProviderFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(OkHandle),
            thread_id: Some(format!("thread-{}", request.session_id)),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

pub(super) fn init_git_repo(repo_dir: &Path) {
    std::fs::create_dir_all(repo_dir).expect("create repo dir");
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.name", "Test"],
        vec!["config", "user.email", "test@redwhisk.local"],
        vec!["commit", "--allow-empty", "-m", "init"],
    ] {
        let status = std::process::Command::new("git")
            .args(&args)
            .current_dir(repo_dir)
            .status()
            .expect("git command");
        assert!(status.success(), "git {:?} failed", args);
    }
}

pub(super) fn setup_db(repo_path: &Path) -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1)",
        params![repo_path.to_string_lossy().to_string()],
    )
    .expect("project 1");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (2, 'Other', ?1, 1, 1)",
        params![format!("{}-other", repo_path.to_string_lossy())],
    )
    .expect("project 2");
    conn.execute(
        "INSERT INTO agent_profiles (
            id, name, agent_type, command, scope, project_id, mode, dangerous,
            default_skill, prompt_template, display_mode, del
         ) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 'json', 0)",
        [],
    )
    .expect("profile");
    conn
}

pub(super) fn seed_issue(conn: &Connection, project_id: i64, issue_id: i64, status: &str) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?2), ?3, '', ?4, 1, 1, 0)",
        params![issue_id, project_id, format!("Issue {issue_id}"), status],
    )
    .expect("seed issue");
}

pub(super) fn seed_session(
    conn: &Connection,
    session_id: i64,
    project_id: i64,
    issue_id: Option<i64>,
    status: &str,
    workflow_run_node_id: Option<&str>,
) {
    let kind = if issue_id.is_some() {
        "single_execution"
    } else {
        "standalone"
    };
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            log_path, display_mode, session_kind, workflow_run_node_id,
            list_inserted_at, last_active_at, started_at, del
         ) VALUES (
            ?1, ?2, (SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = ?2),
            ?3, 101, ?4, 'none', '/tmp', 'codex', 'prompt', 'current_branch',
            '/tmp/test.jsonl', 'json', ?5, ?6, 100, 100, 100, 0
         )",
        params![
            session_id,
            project_id,
            issue_id,
            status,
            kind,
            workflow_run_node_id
        ],
    )
    .expect("seed session");
}

pub(super) fn make_service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

pub(super) fn base_input(issue_id: i64) -> StartAgentSessionInput {
    StartAgentSessionInput {
        project_id: 1,
        issue_id,
        agent_profile_id: 101,
        prompt_snapshot: "run task".to_string(),
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        ..Default::default()
    }
}

pub(super) fn start_structured_issue_with_factory(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    input: StartAgentSessionInput,
    agent_registry: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    factory: &dyn AgentSessionProviderFactory,
) -> Result<StartAgentSessionResult, CommandError> {
    let project_id = input.project_id;
    let launch = service.prepare_issue_session_launch(data_dir, &input, None)?;
    let mut worktree_cleanup = OwnedWorktreeCleanupGuard::new(service, project_id, &launch);
    let result = service.start_structured_issue_agent_session(
        data_dir,
        input,
        launch,
        agent_registry,
        broadcaster,
        factory,
    );
    if result.is_ok() {
        worktree_cleanup.disarm();
    }
    result
}

#[test]
fn is_multi_session_launch_returns_false_for_default_single_execution() {
    assert!(!is_multi_session_launch(&base_input(10)));
    assert!(!is_multi_session_launch(&StartAgentSessionInput {
        session_kind: Some(AgentSessionKind::SingleExecution),
        ..base_input(10)
    }));
}

#[test]
fn is_multi_session_launch_triggers_on_non_single_execution_kind_only() {
    assert!(is_multi_session_launch(&StartAgentSessionInput {
        session_kind: Some(AgentSessionKind::Subagent),
        ..base_input(10)
    }));
    assert!(is_multi_session_launch(&StartAgentSessionInput {
        session_kind: Some(AgentSessionKind::WorkflowNode),
        ..base_input(10)
    }));
}

#[test]
fn is_multi_session_launch_triggers_on_parent_session_id_only() {
    assert!(is_multi_session_launch(&StartAgentSessionInput {
        parent_session_id: Some(42),
        ..base_input(10)
    }));
}

#[test]
fn is_multi_session_launch_triggers_on_workflow_run_node_id_only() {
    assert!(is_multi_session_launch(&StartAgentSessionInput {
        workflow_run_node_id: Some("node-review".to_string()),
        ..base_input(10)
    }));
}

#[test]
fn is_multi_session_launch_treats_blank_workflow_run_node_id_as_none() {
    assert!(!is_multi_session_launch(&StartAgentSessionInput {
        workflow_run_node_id: Some("   ".to_string()),
        ..base_input(10)
    }));
}

#[test]
fn is_multi_session_launch_triggers_on_reuse_existing_worktree_only() {
    assert!(is_multi_session_launch(&StartAgentSessionInput {
        reuse_existing_worktree: true,
        ..base_input(10)
    }));
}

#[test]
fn multi_session_launch_allows_running_and_review_and_rejects_other_non_backlog_stages() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    for (idx, status) in ["planning", "blocked", "cancelled", "completed"]
        .into_iter()
        .enumerate()
    {
        let issue_id = 10 + idx as i64;
        seed_issue(&conn, 1, issue_id, status);
        let err = start_structured_issue_with_factory(
            &svc,
            &data_dir,
            StartAgentSessionInput {
                session_kind: Some(AgentSessionKind::WorkflowNode),
                workflow_run_node_id: Some(format!("node-{status}")),
                ..base_input(issue_id)
            },
            &registry,
            &broadcaster,
            &OkProviderFactory,
        )
        .expect_err("non-startable stage must reject even in multi-session mode");
        assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(err.reason.as_deref(), Some("onlyBacklogCanStart"));
    }

    seed_issue(&conn, 1, 20, "running");
    seed_session(&conn, 200, 1, Some(20), "running", Some("node-a"));
    let running_ok = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("node-b".to_string()),
            ..base_input(20)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("running issue should allow multi-session launch");
    let created = AgentSessionRepository::new(&conn)
        .find_by_id(running_ok.session_id)
        .expect("find")
        .expect("record");
    assert_eq!(created.session_kind, AgentSessionKind::WorkflowNode);
    assert_eq!(created.workflow_run_node_id.as_deref(), Some("node-b"));
    let running_actions = EventRepository::new(&conn)
        .list_issue_actions(20)
        .expect("actions");
    assert!(running_actions[0]
        .payload_json
        .contains("\"fromStatus\":\"running\""));

    seed_issue(&conn, 1, 21, "review");
    seed_session(&conn, 250, 1, Some(21), "closed", Some("node-a"));
    let review_ok = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            reuse_existing_worktree: true,
            ..base_input(21)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("review issue should allow multi-session launch");
    assert!(review_ok.session_id > 0);
    let issue_after = IssueRepository::new(&conn)
        .find_by_id(21)
        .expect("find")
        .expect("issue");
    assert_eq!(issue_after.status, IssueStatus::Running);
    let review_actions = EventRepository::new(&conn)
        .list_issue_actions(21)
        .expect("actions");
    assert!(review_actions[0]
        .payload_json
        .contains("\"fromStatus\":\"review\""));
}

#[test]
fn default_single_execution_rejects_running_and_review_without_multi_session_flags() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    for (issue_id, status) in [(26, "running"), (27, "review")] {
        seed_issue(&conn, 1, issue_id, status);
        let err = start_structured_issue_with_factory(
            &svc,
            &data_dir,
            base_input(issue_id),
            &registry,
            &broadcaster,
            &OkProviderFactory,
        )
        .expect_err("default single execution must reject running/review");
        assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(err.reason.as_deref(), Some("onlyBacklogCanStart"));
    }
}

#[test]
fn multi_session_launch_validates_parent_session_not_found_and_mismatch() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    seed_issue(&conn, 1, 30, "running");
    seed_issue(&conn, 1, 31, "running");
    seed_issue(&conn, 2, 32, "running");
    seed_session(&conn, 301, 2, Some(32), "running", None);
    seed_session(&conn, 302, 1, Some(31), "running", None);
    seed_session(&conn, 303, 1, None, "running", None);

    for (parent_id, expected_reason) in [
        (9999, "parentSessionNotFound"),
        (301, "parentSessionNotFound"),
        (302, "parentSessionMismatch"),
        (303, "parentSessionMismatch"),
    ] {
        let err = start_structured_issue_with_factory(
            &svc,
            &data_dir,
            StartAgentSessionInput {
                parent_session_id: Some(parent_id),
                ..base_input(30)
            },
            &registry,
            &broadcaster,
            &OkProviderFactory,
        )
        .expect_err("invalid parent_session_id must fail");
        assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
        assert_eq!(err.reason.as_deref(), Some(expected_reason));
    }
}

#[test]
fn multi_session_launch_dedupes_active_workflow_run_node_id_and_allows_rework_after_close() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    seed_issue(&conn, 1, 40, "running");
    seed_session(&conn, 401, 1, Some(40), "running", Some("node-impl"));

    let dup_err = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("node-impl".to_string()),
            ..base_input(40)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect_err("duplicate active workflow_run_node_id must fail");
    assert_eq!(dup_err.code, CommandErrorCode::AgentSessionAlreadyExists);

    conn.execute(
        "UPDATE agent_sessions SET status = 'closed', closed_at = 200 WHERE id = 401",
        [],
    )
    .expect("close session");

    let rework = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("node-impl".to_string()),
            ..base_input(40)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("closed workflow node should allow rework");
    assert_ne!(rework.session_id, 401);
}
