use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::params;
use tempfile::{tempdir, TempDir};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{
    StandaloneInitialAttachmentInput, StartStandaloneAgentSessionInput,
    StartStandaloneAgentSessionResult, WorkspaceMode,
};
use crate::types::errors::CommandError;

struct UnusedFactory;
impl AgentSessionProviderFactory for UnusedFactory {
    fn start(&self, _: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::Protocol("unused".to_string()))
    }
}

struct TuiTestEnv {
    temp: TempDir,
    data_dir: PathBuf,
    args_out: PathBuf,
    database: Database,
    pty: PtySessionManager,
    registry: AgentSessionRegistry,
    broadcaster: AgentEventBroadcaster,
}

impl TuiTestEnv {
    fn setup(tag: &str) -> Self {
        let temp = tempdir().expect("temp");
        let repo = temp.path().join("redwhisk");
        fs::create_dir_all(&repo).expect("create repo");
        for args in [
            &["init"][..],
            &["config", "user.email", "redwhisk@example.test"],
            &["config", "user.name", "RedWhisk Test"],
            &["checkout", "-b", "main"],
        ] {
            run_git(&repo, args);
        }
        fs::write(repo.join("README.md"), "base\n").expect("write readme");
        run_git(&repo, &["add", "README.md"]);
        run_git(&repo, &["commit", "-m", "initial"]);

        let data_dir = temp.path().join("data");
        fs::create_dir_all(&data_dir).expect("data dir");
        let script = temp.path().join(format!("fake-codex-{tag}.sh"));
        let args_out = temp.path().join(format!("codex-{tag}-args.txt"));
        write_argv_probe(&script, &args_out);

        let database = DatabaseConfig::new(&data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&database.connection)
            .expect("migrate");
        database
            .connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', ?1, 1, 1)",
                params![repo.to_string_lossy()],
            )
            .expect("insert project");
        database
            .connection
            .execute(
                "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled) VALUES (201, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1)",
                params![script.to_string_lossy()],
            )
            .expect("insert tui profile");

        Self {
            temp,
            data_dir,
            args_out,
            database,
            pty: PtySessionManager::new(),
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

    fn start_tui(
        &self,
        workspace_mode: WorkspaceMode,
        target_branch: Option<&str>,
        initial_prompt: Option<&str>,
        initial_attachments: Option<Vec<StandaloneInitialAttachmentInput>>,
    ) -> Result<StartStandaloneAgentSessionResult, CommandError> {
        self.service().start_standalone_agent_session(
            &self.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 201,
                workspace_mode: Some(workspace_mode),
                target_branch: target_branch.map(str::to_string),
                initial_prompt: initial_prompt.map(str::to_string),
                initial_attachments,
                ..Default::default()
            },
            &self.pty,
            &self.registry,
            &self.broadcaster,
            &UnusedFactory,
        )
    }

    fn attachment_input(
        &self,
        file: &str,
        content: &[u8],
        display_name: &str,
    ) -> StandaloneInitialAttachmentInput {
        let path = self.temp.path().join(file);
        fs::write(&path, content).expect("write attachment source");
        StandaloneInitialAttachmentInput {
            source_path: path.to_string_lossy().to_string(),
            display_name: display_name.to_string(),
        }
    }

    fn att_dir(&self, session_id: i64) -> PathBuf {
        self.data_dir
            .join("agent-attachments")
            .join(session_id.to_string())
    }
}

