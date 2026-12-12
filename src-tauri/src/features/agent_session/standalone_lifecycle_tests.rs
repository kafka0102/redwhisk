use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::git::worktree::branch_exists;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, StartStandaloneAgentSessionInput,
    WorkspaceMode, WorktreeOwner,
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
            thread_id: Some("thread-standalone-switch".to_string()),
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
        Some("thread-standalone-switch".to_string())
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

fn write_probe_script(path: &Path, args_out: &Path) {
    let tmp_out = args_out.with_extension("txt.tmp");
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"{}\" && mv \"{}\" \"{}\"\nsleep 30\n",
        tmp_out.display(),
        tmp_out.display(),
        args_out.display(),
    );
    fs::write(path, script).expect("write script");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

fn seed_db(data_dir: &Path, repo_path: &str) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    let other_repo = format!("{repo_path}-other");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1), (2, 'Other', ?2, 1, 1)",
            params![repo_path, other_repo],
        )
        .expect("insert projects");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES
             (101, 'Codex JSON', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'json', 1),
             (102, 'Deleted Profile', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 1, 'json', 1),
             (103, 'Other Project Profile', 'codex', 'codex', 'project', 2, 'full-access', 1, '', '', 0, 'json', 1)",
            [],
        )
        .expect("insert profiles");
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
fn start_standalone_agent_session_validates_profile_and_branch_and_rolls_back_worktree_on_failure()
{
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    let database = seed_db(&data_dir, &repo.to_string_lossy());
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let failing = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
        fail_start: true,
    };

    let base_input = StartStandaloneAgentSessionInput {
        project_id: 1,
        agent_profile_id: 999,
        workspace_mode: None,
        target_branch: None,
        worktree_setup_command: None,
        model: None,
        title: None,
        initial_prompt: None,
        initial_attachments: None,
        request_id: None,
        ..Default::default()
    };
    let err = service
        .start_standalone_agent_session(
            &data_dir,
            base_input.clone(),
            &pty,
            &registry,
            &broadcaster,
            &failing,
        )
        .expect_err("missing profile");
    assert_eq!(err.reason.as_deref(), Some("profileNotFound"));

    let err = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                agent_profile_id: 102,
                ..base_input.clone()
            },
            &pty,
            &registry,
            &broadcaster,
            &failing,
        )
        .expect_err("deleted profile");
    assert_eq!(err.reason.as_deref(), Some("profileDeleted"));

    let err = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                agent_profile_id: 103,
                ..base_input.clone()
            },
            &pty,
            &registry,
            &broadcaster,
            &failing,
        )
        .expect_err("other project profile");
    assert_eq!(err.reason.as_deref(), Some("profileNotInProject"));

    let err = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("nonexistent-branch".to_string()),
                ..base_input.clone()
            },
            &pty,
            &registry,
            &broadcaster,
            &failing,
        )
        .expect_err("invalid branch");
    assert_eq!(err.reason.as_deref(), Some("targetBranchNotFound"));

    let err = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                ..base_input
            },
            &pty,
            &registry,
            &broadcaster,
            &failing,
        )
        .expect_err("provider start failure must rollback worktree");
    assert_eq!(err.code, CommandErrorCode::AgentSessionStreamFailed);
    let wt_dir = temp.path().join("redwhisk.worktrees/session-1-redwhisk");
    assert!(!wt_dir.exists());
    assert!(!branch_exists(&repo, "session-1-redwhisk").expect("branch check"));
    let sessions = service.list_agent_sessions(1).expect("list");
    assert!(sessions.sessions.is_empty());
}

