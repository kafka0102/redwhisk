use std::ffi::OsString;
use std::fs;
use std::path::Path;

use rusqlite::params;
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::ResumeAgentSessionInput;
use crate::types::errors::CommandErrorCode;

use super::log_path::build_standalone_archive_log_path;
use super::original_session_tests::ShellGuard;
use super::tui_start_tests::{create_git_repo, open_db, service, test_pty, write_sleep_script};

fn seed_standalone_tui_session(
    data_dir: &Path,
    repo_dir: &Path,
    command: &str,
    status: &str,
    log_path: &str,
) -> crate::db::connection::Database {
    let database = open_db(data_dir);
    let conn = &database.connection;
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Demo', ?1, 1, 1)",
        params![repo_dir.to_string_lossy().as_ref()],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (101, 'Codex', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1)",
        params![command],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot, log_path,
           last_active_at, started_at, display_mode, del
         ) VALUES (
           40, 1, 1, NULL, NULL, 101, 'thread-standalone-resume',
           ?1, 'none', ?2, ?3, '', ?4, 1, 1, 'tui', 0
         )",
        params![
            status,
            repo_dir.to_string_lossy().as_ref(),
            command,
            log_path
        ],
    )
    .expect("session");
    database
}

#[test]
fn resume_rejects_completed_archived_standalone_session() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let archive_path = build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive path");
    fs::write(&archive_path, "done\n").expect("write archive");
    let db = seed_standalone_tui_session(temp.path(), &repo_dir, "codex", "closed", &archive_path);

    let err = service(&db.connection)
        .resume_agent_session(
            temp.path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 40,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect_err("completed archived standalone cannot resume");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("completedStandaloneSessionCannotRun")
    );
}

#[test]
fn resume_rejects_completed_archived_standalone_session_even_with_reopen_completed() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let archive_path = build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive path");
    fs::write(&archive_path, "done\n").expect("write archive");
    let db = seed_standalone_tui_session(temp.path(), &repo_dir, "codex", "closed", &archive_path);

    let err = service(&db.connection)
        .resume_agent_session(
            temp.path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 40,
                reopen_completed: true,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect_err("completed archived standalone cannot reopen even when reopen_completed=true");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("completedStandaloneSessionCannotRun")
    );
}

#[test]
fn resume_allows_unarchived_closed_and_stopped_standalone_sessions() {
    let (_pty_guard, pty) = test_pty();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let _shell = ShellGuard::set("/bin/sh");

    // Case 1: 未归档 Closed（TUI exit 0，日志仍在 runtime/）应允许续接。
    let temp_runtime = tempdir().expect("temp runtime");
    let repo_runtime = temp_runtime.path().join("repo");
    create_git_repo(&repo_runtime);
    let script_runtime = temp_runtime.path().join("codex");
    write_sleep_script(&script_runtime);
    let runtime_log = temp_runtime
        .path()
        .join("session-logs/runtime/project-1/standalone-1.log");
    fs::create_dir_all(runtime_log.parent().expect("parent")).expect("dir");
    fs::write(&runtime_log, "exited 0\n").expect("write runtime");
    let db_runtime = seed_standalone_tui_session(
        temp_runtime.path(),
        &repo_runtime,
        script_runtime.to_string_lossy().as_ref(),
        "closed",
        runtime_log.to_string_lossy().as_ref(),
    );
    let res_runtime = service(&db_runtime.connection)
        .resume_agent_session(
            temp_runtime.path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 40,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect("unarchived closed standalone should resume");
    assert_eq!(res_runtime.session_id, 40);
    let _ = pty.kill(40);

    // Case 2: Stopped（即使 log_path 指向 archive/）应允许续接。
    let temp_stopped = tempdir().expect("temp stopped");
    let repo_stopped = temp_stopped.path().join("repo");
    create_git_repo(&repo_stopped);
    let script_stopped = temp_stopped.path().join("codex");
    write_sleep_script(&script_stopped);
    let archive_path =
        build_standalone_archive_log_path(temp_stopped.path(), 1, 1).expect("archive path");
    fs::write(&archive_path, "").expect("write archive");
    let db_stopped = seed_standalone_tui_session(
        temp_stopped.path(),
        &repo_stopped,
        script_stopped.to_string_lossy().as_ref(),
        "stopped",
        &archive_path,
    );
    let res_stopped = service(&db_stopped.connection)
        .resume_agent_session(
            temp_stopped.path(),
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: 40,
                reopen_completed: false,
                workspace_branch: None,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            &pty,
        )
        .expect("stopped standalone should resume");
    assert_eq!(res_stopped.session_id, 40);
    let _ = pty.kill(40);
}
