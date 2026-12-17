//! OpenCode TUI 启动与续接的模型透传及 `OPENCODE_CONFIG_CONTENT` 环境注入测试。

use std::ffi::OsString;
use std::time::{Duration, Instant};

use super::*;
use crate::agent::test_support::pty_test_lock;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::ResumeAgentSessionInput;

struct XdgDataHomeGuard(Option<OsString>);

impl XdgDataHomeGuard {
    fn clear() -> Self {
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::remove_var("XDG_DATA_HOME");
        Self(prev)
    }
}

impl Drop for XdgDataHomeGuard {
    fn drop(&mut self) {
        match self.0.take() {
            Some(prev) => std::env::set_var("XDG_DATA_HOME", prev),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
    }
}

fn write_opencode_capture_db(home_dir: &Path, session_id: &str, cwd: &Path, time_created: i64) {
    let db_path = home_dir
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    fs::create_dir_all(db_path.parent().expect("db parent")).expect("create db dir");
    let conn = Connection::open(&db_path).expect("open opencode db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session (
            id TEXT PRIMARY KEY,
            parent_id TEXT,
            directory TEXT,
            time_created INTEGER
        );",
    )
    .expect("create table");
    conn.execute(
        "INSERT OR REPLACE INTO session (id, parent_id, directory, time_created)
         VALUES (?1, NULL, ?2, ?3)",
        params![session_id, cwd.to_string_lossy().as_ref(), time_created],
    )
    .expect("insert session");
}

fn write_opencode_probe_script(path: &Path, probe_out: &Path) {
    let tmp_out = probe_out.with_extension("tmp");
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = \"models\" ]; then\n  printf 'opencode/glm-5-free\\n'\n  exit 0\nfi\nprintf 'ENV=%s\\n' \"${{OPENCODE_CONFIG_CONTENT:-}}\" > \"{tmp}\"\nfor a in \"$@\"; do\n  printf 'ARG=%s\\n' \"$a\" >> \"{tmp}\"\ndone\nmv \"{tmp}\" \"{out}\"\nsleep 30\n",
        tmp = tmp_out.display(),
        out = probe_out.display(),
    );
    fs::write(path, script).expect("write opencode probe script");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

fn read_probe_with_retry(probe_out: &Path) -> (String, Vec<String>) {
    let content = (0..80)
        .find_map(|_| {
            if let Ok(raw) = fs::read_to_string(probe_out) {
                return Some(raw);
            }
            std::thread::sleep(Duration::from_millis(25));
            None
        })
        .expect("probe output must be written by spawned OpenCode TUI process");
    let mut env_value = String::new();
    let mut args = Vec::new();
    for line in content.lines() {
        if let Some(val) = line.strip_prefix("ENV=") {
            env_value = val.to_string();
        } else if let Some(arg) = line.strip_prefix("ARG=") {
            args.push(arg.to_string());
        }
    }
    (env_value, args)
}

fn seed_opencode_profile(connection: &Connection, repo_path: &str, command: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'Demo', ?1, 1, 1)",
            params![repo_path],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'OpenCode TUI', 'opencode', ?1, 'project', 1, 'auto', 0,
               '', '', 0, 'tui', 1
             )",
            params![command],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (11, 1, 1, 'Issue One', 'desc', 'backlog', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
}

