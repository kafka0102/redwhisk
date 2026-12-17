use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::start_progress::format_git_worktree_add_command;
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, service as tui_service, test_pty, write_sleep_script,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_session::{
    IssueSessionStartProgressEvent, IssueSessionStartProgressPhase, ResumeAgentSessionInput,
};

fn seed_reopen_tui_session(
    conn: &Connection,
    repo_path: &str,
    command_snapshot: &str,
    worktree_dir: &str,
    worktree_setup_command: Option<&str>,
) -> i64 {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Demo', ?1, 1, 1)",
        params![repo_path],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (
           101, 'Codex TUI', 'codex', 'codex', 'project', 1, 'full-access', 1,
           '', '', 0, 'tui', 1
         )",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO issues (
           id, project_id, number, title, description, status, created_at, updated_at, del
         ) VALUES (11, 1, 1, 'Issue', 'd', 'completed', 1, 1, 0)",
        [],
    )
    .expect("issue");
    let log_path = format!("{repo_path}/session-tui.log");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot, log_path,
           workspace_mode, worktree_owner, workspace_branch, workspace_path, worktree_setup_command,
           last_active_at, started_at, display_mode, del
         ) VALUES (
           40, 1, 1, 11, NULL, 101, 'thread-reopen-progress',
           'closed', 'none', ?1, ?2, '', ?3,
           'worktree', 'redwhisk', 'issue-1', ?1, ?4,
           1, 1, 'tui', 0
         )",
        params![
            worktree_dir,
            command_snapshot,
            log_path,
            worktree_setup_command
        ],
    )
    .expect("session");
    40
}

fn run_reopen_and_collect_events(
    data_dir: &Path,
    conn: &Connection,
    pty: &PtySessionManager,
    session_id: i64,
    workspace_branch: Option<String>,
) -> Vec<IssueSessionStartProgressEvent> {
    let events = Arc::new(Mutex::new(Vec::<IssueSessionStartProgressEvent>::new()));
    let sink_ref = Arc::clone(&events);
    let sink = move |event: IssueSessionStartProgressEvent| {
        sink_ref.lock().unwrap().push(event);
    };
    tui_service(conn)
        .resume_agent_session_with_issue_flag_and_progress(
            data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id,
                reopen_completed: true,
                workspace_branch,
            },
            &AgentSessionRegistry::new(),
            &AgentEventBroadcaster::new(),
            pty,
            Some(&sink),
        )
        .expect("reopen agent session");
    let _ = pty.kill(session_id);
    let collected = events.lock().unwrap().clone();
    collected
}

#[test]
fn resume_reopen_completed_emits_progress_when_rebuilding_missing_worktree_only() {
    let (_pty_guard, pty) = test_pty();

    for (setup_cmd, expect_setup_phase) in [
        (Some("  touch rebuilt_marker.txt  "), true),
        (Some("   "), false),
    ] {
        let temp_dir = tempdir().expect("temp");
        let repo_dir = temp_dir.path().join("repo");
        create_git_repo(&repo_dir);
        run_git(&repo_dir, &["branch", "kept-branch"]);
        let worktree_dir = repo_dir.join(".worktrees").join("issue-1");
        let script = temp_dir.path().join("fake-tui.sh");
        write_sleep_script(&script);

        let database = open_db(temp_dir.path());
        let session_id = seed_reopen_tui_session(
            &database.connection,
            &repo_dir.to_string_lossy(),
            &script.to_string_lossy(),
            &worktree_dir.to_string_lossy(),
            setup_cmd,
        );

        let events = run_reopen_and_collect_events(
            temp_dir.path(),
            &database.connection,
            &pty,
            session_id,
            Some("kept-branch".to_string()),
        );

        let mut expected = vec![IssueSessionStartProgressEvent {
            project_id: 1,
            issue_id: 11,
            phase: IssueSessionStartProgressPhase::CreatingWorktree,
            command: Some(format_git_worktree_add_command(
                "issue-1",
                &worktree_dir.to_string_lossy(),
                "kept-branch",
            )),
        }];
        if expect_setup_phase {
            expected.push(IssueSessionStartProgressEvent {
                project_id: 1,
                issue_id: 11,
                phase: IssueSessionStartProgressPhase::RunningSetupCommand,
                command: Some("touch rebuilt_marker.txt".to_string()),
            });
            assert!(Path::new(&worktree_dir)
                .join("rebuilt_marker.txt")
                .is_file());
        }
        expected.push(IssueSessionStartProgressEvent {
            project_id: 1,
            issue_id: 11,
            phase: IssueSessionStartProgressPhase::StartingSession,
            command: None,
        });
        assert_eq!(events, expected);
    }
}

