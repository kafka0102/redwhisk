use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::features::agent_session::standalone_commands::STANDALONE_SESSION_START_PROGRESS_EVENT;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, IssueSessionStartProgressPhase,
    StandaloneSessionStartProgressEvent, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandError;

struct FakeFactory;

impl AgentSessionProviderFactory for FakeFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(FakeHandle),
            thread_id: Some("thread-progress-1".to_string()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct FakeHandle;

impl AgentSessionHandle for FakeHandle {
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
        Some("thread-progress-1".to_string())
    }
}

fn run_git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn setup_progress_env() -> (TempDir, std::path::PathBuf, Database) {
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    fs::create_dir_all(&repo).expect("create repo");
    run_git(&repo, &["init"]);
    run_git(&repo, &["config", "user.email", "redwhisk@example.test"]);
    run_git(&repo, &["config", "user.name", "RedWhisk Test"]);
    run_git(&repo, &["checkout", "-b", "main"]);
    fs::write(repo.join("README.md"), "base\n").expect("write readme");
    run_git(&repo, &["add", "README.md"]);
    run_git(&repo, &["commit", "-m", "initial"]);

    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo.to_string_lossy().to_string()],
        )
        .expect("insert project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex JSON', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert profile");
    (temp, data_dir, database)
}

fn build_service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

fn run_launch_and_capture(
    workspace_mode: WorkspaceMode,
    worktree_setup_command: Option<&str>,
    request_id: Option<&str>,
) -> (
    Result<(), CommandError>,
    Vec<StandaloneSessionStartProgressEvent>,
) {
    let (_temp, data_dir, database) = setup_progress_env();
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let events = Arc::new(Mutex::new(Vec::<StandaloneSessionStartProgressEvent>::new()));
    let events_sink = Arc::clone(&events);
    let sink = move |event: StandaloneSessionStartProgressEvent| {
        events_sink.lock().unwrap().push(event);
    };

    let result = service
        .start_standalone_agent_session_with_runtime_progress(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(workspace_mode),
                target_branch: (workspace_mode == WorkspaceMode::Worktree)
                    .then(|| "main".to_string()),
                worktree_setup_command: worktree_setup_command.map(str::to_string),
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: request_id.map(str::to_string),
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &FakeFactory,
            Some(&sink),
        )
        .map(|_| ());
    let recorded = events.lock().unwrap().clone();
    (result, recorded)
}

#[test]
fn worktree_mode_with_setup_command_emits_progress_phases_in_order() {
    let (result, recorded) = run_launch_and_capture(
        WorkspaceMode::Worktree,
        Some("touch setup_ran.txt"),
        Some("req-wt-setup"),
    );
    result.expect("start standalone with setup command");
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0].request_id, "req-wt-setup");
    assert_eq!(recorded[0].project_id, 1);
    assert_eq!(
        recorded[0].phase,
        IssueSessionStartProgressPhase::CreatingWorktree
    );
    assert!(recorded[0]
        .command
        .as_deref()
        .is_some_and(|cmd| cmd.starts_with("git worktree add -B ") && cmd.ends_with(" main")));
    assert_eq!(
        recorded[1..],
        [
            StandaloneSessionStartProgressEvent {
                request_id: "req-wt-setup".to_string(),
                project_id: 1,
                phase: IssueSessionStartProgressPhase::RunningSetupCommand,
                command: Some("touch setup_ran.txt".to_string()),
            },
            StandaloneSessionStartProgressEvent {
                request_id: "req-wt-setup".to_string(),
                project_id: 1,
                phase: IssueSessionStartProgressPhase::StartingSession,
                command: None,
            },
        ]
    );
}

#[test]
fn worktree_mode_without_setup_command_skips_running_setup_command_phase() {
    let (result, recorded) = run_launch_and_capture(
        WorkspaceMode::Worktree,
        Some("   "),
        Some("req-wt-no-setup"),
    );
    result.expect("start standalone without setup command");
    let phases: Vec<IssueSessionStartProgressPhase> = recorded.iter().map(|e| e.phase).collect();
    assert_eq!(
        phases,
        vec![
            IssueSessionStartProgressPhase::CreatingWorktree,
            IssueSessionStartProgressPhase::StartingSession,
        ]
    );
}

#[test]
fn current_branch_mode_emits_starting_session_only() {
    let (result, recorded) = run_launch_and_capture(
        WorkspaceMode::CurrentBranch,
        Some("echo ignored"),
        Some("req-current"),
    );
    result.expect("start standalone current branch");
    assert_eq!(
        recorded,
        vec![StandaloneSessionStartProgressEvent {
            request_id: "req-current".to_string(),
            project_id: 1,
            phase: IssueSessionStartProgressPhase::StartingSession,
            command: None,
        }]
    );
}

#[test]
fn omitted_or_blank_request_id_does_not_emit_progress_events() {
    for request_id in [None, Some("   ")] {
        let (result, recorded) =
            run_launch_and_capture(WorkspaceMode::Worktree, Some("touch ok.txt"), request_id);
        result.expect("start without non-empty request_id");
        assert!(
            recorded.is_empty(),
            "omitted or blank request_id must not emit progress events"
        );
    }
}

#[test]
fn worktree_setup_failure_stops_before_starting_session() {
    let (result, recorded) = run_launch_and_capture(
        WorkspaceMode::Worktree,
        Some("exit 1"),
        Some("req-fail-setup"),
    );
    let err = result.expect_err("failing setup command must return error");
    assert!(!err.message.is_empty());
    let phases: Vec<IssueSessionStartProgressPhase> = recorded.iter().map(|e| e.phase).collect();
    assert_eq!(
        phases,
        vec![
            IssueSessionStartProgressPhase::CreatingWorktree,
            IssueSessionStartProgressPhase::RunningSetupCommand,
        ]
    );
}

#[test]
fn event_constant_and_dto_serialize_as_expected() {
    assert_eq!(
        STANDALONE_SESSION_START_PROGRESS_EVENT,
        "standalone-session-start-progress"
    );
    let event = StandaloneSessionStartProgressEvent {
        request_id: "req-1".to_string(),
        project_id: 7,
        phase: IssueSessionStartProgressPhase::RunningSetupCommand,
        command: None,
    };
    let json = serde_json::to_value(&event).expect("serialize");
    assert_eq!(
        json,
        serde_json::json!({
            "requestId": "req-1",
            "projectId": 7,
            "phase": "running_setup_command",
        })
    );
    let parsed: StartStandaloneAgentSessionInput = serde_json::from_value(serde_json::json!({
        "projectId": 1,
        "agentProfileId": 2
    }))
    .expect("deserialize without requestId");
    assert_eq!(parsed.request_id, None);
}
