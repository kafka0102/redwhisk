use std::sync::Arc;

use rusqlite::{params, Connection};

use super::display_mode_switch::NativeSessionHomes;
use super::service::AgentSessionService;
use super::workspace_checkout_filter::reserved_worktree_branch;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::AgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionStatus, ResumeAgentSessionInput,
    StartAgentSessionInput, SwitchAgentSessionDisplayModeInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::IssueStatus;

struct StubHandle {
    thread_id: Option<String>,
}

impl AgentSessionHandle for StubHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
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
    fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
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
        self.thread_id.clone()
    }
}

struct NoopProviderFactory;
impl AgentSessionProviderFactory for NoopProviderFactory {
    fn start(
        &self,
        _request: crate::agent::provider_factory::AgentSessionStartRequest,
    ) -> Result<
        crate::agent::provider_factory::StartedSession,
        crate::agent::session_handle::AgentSessionError,
    > {
        unreachable!("test should reject before spawning provider")
    }
}

fn setup_session_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1)",
        params![std::env::temp_dir().to_string_lossy().to_string()],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn
}

fn session_service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

fn seed_issue_and_session(
    conn: &Connection,
    session_id: i64,
    issue_id: i64,
    issue_status: &str,
    session_status: &str,
) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, 1, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = 1), ?2, '', ?3, 1, 1, 0)",
        params![issue_id, format!("Issue {issue_id}"), issue_status],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, issue_id, title, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            workspace_path, log_path, list_inserted_at, last_active_at, started_at, closed_at, del
         ) VALUES (
            ?1, 1, (SELECT COALESCE(MAX(number), 0) + 1 FROM agent_sessions WHERE project_id = 1),
            ?2, NULL, 101, ?3, 'none', ?4, '', '', 'current_branch',
            ?4, ?5, 100, 100, 100, 200, 0
         )",
        params![
            session_id,
            issue_id,
            session_status,
            std::env::temp_dir().to_string_lossy().to_string(),
            format!("/tmp/redwhisk-seven-stage-{session_id}.jsonl"),
        ],
    )
    .expect("session");
}

#[test]
fn start_agent_session_rejects_blocked_and_cancelled_in_tui_and_json_paths() {
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    std::fs::create_dir_all(&repo_dir).expect("repo dir");
    for args in [
        vec!["init"],
        vec!["config", "user.name", "Test"],
        vec!["config", "user.email", "test@redwhisk.local"],
        vec!["commit", "--allow-empty", "-m", "init"],
    ] {
        let status = std::process::Command::new("git")
            .args(&args)
            .current_dir(&repo_dir)
            .status()
            .expect("git");
        assert!(status.success());
    }
    let conn = setup_session_db();
    conn.execute(
        "UPDATE projects SET repo_path = ?1 WHERE id = 1",
        params![repo_dir.to_string_lossy().to_string()],
    )
    .expect("update repo_path");
    conn.execute(
        "INSERT INTO agent_profiles (
            id, name, agent_type, command, scope, project_id, mode, dangerous,
            default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (
            102, 'Codex TUI', 'codex', 'codex', 'project', 1, 'full-auto', 1,
            '', '', 0, 'tui', 1
         )",
        [],
    )
    .expect("tui profile");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let svc = session_service(&conn);

    for (idx, status) in ["blocked", "cancelled"].iter().enumerate() {
        let issue_id = 300 + idx as i64;
        conn.execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (?1, 1, ?2, ?3, '', ?4, 1, 1, 0)",
            params![issue_id, idx as i64 + 10, format!("Issue {status}"), status],
        )
        .expect("insert issue");

        for profile_id in [101_i64, 102] {
            let err = svc
                .start_agent_session_with_runtime(
                    temp.path(),
                    StartAgentSessionInput {
                        project_id: 1,
                        issue_id,
                        agent_profile_id: profile_id,
                        prompt_snapshot: "do work".to_string(),
                        workflow_skill_name: None,
                        workspace_mode: Some(WorkspaceMode::CurrentBranch),
                        target_branch: None,
                        worktree_setup_command: None,
                        model: None,
                        ..Default::default()
                    },
                    &pty,
                    &registry,
                    &broadcaster,
                )
                .expect_err("non-backlog issue must not start");
            assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
            assert_eq!(err.reason.as_deref(), Some("onlyBacklogCanStart"));
        }
    }
}

#[test]
fn start_agent_session_allows_planning_issue_in_tui_and_json_paths() {
    let conn = setup_session_db();
    conn.execute(
        "INSERT INTO agent_profiles (
            id, name, agent_type, command, scope, project_id, mode, dangerous,
            default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (
            102, 'Codex TUI', 'codex', 'codex', 'project', 1, 'full-auto', 1,
            '', '', 0, 'tui', 1
         )",
        [],
    )
    .expect("tui profile");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (350, 1, 50, 'Planning Issue', '', 'planning', 1, 1, 0)",
        [],
    )
    .expect("insert planning issue");

    let svc = session_service(&conn);
    for profile_id in [101_i64, 102] {
        let input = StartAgentSessionInput {
            project_id: 1,
            issue_id: 350,
            agent_profile_id: profile_id,
            prompt_snapshot: "do work".to_string(),
            workspace_mode: Some(WorkspaceMode::CurrentBranch),
            ..Default::default()
        };
        let validated =
            super::multi_session_launch::validate_issue_session_launch_policy(&svc, &input)
                .expect("planning issue must pass launch policy for both TUI and JSON");
        assert_eq!(validated.previous_issue_status, IssueStatus::Planning);
    }
}