#[test]
fn resume_reopen_completed_skips_progress_when_worktree_dir_already_exists() {
    let (_pty_guard, pty) = test_pty();
    let temp_existing = tempdir().expect("temp existing");
    let repo_existing = temp_existing.path().join("repo");
    create_git_repo(&repo_existing);
    let wt_existing = repo_existing.join(".worktrees").join("issue-1");
    run_git(&repo_existing, &["branch", "issue-1"]);
    run_git(
        &repo_existing,
        &["worktree", "add", &wt_existing.to_string_lossy(), "issue-1"],
    );
    let script_existing = temp_existing.path().join("fake-tui.sh");
    write_sleep_script(&script_existing);
    let db_existing = open_db(temp_existing.path());
    let sid_existing = seed_reopen_tui_session(
        &db_existing.connection,
        &repo_existing.to_string_lossy(),
        &script_existing.to_string_lossy(),
        &wt_existing.to_string_lossy(),
        Some("touch should_not_run.txt"),
    );

    // 传入非空目标分支以越过 requested_branch == None 守卫，独立锁定 Path::new(&cwd).is_dir() 门控。
    let existing_events = run_reopen_and_collect_events(
        temp_existing.path(),
        &db_existing.connection,
        &pty,
        sid_existing,
        Some("main".to_string()),
    );
    assert!(existing_events.is_empty());
    assert!(!wt_existing.join("should_not_run.txt").exists());
    let record = AgentSessionRepository::new(&db_existing.connection)
        .find_by_id(sid_existing)
        .expect("find")
        .expect("session");
    assert_eq!(record.target_branch, None);
}

#[test]
fn resume_reopen_completed_skips_progress_when_workspace_branch_is_none() {
    let (_pty_guard, pty) = test_pty();
    let temp_dir = tempdir().expect("temp none");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    run_git(&repo_dir, &["branch", "issue-1"]);
    let worktree_dir = repo_dir.join(".worktrees").join("issue-1");
    let script = temp_dir.path().join("fake-tui.sh");
    write_sleep_script(&script);
    let database = open_db(temp_dir.path());
    let session_id = seed_reopen_tui_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
        &worktree_dir.to_string_lossy(),
        None,
    );

    // worktree 目录不存在时传入 None，独立锁定 requested_branch == None 提前返回而不发射进度事件。
    let events = run_reopen_and_collect_events(
        temp_dir.path(),
        &database.connection,
        &pty,
        session_id,
        None,
    );
    assert!(events.is_empty());
    assert!(worktree_dir.is_dir());
    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(record.target_branch, None);
}

#[test]
fn resume_reopen_completed_emits_copying_worktree_includes_before_setup() {
    let (_pty_guard, pty) = test_pty();
    for (setup_cmd, expect_setup) in [(Some("test -f .env"), true), (None, false)] {
        let temp_dir = tempdir().expect("temp include");
        let repo_dir = temp_dir.path().join("repo");
        create_git_repo(&repo_dir);
        std::fs::write(repo_dir.join(".gitignore"), ".env\n").unwrap();
        std::fs::write(repo_dir.join(".worktreeinclude"), ".env\n").unwrap();
        run_git(&repo_dir, &["add", ".gitignore", ".worktreeinclude"]);
        run_git(&repo_dir, &["commit", "-m", "add worktreeinclude"]);
        run_git(&repo_dir, &["branch", "kept-branch"]);
        std::fs::write(repo_dir.join(".env"), "REOPEN=1\n").unwrap();

        let worktree_dir = repo_dir.join(".worktrees").join("issue-1");
        let script = temp_dir.path().join("fake-tui.sh");
        write_sleep_script(&script);
        let database = open_db(temp_dir.path());
        let session_id = seed_reopen_tui_session(
            &database.connection,
            &repo_dir.to_string_lossy(),
            &script.to_string_lossy(),
            &worktree_dir.to_string_lossy(),
            setup_cmd,
        );

        let events = run_reopen_and_collect_events(
            temp_dir.path(),
            &database.connection,
            &pty,
            session_id,
            Some("kept-branch".to_string()),
        );
        let mut expected_phases = vec![
            (
                IssueSessionStartProgressPhase::CreatingWorktree,
                Some(format_git_worktree_add_command(
                    "issue-1",
                    &worktree_dir.to_string_lossy(),
                    "kept-branch",
                )),
            ),
            (
                IssueSessionStartProgressPhase::CopyingWorktreeIncludes,
                Some(".worktreeinclude".to_string()),
            ),
        ];
        if expect_setup {
            expected_phases.push((
                IssueSessionStartProgressPhase::RunningSetupCommand,
                Some("test -f .env".to_string()),
            ));
        }
        expected_phases.push((IssueSessionStartProgressPhase::StartingSession, None));
        let actual: Vec<_> = events.into_iter().map(|e| (e.phase, e.command)).collect();
        assert_eq!(actual, expected_phases);
    }
}