#[test]
fn start_issue_opencode_tui_with_model_injects_standalone_and_config_env_without_m_flag() {
    let temp_dir = tempdir().expect("temp");
    let data_dir = temp_dir.path().join("redwhisk-data");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp_dir.path().join("fake-opencode.sh");
    let probe_out = temp_dir.path().join("issue-probe.txt");
    write_opencode_probe_script(&script, &probe_out);

    let database = open_db(&data_dir);
    seed_opencode_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
    );

    let service = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let result = service
        .start_agent_session_with_runtime(
            &data_dir,
            StartAgentSessionInput {
                model: Some("opencode/glm-5-free".to_string()),
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: "hello from opencode issue".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
        )
        .expect("start opencode tui session");

    assert!(pty.contains(result.session_id));
    let (env_value, args) = read_probe_with_retry(&probe_out);
    assert_eq!(env_value, r#"{"model":"opencode/glm-5-free"}"#);
    assert!(
        args.iter().any(|arg| arg == "--standalone"),
        "expected --standalone in argv: {args:?}"
    );
    assert!(
        !args.iter().any(|arg| arg == "-m" || arg.starts_with("-m=")),
        "must not pass -m flag to opencode TUI: {args:?}"
    );

    let _ = pty.kill(result.session_id);
}

#[test]
fn resume_opencode_tui_session_injects_standalone_and_config_env_without_m_flag() {
    let temp_dir = tempdir().expect("temp");
    let data_dir = temp_dir.path().join("redwhisk-data");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp_dir.path().join("fake-opencode.sh");
    let probe_out = temp_dir.path().join("resume-probe.txt");
    write_opencode_probe_script(&script, &probe_out);

    let database = open_db(&data_dir);
    seed_opencode_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
    );
    database
        .connection
        .execute("UPDATE issues SET status = 'running' WHERE id = 11", [])
        .expect("mark issue running");
    let log_path = repo_dir.join("session-tui.log");
    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               startup_model, status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, last_active_at, started_at, display_mode, del
             ) VALUES (
               40, 1, 1, 11, NULL, 101, 'ses_resume_1',
               'opencode/glm-5-free', 'stopped', 'none', ?1, ?2, '',
               ?3, 1, 1, 'tui', 0
             )",
            params![
                repo_dir.to_string_lossy().to_string(),
                script.to_string_lossy().to_string(),
                log_path.to_string_lossy().to_string(),
            ],
        )
        .expect("insert stopped opencode session");

    let service = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let result = service
        .resume_agent_session(
            &data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 40,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("resume opencode tui session");

    assert_eq!(result.session_id, 40);
    assert_eq!(result.thread_id, "ses_resume_1");
    assert!(pty.contains(40));

    let (env_value, args) = read_probe_with_retry(&probe_out);
    assert_eq!(env_value, r#"{"model":"opencode/glm-5-free"}"#);
    assert!(
        args.windows(2).any(|w| w == ["-s", "ses_resume_1"]),
        "expected -s ses_resume_1 in argv: {args:?}"
    );
    assert!(
        args.iter().any(|arg| arg == "--standalone"),
        "expected --standalone in argv: {args:?}"
    );
    assert!(
        !args.iter().any(|arg| arg == "-m" || arg.starts_with("-m=")),
        "must not pass -m flag to opencode TUI resume: {args:?}"
    );

    let _ = pty.kill(40);
}

#[test]
fn backfill_missing_tui_provider_session_id_populates_opencode_and_preserves_existing() {
    let _pty_guard = pty_test_lock();
    let _xdg_guard = XdgDataHomeGuard::clear();
    let temp_dir = tempdir().expect("temp");
    let home_dir = temp_dir.path();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = home_dir.join("repo");
    create_git_repo(&repo_dir);
    let script = home_dir.join("fake-opencode.sh");
    write_sleep_script(&script);

    let database = open_db(&data_dir);
    seed_opencode_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
    );
    database
        .connection
        .execute("UPDATE issues SET status = 'running' WHERE id = 11", [])
        .expect("mark running");

    let started_ms = 1_776_420_000_000_i64;
    let expected_id = "ses_opencode_backfill_1";
    write_opencode_capture_db(home_dir, expected_id, &repo_dir, started_ms + 150);

    for (session_id, issue_id, existing_id, display_mode) in [
        (41_i64, 11_i64, None::<&str>, "tui"),
        (42_i64, 12_i64, Some("   "), "tui"),
        (43_i64, 13_i64, Some("ses_existing_keep"), "tui"),
        (44_i64, 14_i64, None::<&str>, "json"),
    ] {
        if issue_id != 11 {
            database
                .connection
                .execute(
                    "INSERT INTO issues (
                       id, project_id, number, title, description, status, created_at, updated_at, del
                     ) VALUES (?1, 1, ?1, 'Issue Extra', 'desc', 'running', 1, 1, 0)",
                    params![issue_id],
                )
                .expect("insert extra issue");
        }
        let log_path = repo_dir.join(format!("session-tui-{session_id}.log"));
        database
            .connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
                   status, attention, working_dir, command_snapshot, prompt_snapshot,
                   log_path, last_active_at, started_at, display_mode, del
                 ) VALUES (
                   ?1, 1, ?1, ?2, NULL, 101, ?3,
                   'stopped', 'none', ?4, ?5, '',
                   ?6, ?7, ?7, ?8, 0
                 )",
                params![
                    session_id,
                    issue_id,
                    existing_id,
                    repo_dir.to_string_lossy().as_ref(),
                    script.to_string_lossy().as_ref(),
                    log_path.to_string_lossy().as_ref(),
                    started_ms,
                    display_mode,
                ],
            )
            .expect("insert opencode session");
    }

    let svc = service(&database.connection);
    let repo = AgentSessionRepository::new(&database.connection);

    for session_id in [41_i64, 42_i64] {
        let session = repo.find_by_id(session_id).expect("find").expect("session");
        let backfilled =
            crate::features::agent_session::service::backfill_missing_tui_provider_session_id(
                &svc,
                &data_dir,
                &session,
                &AgentType::OpenCode,
            )
            .expect("backfill opencode provider session id");
        assert_eq!(backfilled, expected_id);
        let persisted = repo.find_by_id(session_id).expect("find").expect("session");
        assert_eq!(persisted.provider_session_id.as_deref(), Some(expected_id));
    }

    let json_session = repo.find_by_id(44).expect("find").expect("session");
    assert_eq!(
        crate::features::agent_session::service::backfill_missing_tui_provider_session_id(
            &svc,
            &data_dir,
            &json_session,
            &AgentType::OpenCode,
        ),
        None
    );

    let db_file = home_dir
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    fs::remove_file(&db_file).expect("remove opencode db");

    let existing_session = repo.find_by_id(43).expect("find").expect("session");
    let kept = crate::features::agent_session::service::backfill_missing_tui_provider_session_id(
        &svc,
        &data_dir,
        &existing_session,
        &AgentType::OpenCode,
    )
    .expect("keep existing provider session id");
    assert_eq!(kept, "ses_existing_keep");
    let persisted_existing = repo.find_by_id(43).expect("find").expect("session");
    assert_eq!(
        persisted_existing.provider_session_id.as_deref(),
        Some("ses_existing_keep")
    );
}

