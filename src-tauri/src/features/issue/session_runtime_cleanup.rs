use std::path::Path;

use serde::Serialize;
use tauri::Emitter;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::AgentSessionStatus;
use crate::types::issue::{DeleteIssueResult, IssueRecord};

const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueAgentSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

pub(super) fn emit_agent_session_list_changed_from_issue(
    app: &tauri::AppHandle,
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
) {
    let _ = app.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        IssueAgentSessionListChangedPayload {
            project_id,
            session_id,
            reason,
        },
    );
}

pub(super) fn shutdown_issue_session_after_status_change(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    previous_issue: Option<&IssueRecord>,
    issue: &IssueRecord,
) -> Option<(i64, &'static str)> {
    if issue.linked_session_status == Some(AgentSessionStatus::Closed) {
        if let Some(session_id) = issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some((session_id, "session_closed"));
        }
        return None;
    }

    let previous_issue = previous_issue?;
    if issue.linked_session_id.is_none() {
        if let Some(session_id) = previous_issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some((session_id, "session_updated"));
        }
    }

    None
}

pub(super) fn shutdown_closed_issue_session(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    issue: &IssueRecord,
) -> Option<i64> {
    if issue.linked_session_status == Some(AgentSessionStatus::Closed) {
        if let Some(session_id) = issue.linked_session_id {
            shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
            return Some(session_id);
        }
    }
    None
}

pub(super) fn shutdown_runtime_session(
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    session_id: i64,
) {
    if pty_sessions.contains(session_id) {
        let _ = pty_sessions.kill(session_id);
    }

    if let Some(handle) = agent_sessions.unregister(session_id) {
        handle.shutdown();
    }

    ProjectTerminalService::close_temporary_terminals_for_agent_session(
        project_terminals,
        pty_sessions,
        session_id,
    );
}

