use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionStatus, DeleteAgentSessionInput,
    StartStandaloneAgentSessionInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

struct FakeFactory {
    sends: Arc<AtomicUsize>,
    fail_start: bool,
}

impl AgentSessionProviderFactory for FakeFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        if self.fail_start {
            return Err(AgentSessionError::Protocol("boom".to_string()));
        }
        Ok(StartedSession {
            handle: Arc::new(FakeHandle {
                sends: Arc::clone(&self.sends),
            }),
            thread_id: Some("thread-standalone-1".to_string()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct FakeHandle {
    sends: Arc<AtomicUsize>,
}

impl AgentSessionHandle for FakeHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sends.fetch_add(1, Ordering::SeqCst);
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
        Some("thread-standalone-1".to_string())
    }
}

fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    run_git(repo_dir, &["init"]);
    run_git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    run_git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    run_git(repo_dir, &["checkout", "-b", "main"]);
    fs::write(repo_dir.join("README.md"), "base\n").expect("write readme");
    run_git(repo_dir, &["add", "README.md"]);
    run_git(repo_dir, &["commit", "-m", "initial"]);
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

fn seed_db(data_dir: &Path, repo_path: &str) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_path],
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
    database
}

fn build_service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

#[test]
fn start_standalone_agent_session_rejects_missing_project() {
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let database = seed_db(temp.path(), &repo.to_string_lossy());
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
        fail_start: false,
    };

    let err = service
        .start_standalone_agent_session(
            temp.path(),
            StartStandaloneAgentSessionInput {
                project_id: 999,
                agent_profile_id: 101,
                workspace_mode: None,
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect_err("missing project must reject start_standalone_agent_session");
    assert_eq!(err.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn standalone_session_json_and_worktree_lifecycle() {
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let codex_cfg = temp.path().join(".codex/config.toml");
    fs::create_dir_all(codex_cfg.parent().unwrap()).expect("codex dir");
    fs::write(&codex_cfg, "model = \"gpt-5.2\"\n").expect("write global config");
    let database = seed_db(&data_dir, &repo.to_string_lossy());
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let sends = Arc::new(AtomicUsize::new(0));
    let factory = FakeFactory {
        sends: Arc::clone(&sends),
        fail_start: false,
    };

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: Some("touch setup_ran.txt".to_string()),
                model: Some("gpt-6-astra".to_string()),
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start standalone json worktree");

    assert_eq!(sends.load(Ordering::SeqCst), 0);
    assert!(registry.contains(started.session_id));

    let listed = service.list_agent_sessions(1).expect("list");
    let item = listed
        .sessions
        .iter()
        .find(|s| s.session_id == started.session_id)
        .expect("listed");
    assert!(!item.is_turn_running);
    assert_eq!(item.startup_model.as_deref(), Some("gpt-6-astra"));
    assert_eq!(
        item.startup_model_display_name.as_deref(),
        Some("GPT-6-Astra")
    );
    let stored_snapshot: (Option<String>, Option<String>) = database
        .connection
        .query_row(
            "SELECT startup_model, startup_model_display_name FROM agent_sessions WHERE id = ?1",
            params![started.session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("read stored standalone json snapshot");
    assert_eq!(
        stored_snapshot,
        (
            Some("gpt-6-astra".to_string()),
            Some("GPT-6-Astra".to_string())
        )
    );
    assert_eq!(
        fs::read_to_string(&codex_cfg).expect("read config"),
        "model = \"gpt-5.2\"\n"
    );

    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find")
        .expect("record");
    assert_eq!(record.issue_id, None);
    assert_eq!(record.status, AgentSessionStatus::Running);
    assert_eq!(record.worktree_owner, WorktreeOwner::Redwhisk);
    let wt_path = record.workspace_path.as_deref().expect("wt path");
    assert!(Path::new(wt_path).join("setup_ran.txt").is_file());
    assert_eq!(
        AgentSessionStandaloneRepository::new(&database.connection)
            .title_source_for_session(started.session_id)
            .unwrap()
            .as_deref(),
        Some("placeholder")
    );

    let deleted = service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: started.session_id,
                delete_worktree: true,
            },
            Some(&pty),
            Some(&registry),
        )
        .expect("delete standalone with worktree");
    assert_eq!(deleted.session_id, started.session_id);
    assert!(!Path::new(wt_path).exists());
}

#[test]
fn first_prompt_updates_placeholder_standalone_title_and_ignores_non_placeholder() {
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let database = seed_db(&data_dir, &repo.to_string_lossy());
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let sends = Arc::new(AtomicUsize::new(0));
    let factory = FakeFactory {
        sends: Arc::clone(&sends),
        fail_start: false,
    };

    let placeholder_session = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start placeholder standalone");

    // First prompt on placeholder -> becomes 'prompt' and truncates at 40 chars with ellipsis.
    let updated = service
        .maybe_update_standalone_title_from_first_prompt(
            placeholder_session.session_id,
            "\n   \nImplement standalone session title capture across providers\nDetails",
        )
        .expect("first prompt update");
    assert!(updated);
    let repo = AgentSessionRepository::new(&database.connection);
    let standalone_repo = AgentSessionStandaloneRepository::new(&database.connection);
    assert_eq!(
        repo.find_by_id(placeholder_session.session_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Implement standalone session title capt…")
    );
    assert_eq!(
        standalone_repo
            .title_source_for_session(placeholder_session.session_id)
            .unwrap()
            .as_deref(),
        Some("prompt")
    );

    // Subsequent prompt must NOT overwrite 'prompt'.
    assert!(!service
        .maybe_update_standalone_title_from_first_prompt(
            placeholder_session.session_id,
            "Follow up message",
        )
        .expect("second prompt"));

    // User-titled session (title_source == 'user') must NOT be overwritten either.
    let user_session = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                model: None,
                title: Some("Explicit Title".to_string()),
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start user-titled standalone");
    assert!(!service
        .maybe_update_standalone_title_from_first_prompt(
            user_session.session_id,
            "First prompt should not overwrite user title",
        )
        .expect("user locked prompt"));
    assert_eq!(
        repo.find_by_id(user_session.session_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Explicit Title")
    );
}
