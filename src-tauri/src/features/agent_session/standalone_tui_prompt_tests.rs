use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use tempfile::tempdir;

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
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::service::AgentSessionService;
use crate::types::agent_session::{StartStandaloneAgentSessionInput, WorkspaceMode};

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

fn seed_tui_db(
    data_dir: &Path,
    repo_path: &str,
    codex_cmd: &str,
    opencode_cmd: &str,
) -> crate::db::connection::Database {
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
             ) VALUES
             (201, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1),
             (202, 'OpenCode TUI', 'opencode', ?2, 'project', 1, 'auto', 0, '', '', 0, 'tui', 1)",
            params![codex_cmd, opencode_cmd],
        )
        .expect("insert tui profiles");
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
fn standalone_tui_with_initial_prompt_injects_prompt_and_sets_prompt_title_source() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let codex_script = temp.path().join("fake-codex.sh");
    let codex_out = temp.path().join("codex-args.txt");
    write_argv_probe(&codex_script, &codex_out);

    let opencode_script = temp.path().join("fake-opencode.sh");
    let opencode_out = temp.path().join("opencode-args.txt");
    write_argv_probe(&opencode_script, &opencode_out);

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &codex_script.to_string_lossy(),
        &opencode_script.to_string_lossy(),
    );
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
                model: None,
                title: None,
                initial_prompt: Some("  Fix login bug  ".to_string()),
            },
            &pty,
            &registry,
            &broadcaster,
            &UnusedFactory,
        )
        .expect("start codex tui with initial_prompt");

    let args = wait_for_probe_args(&codex_out);
    assert_eq!(args.last().map(String::as_str), Some("Fix login bug"));

    let session_repo = AgentSessionRepository::new(&database.connection);
    let standalone_repo = AgentSessionStandaloneRepository::new(&database.connection);
    let record = session_repo
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert_eq!(record.prompt_snapshot, "Fix login bug");
    assert_eq!(record.title.as_deref(), Some("Fix login bug"));
    assert_eq!(
        standalone_repo
            .title_source_for_session(started.session_id)
            .expect("title_source")
            .as_deref(),
        Some("prompt")
    );
    let _ = pty.kill_and_wait(started.session_id);

    // 验证 OpenCode 复用 plan_tui_initial_prompt（通过 --prompt 参数注入）。
    let opencode_started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 202,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: Some("Investigate API timeout".to_string()),
            },
            &pty,
            &registry,
            &broadcaster,
            &UnusedFactory,
        )
        .expect("start opencode tui with initial_prompt");

    let opencode_args = wait_for_probe_args(&opencode_out);
    let prompt_flag_idx = opencode_args
        .iter()
        .position(|arg| arg == "--prompt")
        .expect("opencode should receive --prompt flag");
    assert_eq!(
        opencode_args.get(prompt_flag_idx + 1).map(String::as_str),
        Some("Investigate API timeout")
    );
    let opencode_record = session_repo
        .find_by_id(opencode_started.session_id)
        .expect("find opencode session")
        .expect("opencode record");
    assert_eq!(opencode_record.prompt_snapshot, "Investigate API timeout");
    assert_eq!(
        opencode_record.title.as_deref(),
        Some("Investigate API timeout")
    );
    assert_eq!(
        standalone_repo
            .title_source_for_session(opencode_started.session_id)
            .expect("opencode title_source")
            .as_deref(),
        Some("prompt")
    );
    let _ = pty.kill_and_wait(opencode_started.session_id);
}

#[test]
fn standalone_tui_with_explicit_title_and_initial_prompt_preserves_user_title() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let codex_script = temp.path().join("fake-codex.sh");
    let codex_out = temp.path().join("codex-args.txt");
    write_argv_probe(&codex_script, &codex_out);

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &codex_script.to_string_lossy(),
        &codex_script.to_string_lossy(),
    );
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
                model: None,
                title: Some("Manual Title".to_string()),
                initial_prompt: Some("Fix login bug".to_string()),
            },
            &pty,
            &registry,
            &broadcaster,
            &UnusedFactory,
        )
        .expect("start codex tui with title and prompt");

    let args = wait_for_probe_args(&codex_out);
    assert_eq!(args.last().map(String::as_str), Some("Fix login bug"));

    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("record");
    assert_eq!(record.prompt_snapshot, "Fix login bug");
    assert_eq!(record.title.as_deref(), Some("Manual Title"));
    assert_eq!(
        AgentSessionStandaloneRepository::new(&database.connection)
            .title_source_for_session(started.session_id)
            .expect("title_source")
            .as_deref(),
        Some("user")
    );
    let _ = pty.kill_and_wait(started.session_id);
}