#[test]
fn resume_agent_session_allows_blocked_and_advances_to_running_and_rejects_planning_and_cancelled()
{
    let conn = setup_session_db();
    seed_issue_and_session(&conn, 801, 81, "blocked", "stopped");
    seed_issue_and_session(&conn, 802, 82, "planning", "stopped");
    seed_issue_and_session(&conn, 803, 83, "cancelled", "stopped");
    let svc = session_service(&conn);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let pty = PtySessionManager::new();

    registry.register(
        1,
        801,
        Arc::new(StubHandle {
            thread_id: Some("thread-blocked".into()),
        }),
    );
    let resumed = svc
        .resume_agent_session(
            std::env::temp_dir().as_path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 801,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("blocked issue must allow resume");
    assert_eq!(resumed.session_id, 801);
    assert_eq!(resumed.thread_id, "thread-blocked");
    let updated_issue = IssueRepository::new(&conn)
        .find_by_id(81)
        .expect("find")
        .expect("exists");
    assert_eq!(updated_issue.status, IssueStatus::Running);
    let action_payload: String = conn
        .query_row(
            "SELECT payload_json FROM issue_actions WHERE issue_id = 81 AND action_type = 'issue_status_changed'",
            [],
            |r| r.get(0),
        )
        .expect("action");
    let action_json: serde_json::Value = serde_json::from_str(&action_payload).expect("json");
    assert_eq!(action_json["fromStatus"], "blocked");
    assert_eq!(action_json["toStatus"], "running");

    let planning_err = svc
        .resume_agent_session(
            std::env::temp_dir().as_path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 802,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect_err("planning issue must reject resume");
    assert_eq!(
        planning_err.reason.as_deref(),
        Some("planningIssueSessionCannotRun")
    );

    let cancelled_err = svc
        .resume_agent_session(
            std::env::temp_dir().as_path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 803,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect_err("cancelled issue must reject resume");
    assert_eq!(
        cancelled_err.reason.as_deref(),
        Some("cancelledIssueSessionCannotRun")
    );
}

#[test]
fn display_mode_switch_allows_blocked_and_rejects_planning_and_cancelled() {
    let conn = setup_session_db();
    seed_issue_and_session(&conn, 901, 91, "blocked", "stopped");
    seed_issue_and_session(&conn, 902, 92, "planning", "stopped");
    seed_issue_and_session(&conn, 903, 93, "cancelled", "closed");
    let svc = session_service(&conn);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let pty = PtySessionManager::new();
    let factory = NoopProviderFactory;

    // Blocked passes issue status check and reaches missingResumeSessionId.
    let blocked_err = svc
        .switch_agent_session_display_mode(
            std::env::temp_dir().as_path(),
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id: 901,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes::default(),
        )
        .expect_err("no provider session id");
    assert_eq!(
        blocked_err.reason.as_deref(),
        Some("missingResumeSessionId")
    );

    for session_id in [902_i64, 903] {
        let err = svc
            .switch_agent_session_display_mode(
                std::env::temp_dir().as_path(),
                SwitchAgentSessionDisplayModeInput {
                    project_id: 1,
                    session_id,
                },
                &registry,
                &broadcaster,
                &pty,
                &factory,
                NativeSessionHomes::default(),
            )
            .expect_err("planning/cancelled must reject display mode switch");
        assert_eq!(err.reason.as_deref(), Some("issueNotSwitchable"));
    }
}

#[test]
fn workspace_checkout_filter_releases_cancelled_closed_worktree_branch() {
    assert_eq!(
        reserved_worktree_branch(
            WorkspaceMode::Worktree,
            WorktreeOwner::Redwhisk,
            &AgentSessionStatus::Closed,
            Some(&IssueStatus::Cancelled),
            Some("issue-cancelled-redwhisk"),
        ),
        None
    );
    assert_eq!(
        reserved_worktree_branch(
            WorkspaceMode::Worktree,
            WorktreeOwner::Redwhisk,
            &AgentSessionStatus::Stopped,
            Some(&IssueStatus::Blocked),
            Some("issue-blocked-redwhisk"),
        ),
        Some("issue-blocked-redwhisk")
    );
    assert_eq!(
        reserved_worktree_branch(
            WorkspaceMode::Worktree,
            WorktreeOwner::Redwhisk,
            &AgentSessionStatus::Closed,
            Some(&IssueStatus::Planning),
            Some("issue-planning-redwhisk"),
        ),
        Some("issue-planning-redwhisk")
    );
}