pub(super) fn cleanup_deleted_issue_runtime(
    app: &tauri::AppHandle,
    data_dir: &Path,
    project_id: i64,
    pty_sessions: &PtySessionManager,
    agent_sessions: &AgentSessionRegistry,
    project_terminals: &ProjectTerminalRegistry,
    result: &DeleteIssueResult,
) {
    if let Some(session_id) = result.linked_session_id {
        shutdown_runtime_session(pty_sessions, agent_sessions, project_terminals, session_id);
    }

    for &session_id in &result.cleanup_session_ids {
        ProjectTerminalService::close_temporary_terminals_for_agent_session(
            project_terminals,
            pty_sessions,
            session_id,
        );
    }

    crate::features::agent_session::remove_session_log_file(
        result.linked_session_log_path.as_deref(),
    );
    for extra_log_path in &result.cleanup_session_log_paths {
        crate::features::agent_session::remove_session_log_file(Some(extra_log_path.as_str()));
    }
    for &session_id in &result.cleanup_session_ids {
        crate::features::agent_session::remove_session_attachments_dir(data_dir, session_id);
    }

    if let Some(cleanup) = result.worktree_cleanup.as_ref() {
        if Path::new(&cleanup.workspace_path).exists() {
            let _ = crate::git::worktree::cleanup_worktree(
                &cleanup.repo_path,
                &cleanup.workspace_path,
                &cleanup.workspace_branch,
            );
        }
    }

    if result.linked_session_id.is_some() || !result.cleanup_session_ids.is_empty() {
        emit_agent_session_list_changed_from_issue(
            app,
            project_id,
            result.linked_session_id,
            "session_deleted",
        );
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::{
        shutdown_closed_issue_session, shutdown_issue_session_after_status_change,
        shutdown_runtime_session,
    };
    use crate::agent::pty_session_manager::PtySessionManager;
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::db::agent_profile_repository::AgentProfileRepository;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::connection::DatabaseConfig;
    use crate::db::issue_repository::IssueRepository;
    use crate::db::migrations::MigrationRunner;
    use crate::db::project_repository::ProjectRepository;
    use crate::features::issue::service::IssueService;
    use crate::features::project::ProjectService;
    use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
    use crate::types::agent_profile::{AgentScope, AgentType};
    use crate::types::agent_session::{
        AgentSessionRecord, AgentSessionStatus, WorkspaceMode, WorktreeOwner,
    };
    use crate::types::issue::{IssueRecord, IssueStatus};
    use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};
    use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
    use crate::types::project_terminal::{
        CreateTemporaryProjectTerminalInput, ListProjectTerminalsInput, ReadProjectTerminalInput,
    };

    fn init_git_repo(repo_dir: &Path) {
        std::fs::create_dir_all(repo_dir).expect("create repo dir");
        for args in [
            vec!["init"],
            vec!["config", "user.name", "RedWhisk Test"],
            vec!["config", "user.email", "test@redwhisk.local"],
            vec!["commit", "--allow-empty", "-m", "init"],
        ] {
            let status = Command::new("git")
                .args(&args)
                .current_dir(repo_dir)
                .status()
                .expect("run git");
            assert!(status.success(), "git {:?} failed", args);
        }
    }

    fn setup_issue_with_session(
        data_dir: &Path,
        repo_dir: &Path,
    ) -> (rusqlite::Connection, i64, IssueRecord, AgentSessionRecord) {
        init_git_repo(repo_dir);
        let project = ProjectService::create_project_in_data_dir(
            data_dir,
            CreateProjectInput {
                name: "repo".to_string(),
                repo_path: repo_dir.to_string_lossy().to_string(),
                worktree_location: ProjectWorktreeLocation::RepoSibling,
                worktree_setup_command: String::new(),
                ..Default::default()
            },
        )
        .expect("create project");

        let database = DatabaseConfig::new(data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&database.connection)
            .expect("migrations");

        let profile = AgentProfileRepository::new(&database.connection)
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
            .expect("insert profile");
        let tx = database.connection.unchecked_transaction().expect("tx");
        let issue = IssueRepository::insert_in_transaction(&tx, project.id, "Issue 1", "", "[]")
            .expect("insert issue");
        let issue = IssueRepository::update_status_in_transaction(
            &tx,
            project.id,
            issue.id,
            IssueStatus::Review,
        )
        .expect("move issue to review")
        .expect("issue exists");
        let agent_log_path = data_dir.join("agent-session.jsonl");
        std::fs::write(&agent_log_path, "").expect("write empty agent log");
        let session = AgentSessionRepository::insert_in_transaction(
            &tx,
            project.id,
            issue.id,
            profile.id,
            None,
            &repo_dir.to_string_lossy(),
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
            &agent_log_path.to_string_lossy(),
            "json",
            1,
        )
        .expect("insert session");
        tx.commit().expect("commit");

        (database.connection, project.id, issue, session)
    }

    #[test]
    fn complete_issue_flow_then_shutdown_closes_associated_temporary_terminal() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let data_dir = temp_dir.path().join("data");
        std::fs::create_dir_all(&data_dir).expect("create data dir");

        let (connection, project_id, issue, session) =
            setup_issue_with_session(&data_dir, &repo_dir);

        let pty_sessions = PtySessionManager::new();
        let agent_sessions = AgentSessionRegistry::new();
        let terminal_registry = ProjectTerminalRegistry::new();

        let created =
            ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session.id,
                },
                &terminal_registry,
                &pty_sessions,
            )
            .expect("create temporary terminal");
        assert!(pty_sessions.contains(created.session_id));

        let issue_service = IssueService::new(
            IssueRepository::new(&connection),
            ProjectRepository::new(&connection),
        );
        let result = issue_service
            .complete_issue_flow(
                CompleteIssueFlowInput {
                    project_id,
                    issue_id: issue.id,
                    ignore_dirty: None,
                    dirty_decision: None,
                    branch_name: None,
                    actual_path: None,
                    continue_after_commit: None,
                    worktree_cleanup_decision: None,
                    closeout_action: None,
                    closeout_base: None,
                    closeout_draft: None,
                },
                &data_dir,
                &pty_sessions,
                &agent_sessions,
            )
            .expect("complete issue flow");
        assert_eq!(result.action, CompleteIssueFlowAction::Completed);
        assert_eq!(
            result.issue.linked_session_status,
            Some(AgentSessionStatus::Closed)
        );

        let closed_session_id = shutdown_closed_issue_session(
            &pty_sessions,
            &agent_sessions,
            &terminal_registry,
            &result.issue,
        );
        assert_eq!(closed_session_id, Some(session.id));
        assert!(!pty_sessions.contains(created.session_id));

        let read_err = ProjectTerminalService::read_terminal_snapshot(
            ReadProjectTerminalInput {
                project_id,
                session_id: created.session_id,
                max_bytes: Some(1024),
            },
            &terminal_registry,
            &pty_sessions,
        )
        .expect_err("closed temporary terminal must not exist in registry");
        assert_eq!(read_err.reason.as_deref(), Some("terminalNotFound"));

        let listed = ProjectTerminalService::new(ProjectRepository::new(&connection))
            .list_project_terminals(
                ListProjectTerminalsInput { project_id },
                &terminal_registry,
                &pty_sessions,
            )
            .expect("list project terminals");
        assert_eq!(listed.active_temporary_session_ids, Some(Vec::new()));
    }

    #[test]
    fn shutdown_closed_issue_session_keeps_temporary_terminal_when_session_is_running() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let data_dir = temp_dir.path().join("data");
        std::fs::create_dir_all(&data_dir).expect("create data dir");

        let (_connection, project_id, mut issue, session) =
            setup_issue_with_session(&data_dir, &repo_dir);
        issue.linked_session_id = Some(session.id);
        issue.linked_session_status = Some(AgentSessionStatus::Running);

        let pty_sessions = PtySessionManager::new();
        let agent_sessions = AgentSessionRegistry::new();
        let terminal_registry = ProjectTerminalRegistry::new();

        let created =
            ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session.id,
                },
                &terminal_registry,
                &pty_sessions,
            )
            .expect("create temporary terminal");

        let result = shutdown_closed_issue_session(
            &pty_sessions,
            &agent_sessions,
            &terminal_registry,
            &issue,
        );
        assert_eq!(result, None);
        assert!(pty_sessions.contains(created.session_id));

        shutdown_runtime_session(
            &pty_sessions,
            &agent_sessions,
            &terminal_registry,
            session.id,
        );
    }

    #[test]
    fn shutdown_issue_session_after_status_change_closes_on_closed_and_unlink_from_stopped() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let repo_dir = temp_dir.path().join("repo");
        let data_dir = temp_dir.path().join("data");
        std::fs::create_dir_all(&data_dir).expect("create data dir");

        let (_connection, project_id, issue, session) =
            setup_issue_with_session(&data_dir, &repo_dir);

        let pty_sessions = PtySessionManager::new();
        let agent_sessions = AgentSessionRegistry::new();
        let terminal_registry = ProjectTerminalRegistry::new();

        let created =
            ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session.id,
                },
                &terminal_registry,
                &pty_sessions,
            )
            .expect("create temporary terminal");

        let mut prev_issue = issue.clone();
        prev_issue.linked_session_id = Some(session.id);
        prev_issue.linked_session_status = Some(AgentSessionStatus::Stopped);

        let mut unlinked_issue = issue.clone();
        unlinked_issue.status = IssueStatus::Backlog;
        unlinked_issue.linked_session_id = None;
        unlinked_issue.linked_session_status = None;

        let unlinked_outcome = shutdown_issue_session_after_status_change(
            &pty_sessions,
            &agent_sessions,
            &terminal_registry,
            Some(&prev_issue),
            &unlinked_issue,
        );
        assert_eq!(unlinked_outcome, Some((session.id, "session_updated")));
        assert!(!pty_sessions.contains(created.session_id));

        let created_again =
            ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session.id,
                },
                &terminal_registry,
                &pty_sessions,
            )
            .expect("create temporary terminal again");

        let mut closed_issue = issue;
        closed_issue.status = IssueStatus::Completed;
        closed_issue.linked_session_id = Some(session.id);
        closed_issue.linked_session_status = Some(AgentSessionStatus::Closed);

        let closed_outcome = shutdown_issue_session_after_status_change(
            &pty_sessions,
            &agent_sessions,
            &terminal_registry,
            Some(&prev_issue),
            &closed_issue,
        );
        assert_eq!(closed_outcome, Some((session.id, "session_closed")));
        assert!(!pty_sessions.contains(created_again.session_id));
    }
}