#[test]
fn start_runtime_tui_opencode_captures_provider_session_id_in_background() {
    let (_pty_guard, pty) = test_pty();
    let _xdg_guard = XdgDataHomeGuard::clear();
    let temp_dir = tempdir().expect("temp");
    let home_dir = temp_dir.path();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = home_dir.join("repo");
    create_git_repo(&repo_dir);
    let script = home_dir.join("fake-opencode.sh");
    let probe_out = home_dir.join("capture-probe.txt");
    write_opencode_probe_script(&script, &probe_out);

    let database = open_db(&data_dir);
    seed_opencode_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
    );

    let svc = service(&database.connection);
    let started = svc
        .start_agent_session_with_runtime(
            &data_dir,
            StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: "capture opencode session".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
        )
        .expect("start opencode tui");

    let expected_id = "ses_opencode_bg_capture";
    let now_ms = chrono::Utc::now().timestamp_millis();
    write_opencode_capture_db(home_dir, expected_id, &repo_dir, now_ms);

    let repo = AgentSessionRepository::new(&database.connection);
    let deadline = Instant::now() + crate::agent::test_support::PTY_PROBE_TIMEOUT;
    let mut persisted = None;
    while Instant::now() < deadline {
        persisted = repo
            .find_by_id(started.session_id)
            .expect("find")
            .and_then(|record| record.provider_session_id);
        if persisted.as_deref() == Some(expected_id) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = pty.kill(started.session_id);
    assert_eq!(persisted.as_deref(), Some(expected_id));
}
