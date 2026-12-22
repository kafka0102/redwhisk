use std::path::Path;
use std::process::Command;

use rusqlite::params;

use super::service::IssueService;
use super::session_runtime_cleanup::shutdown_issue_session_after_status_change;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::app_preferences_repository::{
    AppPreferencesRepository, ENABLE_BLOCKED_STAGE_PREFERENCE_KEY,
    ENABLE_PLANNING_STAGE_PREFERENCE_KEY,
};
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::project::ProjectService;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_profile::{AgentScope, AgentType};
use crate::types::agent_session::{AgentSessionStatus, WorkspaceMode, WorktreeOwner};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{AdvanceIssueStatusInput, CreateIssueInput, IssueRecord, IssueStatus};
use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
use crate::types::project_terminal::CreateTemporaryProjectTerminalInput;

pub(super) fn setup_project_db(root: &Path) -> (rusqlite::Connection, i64, i64) {
    let repo_dir = root.join("repo");
    std::fs::create_dir_all(&repo_dir).expect("repo dir");
    for args in [
        vec!["init"],
        vec!["config", "user.name", "Test"],
        vec!["config", "user.email", "test@redwhisk.local"],
        vec!["commit", "--allow-empty", "-m", "init"],
    ] {
        let status = Command::new("git")
            .args(&args)
            .current_dir(&repo_dir)
            .status()
            .expect("git");
        assert!(status.success());
    }
    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir).expect("data dir");
    let project = ProjectService::create_project_in_data_dir(
        &data_dir,
        CreateProjectInput {
            name: "demo".to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            ..Default::default()
        },
    )
    .expect("create project");
    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    let profile = AgentProfileRepository::new(&db.connection)
        .save_profile(
            None,
            "Codex",
            AgentType::Codex,
            "codex",
            &AgentScope::Project,
            Some(project.id),
            "full-auto",
            false,
            "",
            "",
            "json",
            true,
        )
        .expect("profile");
    (db.connection, project.id, profile.id)
}

pub(super) fn issue_service(conn: &rusqlite::Connection) -> IssueService<'_> {
    IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn))
}

pub(super) fn create_backlog_issue(
    svc: &IssueService<'_>,
    project_id: i64,
    title: &str,
) -> IssueRecord {
    svc.create_issue(CreateIssueInput {
        project_id,
        title: title.to_string(),
        description: String::new(),
        attachments: Vec::new(),
        label_ids: Vec::new(),
        status: None,
    })
    .expect("create backlog issue")
}

pub(super) fn attach_session(
    conn: &rusqlite::Connection,
    project_id: i64,
    issue_id: i64,
    profile_id: i64,
    log_path: &Path,
) -> i64 {
    std::fs::write(log_path, "{\"type\":\"note\"}\n").expect("write log");
    let tx = conn.unchecked_transaction().expect("tx");
    let session = AgentSessionRepository::insert_in_transaction(
        &tx,
        project_id,
        issue_id,
        profile_id,
        None,
        "/tmp/repo",
        "codex",
        "",
        &WorkspaceMode::CurrentBranch,
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        None,
        None,
        &log_path.to_string_lossy(),
        "json",
        1,
    )
    .expect("insert session");
    tx.commit().expect("commit");
    session.id
}

