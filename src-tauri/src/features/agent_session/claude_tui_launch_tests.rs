use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::MutexGuard;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::params;
use tempfile::{tempdir, TempDir};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::{
    pin_test_interactive_shell_path, TestInteractiveShellPathGuard,
};
use crate::agent::descriptor_for;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::claude_tui_session_id_tests::assert_rfc4122_v4_uuid;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    StartAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::errors::CommandErrorCode;

struct UnusedFactory;
impl AgentSessionProviderFactory for UnusedFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::Protocol(
            "tui test should not invoke structured factory".to_string(),
        ))
    }
}

struct TestEnvGuard(Vec<(&'static str, Option<OsString>)>);
impl TestEnvGuard {
    fn set(vars: &[(&'static str, &Path)]) -> Self {
        let saved = vars
            .iter()
            .map(|(k, v)| {
                let prev = std::env::var_os(k);
                std::env::set_var(k, v);
                (*k, prev)
            })
            .collect();
        Self(saved)
    }
}
impl Drop for TestEnvGuard {
    fn drop(&mut self) {
        for (key, prev) in self.0.drain(..) {
            match prev {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}

struct ClaudeLaunchHarness {
    _pty_guard: MutexGuard<'static, ()>,
    _pin: TestInteractiveShellPathGuard,
    _env: TestEnvGuard,
    _temp: TempDir,
    data_dir: PathBuf,
    probe_out: PathBuf,
    database: Database,
    pty: PtySessionManager,
    registry: AgentSessionRegistry,
    broadcaster: AgentEventBroadcaster,
}

impl ClaudeLaunchHarness {
    fn new(probe_name: &str, extra_args: Option<&str>) -> Self {
        let pty_guard = pty_test_lock();
        let pin =
            pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
        let pty = PtySessionManager::new();
        let temp = tempdir().expect("temp");
        let isolated_home = temp.path().join("isolated-home");
        fs::create_dir_all(&isolated_home).expect("isolated home");
        let env = TestEnvGuard::set(&[
            ("SHELL", Path::new("/bin/zsh")),
            ("ZDOTDIR", &isolated_home),
            ("HOME", &isolated_home),
        ]);

        let data_dir = temp.path().join(".redwhisk");
        fs::create_dir_all(&data_dir).expect("data dir");
        let repo_dir = temp.path().join("repo");
        create_git_repo(&repo_dir);
        let script = temp.path().join("fake-claude.sh");
        let probe_out = temp.path().join(probe_name);
        write_argv_probe(&script, &probe_out);

        let command = match extra_args {
            Some(extra) => format!("{} {extra}", script.display()),
            None => script.to_string_lossy().into_owned(),
        };
        let database = seed_claude_tui_db(&data_dir, &repo_dir.to_string_lossy(), &command);
        Self {
            _pty_guard: pty_guard,
            _pin: pin,
            _env: env,
            _temp: temp,
            data_dir,
            probe_out,
            database,
            pty,
            registry: AgentSessionRegistry::new(),
            broadcaster: AgentEventBroadcaster::new(),
        }
    }

    fn service(&self) -> AgentSessionService<'_> {
        AgentSessionService::new(
            IssueRepository::new(&self.database.connection),
            ProjectRepository::new(&self.database.connection),
            AgentProfileRepository::new(&self.database.connection),
            AgentSessionRepository::new(&self.database.connection),
        )
    }

    fn install_provider_session_id_update_failure_trigger(&self) {
        self.database
            .connection
            .execute_batch(
                "CREATE TRIGGER fail_provider_session_id_update
                 BEFORE UPDATE OF provider_session_id ON agent_sessions
                 WHEN NEW.provider_session_id IS NOT NULL
                 BEGIN
                     SELECT RAISE(ABORT, 'injected provider_session_id failure');
                 END;",
            )
            .expect("create failure trigger");
    }

    fn active_session_count(&self) -> i64 {
        self.database
            .connection
            .query_row(
                "SELECT COUNT(*) FROM agent_sessions WHERE del = 0",
                [],
                |row| row.get(0),
            )
            .expect("count active sessions")
    }
}

fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    for args in [
        &["init"][..],
        &["config", "user.email", "redwhisk@example.test"],
        &["config", "user.name", "RedWhisk Test"],
        &["checkout", "-b", "main"],
    ] {
        run_git(repo_dir, args);
    }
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

fn write_argv_probe(script_path: &Path, output_path: &Path) {
    let tmp_path = output_path.with_extension("tmp");
    let script = format!(
        "#!/bin/sh\n: > \"{tmp}\"\nfor a in \"$@\"; do\n  printf 'ARG=%s\\n' \"$a\" >> \"{tmp}\"\ndone\nmv \"{tmp}\" \"{out}\"\nsleep 30\n",
        tmp = tmp_path.display(),
        out = output_path.display(),
    );
    fs::write(script_path, script).expect("write probe script");
    let mut perms = fs::metadata(script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(script_path, perms).expect("chmod");
}

fn wait_for_probe_args(output_path: &Path) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let raw = loop {
        if let Ok(content) = fs::read_to_string(output_path) {
            break content;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for probe output at {}",
            output_path.display()
        );
        thread::sleep(Duration::from_millis(20));
    };
    raw.lines()
        .filter_map(|line| line.strip_prefix("ARG=").map(str::to_string))
        .collect()
}

fn seed_claude_tui_db(data_dir: &Path, repo_path: &str, command: &str) -> Database {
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
               101, 'Claude TUI', 'claude', ?1, 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            params![command],
        )
        .expect("insert claude tui profile");
    database
        .connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (11, 1, 1, 'Issue One', 'desc', 'backlog', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    database
}

fn arg_pair_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].as_str())
}

fn issue_input(prompt: &str) -> StartAgentSessionInput {
    StartAgentSessionInput {
        model: None,
        project_id: 1,
        issue_id: 11,
        agent_profile_id: 101,
        prompt_snapshot: prompt.to_string(),
        workflow_skill_name: None,
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        target_branch: None,
        worktree_setup_command: None,
        ..Default::default()
    }
}

fn standalone_input(prompt: &str) -> StartStandaloneAgentSessionInput {
    StartStandaloneAgentSessionInput {
        project_id: 1,
        agent_profile_id: 101,
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        target_branch: None,
        worktree_setup_command: None,
        model: None,
        title: None,
        initial_prompt: Some(prompt.to_string()),
        initial_attachments: None,
        request_id: None,
        ..Default::default()
    }
}

fn assert_injected_launch_and_clean_resume(harness: &ClaudeLaunchHarness, session_id: i64) {
    let args = wait_for_probe_args(&harness.probe_out);
    let spawned_uuid = arg_pair_value(&args, "--session-id")
        .expect("expected --session-id <uuid> in spawned PTY args")
        .to_string();
    assert_rfc4122_v4_uuid(&spawned_uuid);

    let record = AgentSessionRepository::new(&harness.database.connection)
        .find_by_id(session_id)
        .expect("find session")
        .expect("session record");
    assert_eq!(
        record.provider_session_id.as_deref(),
        Some(spawned_uuid.as_str())
    );
    assert!(!record.command_snapshot.contains("--session-id"));

    let descriptor = descriptor_for(&AgentType::Claude);
    let resume_command =
        descriptor.build_tui_resume_command(&record.command_snapshot, &spawned_uuid);
    assert!(resume_command.contains(&format!("--resume {spawned_uuid}")));
    assert!(!resume_command.contains("--session-id"));

    let original_resume = descriptor.build_original_session_resume_command(
        &record.command_snapshot,
        &spawned_uuid,
        None,
    );
    assert!(original_resume.contains(&format!("--resume {spawned_uuid}")));
    assert!(!original_resume.contains("--session-id"));
}

#[test]
fn issue_claude_tui_launch_injects_session_id_persists_provider_id_and_keeps_snapshot_clean() {
    let harness = ClaudeLaunchHarness::new("issue-claude-args.txt", None);
    let started = harness
        .service()
        .start_agent_session_with_runtime(
            &harness.data_dir,
            issue_input("hello from claude issue"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
        )
        .expect("start claude issue tui session");

    assert_injected_launch_and_clean_resume(&harness, started.session_id);
    let _ = harness.pty.kill_and_wait(started.session_id);
}

#[test]
fn issue_claude_tui_launch_with_short_r_skips_session_id_injection() {
    let harness =
        ClaudeLaunchHarness::new("issue-claude-r-args.txt", Some("-r existing-issue-uuid"));
    let started = harness
        .service()
        .start_agent_session_with_runtime(
            &harness.data_dir,
            issue_input("hello with -r"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
        )
        .expect("start claude issue tui session with -r");

    let args = wait_for_probe_args(&harness.probe_out);
    assert_eq!(arg_pair_value(&args, "-r"), Some("existing-issue-uuid"));
    assert!(!args.iter().any(|arg| arg == "--session-id"));
    let record = AgentSessionRepository::new(&harness.database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert!(record.provider_session_id.is_none());
    assert!(!record.command_snapshot.contains("--session-id"));
    let _ = harness.pty.kill_and_wait(started.session_id);
}

#[test]
fn issue_claude_tui_launch_rolls_back_when_provider_session_id_persist_fails() {
    let harness = ClaudeLaunchHarness::new("issue-claude-fail-args.txt", None);
    harness.install_provider_session_id_update_failure_trigger();

    let err = harness
        .service()
        .start_agent_session_with_runtime(
            &harness.data_dir,
            issue_input("hello trigger failure"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
        )
        .expect_err("persist failure must fail launch");
    assert_eq!(err.code, CommandErrorCode::AgentSessionPersistenceFailed);
    assert!(format!("{err:?}").contains("injected provider_session_id failure"));
    assert!(!harness.registry.contains(1));
    assert_eq!(harness.active_session_count(), 0);
    assert!(
        !harness.probe_out.exists(),
        "PTY must not spawn on DB failure"
    );
    let issue_status: String = harness
        .database
        .connection
        .query_row("SELECT status FROM issues WHERE id = 11", [], |r| r.get(0))
        .expect("query issue status");
    assert_eq!(issue_status, "backlog");
}

#[test]
fn standalone_claude_tui_launch_injects_session_id_persists_provider_id_and_keeps_snapshot_clean() {
    let harness = ClaudeLaunchHarness::new("standalone-claude-args.txt", None);
    let started = harness
        .service()
        .start_standalone_agent_session(
            &harness.data_dir,
            standalone_input("hello from standalone claude"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
            &UnusedFactory,
        )
        .expect("start standalone claude tui session");

    assert_injected_launch_and_clean_resume(&harness, started.session_id);
    let _ = harness.pty.kill_and_wait(started.session_id);
}

#[test]
fn standalone_claude_tui_launch_with_short_r_skips_session_id_injection() {
    let harness = ClaudeLaunchHarness::new(
        "standalone-claude-r-args.txt",
        Some("-r existing-standalone-uuid"),
    );
    let started = harness
        .service()
        .start_standalone_agent_session(
            &harness.data_dir,
            standalone_input("hello standalone -r"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
            &UnusedFactory,
        )
        .expect("start standalone claude tui session with -r");

    let args = wait_for_probe_args(&harness.probe_out);
    assert_eq!(
        arg_pair_value(&args, "-r"),
        Some("existing-standalone-uuid")
    );
    assert!(!args.iter().any(|arg| arg == "--session-id"));
    let record = AgentSessionRepository::new(&harness.database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert!(record.provider_session_id.is_none());
    assert!(!record.command_snapshot.contains("--session-id"));
    let _ = harness.pty.kill_and_wait(started.session_id);
}

#[test]
fn standalone_claude_tui_launch_rolls_back_when_provider_session_id_persist_fails() {
    let harness = ClaudeLaunchHarness::new("standalone-claude-fail-args.txt", None);
    harness.install_provider_session_id_update_failure_trigger();

    let err = harness
        .service()
        .start_standalone_agent_session(
            &harness.data_dir,
            standalone_input("hello standalone trigger failure"),
            &harness.pty,
            &harness.registry,
            &harness.broadcaster,
            &UnusedFactory,
        )
        .expect_err("persist failure must fail standalone launch");
    assert_eq!(err.code, CommandErrorCode::AgentSessionPersistenceFailed);
    assert!(format!("{err:?}").contains("injected provider_session_id failure"));
    assert_eq!(harness.active_session_count(), 0);
    assert!(
        !harness.probe_out.exists(),
        "PTY must not spawn on DB failure"
    );
}