#[test]
fn standalone_tui_launch_starts_pty_without_initial_prompt_and_preserves_global_config() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let codex_cfg = temp.path().join(".codex/config.toml");
    fs::create_dir_all(codex_cfg.parent().unwrap()).expect("codex dir");
    fs::write(&codex_cfg, "model = \"gpt-5.2\"\n").expect("write global config");

    let script = temp.path().join("fake-codex-tui.sh");
    let args_out = temp.path().join("tui-args.txt");
    write_probe_script(&script, &args_out);

    let database = seed_db(&data_dir, &repo.to_string_lossy());
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               104, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            params![script.to_string_lossy().to_string()],
        )
        .expect("insert tui profile");

    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
        fail_start: false,
    };

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 104,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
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
        .expect("start standalone tui");

    assert!(pty.contains(started.session_id));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let recorded_args = loop {
        let content = fs::read_to_string(&args_out).unwrap_or_default();
        if !content.is_empty() || std::time::Instant::now() >= deadline {
            break content;
        }
        thread::sleep(Duration::from_millis(20));
    };
    assert!(recorded_args.contains("-m"));
    assert!(recorded_args.contains("gpt-6-astra"));
    assert!(!recorded_args.contains("prompt"));

    let listed = service.list_agent_sessions(1).expect("list");
    let item = listed
        .sessions
        .iter()
        .find(|s| s.session_id == started.session_id)
        .expect("listed");
    assert_eq!(item.startup_model.as_deref(), Some("gpt-6-astra"));
    assert!(!item.is_turn_running);
    assert_eq!(item.worktree_owner, WorktreeOwner::External);
    assert_eq!(
        fs::read_to_string(&codex_cfg).expect("read config"),
        "model = \"gpt-5.2\"\n"
    );

    let _ = pty.kill_and_wait(started.session_id);
}

#[test]
fn start_standalone_opencode_tui_with_model_injects_standalone_and_config_env_without_m_flag() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let script = temp.path().join("fake-opencode-tui.sh");
    let probe_out = temp.path().join("opencode-tui-probe.txt");
    let tmp_out = probe_out.with_extension("tmp");
    let probe_script = format!(
        "#!/bin/sh\nif [ \"$1\" = \"models\" ]; then\n  printf 'opencode/glm-5-free\\n'\n  exit 0\nfi\nprintf 'ENV=%s\\n' \"${{OPENCODE_CONFIG_CONTENT:-}}\" > \"{tmp}\"\nfor a in \"$@\"; do\n  printf 'ARG=%s\\n' \"$a\" >> \"{tmp}\"\ndone\nmv \"{tmp}\" \"{out}\"\nsleep 30\n",
        tmp = tmp_out.display(),
        out = probe_out.display(),
    );
    fs::write(&script, probe_script).expect("write opencode probe");
    let mut perms = fs::metadata(&script).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script, perms).expect("chmod");

    let database = seed_db(&data_dir, &repo.to_string_lossy());
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               105, 'OpenCode TUI', 'opencode', ?1, 'project', 1, 'auto', 0,
               '', '', 0, 'tui', 1
             )",
            params![script.to_string_lossy().to_string()],
        )
        .expect("insert opencode tui profile");

    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
        fail_start: false,
    };

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 105,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: Some("opencode/glm-5-free".to_string()),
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
        .expect("start standalone opencode tui");

    assert!(pty.contains(started.session_id));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let content = loop {
        if let Ok(raw) = fs::read_to_string(&probe_out) {
            break raw;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for opencode standalone TUI probe output"
        );
        thread::sleep(Duration::from_millis(20));
    };

    let mut env_value = String::new();
    let mut args = Vec::new();
    for line in content.lines() {
        if let Some(val) = line.strip_prefix("ENV=") {
            env_value = val.to_string();
        } else if let Some(arg) = line.strip_prefix("ARG=") {
            args.push(arg.to_string());
        }
    }
    assert_eq!(env_value, r#"{"model":"opencode/glm-5-free"}"#);
    assert!(
        args.iter().any(|arg| arg == "--standalone"),
        "expected --standalone in argv: {args:?}"
    );
    assert!(
        !args.iter().any(|arg| arg == "-m" || arg.starts_with("-m=")),
        "must not pass -m flag to opencode standalone TUI: {args:?}"
    );

    let _ = pty.kill_and_wait(started.session_id);
}
