//! OpenCode TUI 启动与续接的模型透传及 `OPENCODE_CONFIG_CONTENT` 环境注入测试。

use std::time::Duration;

use super::*;
use crate::types::agent_session::ResumeAgentSessionInput;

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