fn run_git(repo_dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write_argv_probe(script_path: &Path, output_path: &Path) {
    let tmp_path = output_path.with_extension("tmp");
    let script = format!(
        "#!/bin/sh\n: > \"{tmp}\"\nfor a in \"$@\"; do\n  printf '%s\\0' \"$a\" >> \"{tmp}\"\ndone\nmv \"{tmp}\" \"{out}\"\nsleep 30\n",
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
        if let Ok(bytes) = fs::read(output_path) {
            break bytes;
        }
        assert!(Instant::now() < deadline, "probe timeout");
        thread::sleep(Duration::from_millis(20));
    };
    raw.split(|&b| b == 0)
        .filter(|slice| !slice.is_empty())
        .map(|slice| String::from_utf8_lossy(slice).to_string())
        .collect()
}

#[test]
fn standalone_tui_with_initial_attachments_saves_files_appends_to_prompt_and_preserves_clean_title()
{
    let _pty_guard = pty_test_lock();
    let env = TuiTestEnv::setup("attach");
    let att1 = env.attachment_input("one.png", b"img-one", "spec.png");
    let att2 = env.attachment_input("two.png", b"img-two", "spec.png");
    let started = env
        .start_tui(
            WorkspaceMode::CurrentBranch,
            None,
            Some("Fix login bug"),
            Some(vec![att1, att2]),
        )
        .expect("start codex tui with initial_attachments");

    let att_dir = env.att_dir(started.session_id);
    let expected_1 = att_dir.join("spec.png");
    let expected_2 = att_dir.join("spec-2.png");
    assert_eq!(fs::read(&expected_1).expect("read spec.png"), b"img-one");
    assert_eq!(fs::read(&expected_2).expect("read spec-2.png"), b"img-two");

    let expected_prompt = format!(
        "Fix login bug\n[Attachment] spec.png: {}\n[Attachment] spec-2.png: {}",
        expected_1.display(),
        expected_2.display()
    );
    assert_eq!(
        wait_for_probe_args(&env.args_out)
            .last()
            .map(String::as_str),
        Some(expected_prompt.as_str())
    );

    let record = AgentSessionRepository::new(&env.database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert_eq!(record.prompt_snapshot, expected_prompt);
    assert_eq!(record.title.as_deref(), Some("Fix login bug"));
    assert_eq!(
        AgentSessionStandaloneRepository::new(&env.database.connection)
            .title_source_for_session(started.session_id)
            .expect("title_source")
            .as_deref(),
        Some("prompt")
    );
    let _ = env.pty.kill_and_wait(started.session_id);
}

#[test]
fn standalone_tui_with_blank_prompt_saves_and_injects_initial_attachments() {
    let _pty_guard = pty_test_lock();
    let env = TuiTestEnv::setup("blank");
    let att = env.attachment_input("note.txt", b"note", "note.txt");
    let started = env
        .start_tui(
            WorkspaceMode::CurrentBranch,
            None,
            Some("   "),
            Some(vec![att]),
        )
        .expect("start codex tui with blank prompt");

    let expected_path = env.att_dir(started.session_id).join("note.txt");
    assert_eq!(fs::read(&expected_path).expect("read note.txt"), b"note");

    let expected_prompt = format!("[Attachment] note.txt: {}", expected_path.display());
    assert_eq!(
        wait_for_probe_args(&env.args_out),
        vec![
            "--dangerously-bypass-approvals-and-sandbox".to_string(),
            expected_prompt.clone(),
        ]
    );

    let record = AgentSessionRepository::new(&env.database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert_eq!(record.prompt_snapshot, expected_prompt);
    assert_eq!(record.title, None);
    assert_eq!(
        AgentSessionStandaloneRepository::new(&env.database.connection)
            .title_source_for_session(started.session_id)
            .expect("title_source")
            .as_deref(),
        Some("placeholder")
    );
    let _ = env.pty.kill_and_wait(started.session_id);
}

#[test]
fn standalone_tui_attachment_save_failure_rolls_back_session_attachments_and_worktree() {
    let _pty_guard = pty_test_lock();
    let env = TuiTestEnv::setup("fail");
    let valid = env.attachment_input("ok.txt", b"ok", "ok.txt");
    let missing = StandaloneInitialAttachmentInput {
        source_path: env.temp.path().join("missing.txt").to_string_lossy().into(),
        display_name: "missing.txt".to_string(),
    };

    let err = env
        .start_tui(
            WorkspaceMode::Worktree,
            Some("main"),
            Some("Investigate"),
            Some(vec![valid, missing]),
        )
        .expect_err("missing attachment source must fail and roll back");

    assert_eq!(err.reason.as_deref(), Some("attachmentCopyFailed"));
    assert!(!env.att_dir(1).exists());
    assert!(!env
        .temp
        .path()
        .join("redwhisk.worktrees/session-1-redwhisk")
        .exists());
    let active: i64 = env
        .database
        .connection
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE del = 0",
            [],
            |row| row.get(0),
        )
        .expect("count sessions");
    assert_eq!(active, 0, "session record must be rolled back");
}

#[test]
fn standalone_tui_with_empty_initial_attachments_vec_preserves_original_prompt() {
    let _pty_guard = pty_test_lock();
    let env = TuiTestEnv::setup("empty-vec");
    let started = env
        .start_tui(
            WorkspaceMode::CurrentBranch,
            None,
            Some("Plain prompt"),
            Some(Vec::new()),
        )
        .expect("start codex tui with empty initial_attachments");

    assert_eq!(
        wait_for_probe_args(&env.args_out)
            .last()
            .map(String::as_str),
        Some("Plain prompt")
    );
    assert!(!env.att_dir(started.session_id).exists());
    let _ = env.pty.kill_and_wait(started.session_id);
}
