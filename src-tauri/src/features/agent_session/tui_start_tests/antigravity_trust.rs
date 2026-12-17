//! Antigravity TUI worktree 启动与续接注入会话级 `--settings trustedWorkspaces` 集成测试。

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use super::*;
use crate::types::agent_session::ResumeAgentSessionInput;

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
    let deadline = Instant::now() + crate::agent::test_support::PTY_PROBE_TIMEOUT;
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

fn extract_trusted_workspaces(args: &[String]) -> Vec<String> {
    let settings_idx = args
        .iter()
        .position(|arg| arg == "--settings")
        .unwrap_or_else(|| panic!("expected --settings in argv: {args:?}"));
    let raw_json = args
        .get(settings_idx + 1)
        .unwrap_or_else(|| panic!("expected json value after --settings: {args:?}"));
    let parsed: serde_json::Value = serde_json::from_str(raw_json)
        .unwrap_or_else(|err| panic!("invalid --settings json `{raw_json}`: {err}"));
    parsed["trustedWorkspaces"]
        .as_array()
        .expect("trustedWorkspaces array")
        .iter()
        .map(|entry| entry.as_str().expect("string").to_string())
        .collect()
}

#[test]
fn issue_tui_start_and_resume_pass_trusted_workspaces_without_polluting_snapshot() {
    let temp_dir = tempdir().expect("temp");
    let home_dir = temp_dir.path().to_path_buf();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("create data dir");
    let repo_dir = home_dir.join("repo");
    create_git_repo(&repo_dir);

    let probe_script = home_dir.join("fake-agy-probe.sh");
    let probe_out = home_dir.join("agy-argv.txt");
    write_argv_probe(&probe_script, &probe_out);

    let database = open_db(&data_dir);
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'Demo', ?1, 1, 1)",
            params![repo_dir.to_string_lossy()],
        )
        .expect("project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Antigravity', 'antigravity', ?1, 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            params![probe_script.to_string_lossy()],
        )
        .expect("profile");
    database
        .connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (11, 1, 437, 'Worktree trust', 'desc', 'backlog', 1, 1, 0)",
            [],
        )
        .expect("issue");

    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let svc = service(&database.connection);

    let started = svc
        .start_agent_session_with_runtime(
            &data_dir,
            StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: "fix issue 437".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
        )
        .expect("start antigravity worktree tui");

    let start_args = wait_for_probe_args(&probe_out);
    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");

    // DB snapshot must remain clean (no --settings persisted).
    assert_eq!(
        record.command_snapshot,
        format!("{} --dangerously-skip-permissions", probe_script.display())
    );
    assert!(!record.command_snapshot.contains("--settings"));

    // Spawn argv must trust the new worktree directory and preserve -i <prompt>.
    let start_trusted = extract_trusted_workspaces(&start_args);
    assert!(
        start_trusted.contains(&record.working_dir),
        "expected worktree `{}` in {start_trusted:?}",
        record.working_dir
    );
    let prompt_flag = start_args
        .iter()
        .position(|arg| arg == "-i")
        .expect("expected -i prompt flag");
    assert_eq!(
        start_args.get(prompt_flag + 1).map(String::as_str),
        Some("fix issue 437")
    );

    // Stop PTY, attach provider_session_id, and resume -> must also inject --settings.
    let _ = pty.kill_and_wait(started.session_id);
    let _ = fs::remove_file(&probe_out);
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET status = 'stopped', provider_session_id = 'agy-sid-437' WHERE id = ?1",
            params![started.session_id],
        )
        .expect("seed stopped session");

    svc.resume_agent_session(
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
    .expect("resume antigravity worktree tui");

    let resume_args = wait_for_probe_args(&probe_out);
    let resume_idx = resume_args
        .iter()
        .position(|arg| arg == "-r")
        .expect("expected -r flag on resume");
    assert_eq!(
        resume_args.get(resume_idx + 1).map(String::as_str),
        Some("agy-sid-437")
    );
    let resume_trusted = extract_trusted_workspaces(&resume_args);
    assert!(
        resume_trusted.contains(&record.working_dir),
        "expected worktree `{}` in {resume_trusted:?}",
        record.working_dir
    );

    let after_resume = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session record");
    assert!(!after_resume.command_snapshot.contains("--settings"));

    let _ = pty.kill_and_wait(started.session_id);
}