#[test]
fn standalone_tui_with_none_or_blank_initial_prompt_keeps_placeholder_and_no_prompt() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let script_none = temp.path().join("fake-codex-none.sh");
    let out_none = temp.path().join("args-none.txt");
    write_argv_probe(&script_none, &out_none);

    let script_blank = temp.path().join("fake-codex-blank.sh");
    let out_blank = temp.path().join("args-blank.txt");
    write_argv_probe(&script_blank, &out_blank);

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &script_none.to_string_lossy(),
        &script_blank.to_string_lossy(),
    );
    database
        .connection
        .execute(
            "UPDATE agent_profiles SET agent_type = 'codex', mode = 'full-access', dangerous = 1 WHERE id = 202",
            [],
        )
        .expect("switch profile 202 to codex");
    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let session_repo = AgentSessionRepository::new(&database.connection);
    let standalone_repo = AgentSessionStandaloneRepository::new(&database.connection);

    for (profile_id, initial_prompt, out_path) in [
        (201, None, &out_none),
        (202, Some("   \n\t  ".to_string()), &out_blank),
    ] {
        let started = service
            .start_standalone_agent_session(
                &data_dir,
                StartStandaloneAgentSessionInput {
                    project_id: 1,
                    agent_profile_id: profile_id,
                    workspace_mode: Some(WorkspaceMode::CurrentBranch),
                    target_branch: None,
                    worktree_setup_command: None,
                    model: None,
                    title: None,
                    initial_prompt,
                },
                &pty,
                &registry,
                &broadcaster,
                &UnusedFactory,
            )
            .expect("start standalone tui without prompt");

        let args = wait_for_probe_args(out_path);
        assert!(
            args.iter().all(|arg| !arg.trim().is_empty()),
            "blank prompt must not be passed as argv: {args:?}"
        );
        assert_eq!(
            args,
            vec!["--dangerously-bypass-approvals-and-sandbox".to_string()]
        );

        let record = session_repo
            .find_by_id(started.session_id)
            .expect("find session")
            .expect("record");
        assert_eq!(record.prompt_snapshot, "");
        assert_eq!(record.title, None);
        assert_eq!(
            standalone_repo
                .title_source_for_session(started.session_id)
                .expect("title_source")
                .as_deref(),
            Some("placeholder")
        );
        let _ = pty.kill_and_wait(started.session_id);
    }
}

#[test]
fn standalone_antigravity_tui_injects_trusted_workspaces_with_and_without_prompt() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let (script_a, out_a) = (temp.path().join("agy-a.sh"), temp.path().join("agy-a.txt"));
    let (script_b, out_b) = (temp.path().join("agy-b.sh"), temp.path().join("agy-b.txt"));
    write_argv_probe(&script_a, &out_a);
    write_argv_probe(&script_b, &out_b);

    let database = seed_tui_db(
        &data_dir,
        &repo.to_string_lossy(),
        &script_a.to_string_lossy(),
        &script_b.to_string_lossy(),
    );
    database
        .connection
        .execute(
            "UPDATE agent_profiles SET agent_type = 'antigravity', mode = 'full-access', dangerous = 1 WHERE id IN (201, 202)",
            [],
        )
        .expect("switch profiles to antigravity");

    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let session_repo = AgentSessionRepository::new(&database.connection);

    for (profile_id, prompt, out_path) in [
        (201, Some("Inspect worktree".to_string()), &out_a),
        (202, None, &out_b),
    ] {
        let started = service
            .start_standalone_agent_session(
                &data_dir,
                StartStandaloneAgentSessionInput {
                    project_id: 1,
                    agent_profile_id: profile_id,
                    workspace_mode: Some(WorkspaceMode::Worktree),
                    target_branch: Some("main".to_string()),
                    worktree_setup_command: None,
                    model: None,
                    title: None,
                    initial_prompt: prompt.clone(),
                },
                &pty,
                &registry,
                &broadcaster,
                &UnusedFactory,
            )
            .expect("start standalone antigravity tui");

        let args = wait_for_probe_args(out_path);
        let record = session_repo
            .find_by_id(started.session_id)
            .expect("find session")
            .expect("record");
        assert!(!record.command_snapshot.contains("--settings"));

        let idx = args
            .iter()
            .position(|arg| arg == "--settings")
            .expect("missing --settings");
        let parsed: serde_json::Value = serde_json::from_str(&args[idx + 1]).expect("json");
        let trusted: Vec<&str> = parsed["trustedWorkspaces"]
            .as_array()
            .expect("array")
            .iter()
            .filter_map(serde_json::Value::as_str)
            .collect();
        assert!(
            trusted.contains(&record.working_dir.as_str()),
            "{trusted:?}"
        );
        if let Some(expected) = prompt.as_deref() {
            let p_idx = args.iter().position(|a| a == "-i").expect("missing -i");
            assert_eq!(args.get(p_idx + 1).map(String::as_str), Some(expected));
        } else {
            assert!(!args.iter().any(|a| a == "-i"), "{args:?}");
        }
        let _ = pty.kill_and_wait(started.session_id);
    }
}
