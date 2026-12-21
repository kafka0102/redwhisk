use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use chrono::{SecondsFormat, Utc};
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
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{
    ResumeAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};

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

fn write_antigravity_summary(home_dir: &Path, repo_dir: &Path, conversation_id: &str) {
    let cli_dir = home_dir.join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&cli_dir).expect("create antigravity cli dir");
    let conn = Connection::open(cli_dir.join("conversation_summaries.db")).expect("open db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            summary TEXT NOT NULL,
            workspace_uris TEXT NOT NULL,
            last_modified_time TEXT NOT NULL
        );",
    )
    .expect("create table");
    let canonical = fs::canonicalize(repo_dir).unwrap_or_else(|_| repo_dir.to_path_buf());
    let uris_json = serde_json::json!([format!("file://{}", canonical.display())]).to_string();
    let modified = Utc::now().to_rfc3339_opts(SecondsFormat::Micros, true);
    conn.execute(
        "INSERT OR REPLACE INTO conversation_summaries
           (conversation_id, summary, workspace_uris, last_modified_time)
         VALUES (?1, 'Antigravity task', ?2, ?3)",
        params![conversation_id, uris_json, modified],
    )
    .expect("insert summary");
}

fn build_service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

struct TestEnvGuard(Vec<(&'static str, Option<OsString>)>);

impl TestEnvGuard {
    fn set(vars: &[(&'static str, &Path)]) -> Self {
        let mut saved = Vec::with_capacity(vars.len());
        for (key, value) in vars {
            saved.push((*key, std::env::var_os(key)));
            std::env::set_var(key, value);
        }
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

#[test]
fn standalone_antigravity_tui_quotes_model_with_spaces_and_parens() {
    let _pty_guard = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let isolated_shell_home = temp.path().join("isolated-shell-home");
    fs::create_dir_all(&isolated_shell_home).expect("isolated shell home");
    let _env_guard = TestEnvGuard::set(&[
        ("SHELL", Path::new("/bin/zsh")),
        ("ZDOTDIR", &isolated_shell_home),
        ("HOME", &isolated_shell_home),
    ]);
    let home_dir = temp.path().to_path_buf();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo = home_dir.join("redwhisk");
    create_git_repo(&repo);

    let script = home_dir.join("fake-agy.sh");
    let out_path = home_dir.join("agy-args.txt");
    write_argv_probe(&script, &out_path);

    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo.to_string_lossy()],
        )
        .expect("insert project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               201, 'Antigravity TUI', 'antigravity', ?1, 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            params![script.to_string_lossy()],
        )
        .expect("insert antigravity tui profile");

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
                target_branch: None,
                worktree_setup_command: None,
                model: Some("Orchestrator (Neon)".to_string()),
                title: None,
                initial_prompt: Some("Check link bug".to_string()),
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &UnusedFactory,
        )
        .expect("start standalone antigravity tui with parenthesized model");

    let args = wait_for_probe_args(&out_path);
    let model_idx = args
        .iter()
        .position(|arg| arg == "--model")
        .expect("missing --model arg");
    assert_eq!(
        args.get(model_idx + 1).map(String::as_str),
        Some("Orchestrator (Neon)")
    );
    assert!(args.iter().any(|arg| arg == "--settings"));
    let prompt_idx = args
        .iter()
        .position(|arg| arg == "-i")
        .expect("missing -i arg");
    assert_eq!(
        args.get(prompt_idx + 1).map(String::as_str),
        Some("Check link bug")
    );

    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    let stored_snapshot: (Option<String>, Option<String>) = database
        .connection
        .query_row(
            "SELECT startup_model, startup_model_display_name FROM agent_sessions WHERE id = ?1",
            params![started.session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("read stored standalone tui snapshot");
    // 此处 input.model 传的是带空格括号的显示名（而非 model_id），按既有
    // resolve_startup_model_from_catalog 语义未命中 model_id 时回退目录默认项，
    // 展示名快照须与实际冻结的 startup_model 保持一致。
    assert_eq!(
        stored_snapshot,
        (
            Some("gemini-4-neon".to_string()),
            Some("Gemini 4 Neon".to_string())
        )
    );
    assert!(
        record
            .command_snapshot
            .contains("--model 'Orchestrator (Neon)'"),
        "unexpected command_snapshot: {}",
        record.command_snapshot
    );

    let provider_session_id = "agy-model-resume-1111-2222-333333333333";
    write_antigravity_summary(&home_dir, &repo, provider_session_id);
    let _ = pty.kill_and_wait(started.session_id);
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET status = 'stopped' WHERE id = ?1",
            params![started.session_id],
        )
        .expect("mark stopped");
    let _ = fs::remove_file(&out_path);

    let resumed = service
        .resume_agent_session(
            &data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: started.session_id,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("resume antigravity tui with parenthesized model");
    assert_eq!(resumed.thread_id, provider_session_id);

    let resume_args = wait_for_probe_args(&out_path);
    let r_idx = resume_args
        .iter()
        .position(|arg| arg == "-r")
        .expect("missing -r arg");
    assert_eq!(
        resume_args.get(r_idx + 1).map(String::as_str),
        Some(provider_session_id)
    );
    let r_model_idx = resume_args
        .iter()
        .position(|arg| arg == "--model")
        .expect("missing --model arg on resume");
    assert_eq!(
        resume_args.get(r_model_idx + 1).map(String::as_str),
        Some("Orchestrator (Neon)")
    );

    let _ = pty.kill_and_wait(started.session_id);
}
