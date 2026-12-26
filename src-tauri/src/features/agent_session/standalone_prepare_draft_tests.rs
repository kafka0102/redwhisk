use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::{
    AgentSessionStandaloneRepository, StandaloneSessionInsert,
};
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{
    SessionTitleSource, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_standalone::StandaloneInitialAttachmentInput;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

const DRAFTS_DIR_NAME: &str = "issue-attachment-drafts";

struct UnusedFactory;

impl AgentSessionProviderFactory for UnusedFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::Protocol(
            "tui draft test should not invoke structured factory".to_string(),
        ))
    }
}

fn run_git(repo_dir: &Path, args: &[&str]) -> TestResult {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()?;
    if !output.status.success() {
        return Err(format!(
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    Ok(())
}

fn create_git_repo(repo_dir: &Path) -> TestResult {
    fs::create_dir_all(repo_dir)?;
    run_git(repo_dir, &["init"])?;
    run_git(repo_dir, &["config", "user.email", "redwhisk@example.test"])?;
    run_git(repo_dir, &["config", "user.name", "RedWhisk Test"])?;
    run_git(repo_dir, &["checkout", "-b", "main"])?;
    fs::write(repo_dir.join("README.md"), "base\n")?;
    run_git(repo_dir, &["add", "README.md"])?;
    run_git(repo_dir, &["commit", "-m", "initial"])?;
    Ok(())
}

fn write_executable_script(script_path: &Path, body: &str) -> TestResult {
    fs::write(script_path, body)?;
    let mut perms = fs::metadata(script_path)?.permissions();
    perms.set_mode(0o755);
    fs::set_permissions(script_path, perms)?;
    Ok(())
}

fn write_draft_file(data_dir: &Path, file_name: &str, bytes: &[u8]) -> TestResult<PathBuf> {
    let draft_dir = data_dir.join(DRAFTS_DIR_NAME);
    fs::create_dir_all(&draft_dir)?;
    let path = draft_dir.join(file_name);
    fs::write(&path, bytes)?;
    Ok(path)
}

fn seed_tui_db(data_dir: &Path, repo_path: &str, command: &str) -> TestResult<Database> {
    let database = DatabaseConfig::new(data_dir).open()?;
    MigrationRunner::default().run(&database.connection)?;
    database.connection.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1)",
        params![repo_path],
    )?;
    database.connection.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (
           201, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1,
           '', '', 0, 'tui', 1
         )",
        params![command],
    )?;
    Ok(database)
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
fn prepare_standalone_tui_spawn_preserves_draft_source_until_launch_commits() -> TestResult {
    let temp = tempdir()?;
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo)?;
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir)?;
    let script = temp.path().join("fake-codex.sh");
    write_executable_script(&script, "#!/bin/sh\nsleep 30\n")?;
    let draft_path = write_draft_file(&data_dir, "draft-prepare.png", b"png-bytes")?;

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &script.to_string_lossy(),
    )?;
    let service = build_service(&database.connection);
    let input = StartStandaloneAgentSessionInput {
        project_id: 1,
        agent_profile_id: 201,
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        initial_prompt: Some("Inspect screenshot".to_string()),
        initial_attachments: Some(vec![StandaloneInitialAttachmentInput {
            source_path: draft_path.to_string_lossy().to_string(),
            display_name: "draft-prepare.png".to_string(),
        }]),
        ..Default::default()
    };
    let launch = service
        .prepare_standalone_session_launch(&data_dir, &input, None)
        .map_err(|error| error.message)?;
    let tx = database.connection.unchecked_transaction()?;
    let session = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
        &tx,
        StandaloneSessionInsert {
            project_id: input.project_id,
            title: None,
            title_source: SessionTitleSource::Placeholder,
            agent_profile_id: launch.profile.id,
            working_dir: &launch.working_dir,
            command_snapshot: &launch.command_snapshot,
            prompt_snapshot: "Inspect screenshot",
            workspace_mode: &launch.workspace_mode,
            target_branch: launch.target_branch.as_deref(),
            workspace_branch: launch.workspace_branch.as_deref(),
            workspace_path: launch.workspace_path.as_deref(),
            origin_branch: launch.origin_branch.as_deref(),
            worktree_owner: launch.worktree_owner,
            worktree_root_path: launch.worktree_root_path.as_deref(),
            worktree_setup_command: launch.worktree_setup_command.as_deref(),
            log_path: &launch.log_path,
            display_mode: "tui",
            startup_model: None,
            startup_model_display_name: None,
            started_at: launch.started_at,
        },
    )?;
    tx.commit()?;

    let tui_plan = service
        .prepare_standalone_tui_spawn(
            &data_dir,
            session.id,
            &launch,
            input.initial_prompt.as_deref(),
            input.initial_attachments.as_deref(),
        )
        .map_err(|error| error.message)?;

    assert!(
        draft_path.exists(),
        "prepare_standalone_tui_spawn must not delete draft source before PTY launch commits: {}",
        draft_path.display()
    );
    assert_eq!(tui_plan.consumed_draft_paths, vec![draft_path]);
    Ok(())
}