#[test]
fn planning_transition_closes_and_soft_deletes_session_and_rejects_when_disabled() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let svc = issue_service(&conn);
    let issue = create_backlog_issue(&svc, project_id, "Run then plan");
    let prev_issue = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: issue.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        })
        .expect("to running");
    let log_path = temp.path().join("data").join("plan-return.jsonl");
    let session_id = attach_session(&conn, project_id, issue.id, profile_id, &log_path);
    let prev_with_session = IssueRepository::new(&conn)
        .find_by_id(issue.id)
        .expect("find")
        .expect("exists");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let terminals = ProjectTerminalRegistry::new();
    let term = ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
        temp.path().join("data"),
        CreateTemporaryProjectTerminalInput {
            project_id,
            agent_session_id: session_id,
        },
        &terminals,
        &pty,
    )
    .expect("temp terminal");

    let planned = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: prev_issue.id,
            target_status: IssueStatus::Planning,
            skip_remote_close: false,
        })
        .expect("running -> planning");
    assert_eq!(planned.status, IssueStatus::Planning);
    assert_eq!(planned.linked_session_id, None);
    assert!(!log_path.exists(), "runtime log must be deleted");

    let del_flag: i64 = conn
        .query_row(
            "SELECT del FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .expect("session row");
    assert_eq!(del_flag, 1);

    let closed_payload: String = conn
        .query_row(
            "SELECT payload_json FROM session_events WHERE session_id = ?1 AND event_type = 'session_closed'",
            params![session_id],
            |r| r.get(0),
        )
        .expect("session closed event");
    let closed_json: serde_json::Value = serde_json::from_str(&closed_payload).expect("json");
    assert_eq!(closed_json["reason"], "status_menu_planning_return");

    let shutdown = shutdown_issue_session_after_status_change(
        &pty,
        &registry,
        &terminals,
        Some(&prev_with_session),
        &planned,
    );
    assert_eq!(shutdown, Some((session_id, "session_updated")));
    assert!(!pty.contains(term.session_id));

    AppPreferencesRepository::new(&conn)
        .set(ENABLE_PLANNING_STAGE_PREFERENCE_KEY, "false")
        .expect("disable planning");
    let backlog = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: planned.id,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        })
        .expect("to backlog");
    let err = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: backlog.id,
            target_status: IssueStatus::Planning,
            skip_remote_close: false,
        })
        .expect_err("disabled planning must reject");
    assert_eq!(err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("stageDisabled"));
}

#[test]
fn blocked_transition_stops_running_session_keeps_log_and_allows_forward_to_running_or_review() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let svc = issue_service(&conn);
    let issue = create_backlog_issue(&svc, project_id, "Block me");
    let running = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: issue.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        })
        .expect("running");
    let log_path = temp.path().join("data").join("blocked-keep.jsonl");
    let session_id = attach_session(&conn, project_id, running.id, profile_id, &log_path);
    let prev_with_session = IssueRepository::new(&conn)
        .find_by_id(running.id)
        .expect("find")
        .expect("exists");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let terminals = ProjectTerminalRegistry::new();
    let term = ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
        temp.path().join("data"),
        CreateTemporaryProjectTerminalInput {
            project_id,
            agent_session_id: session_id,
        },
        &terminals,
        &pty,
    )
    .expect("temp terminal");

    let blocked = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: running.id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect("running -> blocked");
    assert_eq!(blocked.status, IssueStatus::Blocked);
    assert_eq!(blocked.linked_session_id, Some(session_id));
    assert_eq!(
        blocked.linked_session_status,
        Some(AgentSessionStatus::Stopped)
    );
    assert!(log_path.is_file(), "blocked must preserve session log");

    let exit_payload: String = conn
        .query_row(
            "SELECT payload_json FROM session_events WHERE session_id = ?1 AND event_type = 'session_exited'",
            params![session_id],
            |r| r.get(0),
        )
        .expect("session exited event");
    let exit_json: serde_json::Value = serde_json::from_str(&exit_payload).expect("json");
    assert_eq!(exit_json["reason"], "status_menu_blocked");
    assert_eq!(exit_json["status"], "stopped");

    let shutdown = shutdown_issue_session_after_status_change(
        &pty,
        &registry,
        &terminals,
        Some(&prev_with_session),
        &blocked,
    );
    assert_eq!(shutdown, Some((session_id, "session_updated")));
    assert!(!pty.contains(term.session_id));

    let resumed_running = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: blocked.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        })
        .expect("blocked -> running");
    assert_eq!(resumed_running.status, IssueStatus::Running);
    let reblocked = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: resumed_running.id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect("running -> blocked again");
    let reviewed = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: reblocked.id,
            target_status: IssueStatus::Review,
            skip_remote_close: false,
        })
        .expect("blocked -> review");
    assert_eq!(reviewed.status, IssueStatus::Review);

    let done_issue = create_backlog_issue(&svc, project_id, "Done");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: done_issue.id,
        target_status: IssueStatus::Completed,
        skip_remote_close: false,
    })
    .expect("complete");
    let err = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: done_issue.id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect_err("completed cannot move to blocked");
    assert_eq!(
        err.reason.as_deref(),
        Some("completedCanOnlyReturnToBacklog")
    );

    AppPreferencesRepository::new(&conn)
        .set(ENABLE_BLOCKED_STAGE_PREFERENCE_KEY, "false")
        .expect("disable blocked");
    let err = svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id,
            issue_id: reviewed.id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect_err("disabled blocked must reject");
    assert_eq!(err.reason.as_deref(), Some("stageDisabled"));
}