struct EnvGuard {
    shell: Option<OsString>,
    home: Option<OsString>,
}

impl EnvGuard {
    fn set_isolated(shell: &str, home: &Path) -> Self {
        let prev_shell = std::env::var_os("SHELL");
        let prev_home = std::env::var_os("HOME");
        std::env::set_var("SHELL", shell);
        std::env::set_var("HOME", home);
        Self {
            shell: prev_shell,
            home: prev_home,
        }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        match self.shell.take() {
            Some(prev) => std::env::set_var("SHELL", prev),
            None => std::env::remove_var("SHELL"),
        }
        match self.home.take() {
            Some(prev) => std::env::set_var("HOME", prev),
            None => std::env::remove_var("HOME"),
        }
    }
}

#[test]
fn start_standalone_tui_session_deletes_draft_source_after_launch_commits() -> TestResult {
    let _pty_guard = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let pty = PtySessionManager::new();
    let temp = tempdir()?;
    let _env = EnvGuard::set_isolated("/bin/sh", temp.path());
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo)?;
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir)?;
    let script = temp.path().join("fake-codex-ok.sh");
    write_executable_script(&script, "#!/bin/sh\nsleep 30\n")?;
    let draft_path = write_draft_file(&data_dir, "draft-ok.png", b"png-ok")?;

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &script.to_string_lossy(),
    )?;
    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 201,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                initial_prompt: Some("Inspect ok screenshot".to_string()),
                initial_attachments: Some(vec![StandaloneInitialAttachmentInput {
                    source_path: draft_path.to_string_lossy().to_string(),
                    display_name: "draft-ok.png".to_string(),
                }]),
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &UnusedFactory,
        )
        .map_err(|error| error.message)?;

    let session_attachment = data_dir
        .join("agent-attachments")
        .join(started.session_id.to_string())
        .join("draft-ok.png");
    let _ = pty.kill_and_wait(started.session_id);

    assert!(
        !draft_path.exists(),
        "successful standalone TUI launch must delete consumed draft source: {}",
        draft_path.display()
    );
    assert_eq!(fs::read(&session_attachment)?, b"png-ok");
    Ok(())
}

#[test]
fn start_standalone_tui_session_preserves_draft_and_cleans_dir_on_spawn_failure() -> TestResult {
    let _pty_guard = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let pty = PtySessionManager::new();
    let temp = tempdir()?;
    let _env = EnvGuard::set_isolated("/bin/sh", temp.path());
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo)?;
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir)?;
    let script = temp.path().join("fake-codex-fail.sh");
    write_executable_script(&script, "#!/bin/sh\nexit 1\n")?;
    let draft_path = write_draft_file(&data_dir, "draft-fail.png", b"png-fail")?;

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &script.to_string_lossy(),
    )?;
    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let result = service.start_standalone_agent_session(
        &data_dir,
        StartStandaloneAgentSessionInput {
            project_id: 1,
            agent_profile_id: 201,
            workspace_mode: Some(WorkspaceMode::CurrentBranch),
            initial_prompt: Some("Inspect failing screenshot".to_string()),
            initial_attachments: Some(vec![StandaloneInitialAttachmentInput {
                source_path: draft_path.to_string_lossy().to_string(),
                display_name: "draft-fail.png".to_string(),
            }]),
            ..Default::default()
        },
        &pty,
        &registry,
        &broadcaster,
        &UnusedFactory,
    );
    assert!(result.is_err(), "early-exit script must fail spawn_pending");
    assert!(
        draft_path.exists(),
        "failed standalone TUI spawn must preserve draft source for retry: {}",
        draft_path.display()
    );
    let attachments_root = data_dir.join("agent-attachments");
    let remaining_entries = if attachments_root.exists() {
        fs::read_dir(&attachments_root)?.count()
    } else {
        0
    };
    assert_eq!(
        remaining_entries, 0,
        "failed standalone TUI spawn must clean session attachments directory"
    );
    Ok(())
}
