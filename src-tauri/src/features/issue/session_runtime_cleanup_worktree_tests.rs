use std::fs;
use std::path::PathBuf;
use std::process::Command;

use rusqlite::params;

use super::tests::setup_issue_with_session;
use super::{cleanup_deleted_issue_runtime_with_emitters, CleanupDeletedIssueRuntimeOutcome};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::service::IssueService;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::git::worktree::branch_exists;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::issue::{DeleteIssueInput, IssueStatus};

#[test]
fn cleanup_deleted_issue_runtime_with_emitters_cleans_redwhisk_worktree_and_emits_events() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("repo");
    let data_dir = temp_dir.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let (connection, project_id, _, _) = setup_issue_with_session(&data_dir, &repo_dir);

    let wt_dir = temp_dir.path().join("issue-99-wt");
    let status = Command::new("git")
        .args([
            "worktree",
            "add",
            "-b",
            "issue-99-redwhisk",
            wt_dir.to_string_lossy().as_ref(),
        ])
        .current_dir(&repo_dir)
        .status()
        .expect("git worktree add");
    assert!(status.success());
    assert!(wt_dir.exists());

    let log_file = data_dir.join("wt-session.jsonl");
    fs::write(&log_file, "{}\n").expect("write log");
    let tx = connection.unchecked_transaction().expect("tx");
    let wt_issue = IssueRepository::insert_in_transaction(&tx, project_id, "Issue WT", "", "[]")
        .expect("insert wt issue");
    let wt_issue = IssueRepository::update_status_in_transaction(
        &tx,
        project_id,
        wt_issue.id,
        IssueStatus::Running,
    )
    .expect("move wt issue to running")
    .expect("wt issue");
    let profile_id: i64 = tx
        .query_row("SELECT id FROM agent_profiles LIMIT 1", [], |r| r.get(0))
        .expect("profile");
    let wt_session = AgentSessionRepository::insert_in_transaction(
        &tx,
        project_id,
        wt_issue.id,
        profile_id,
        None,
        wt_dir.to_string_lossy().as_ref(),
        "codex",
        "",
        &WorkspaceMode::Worktree,
        Some("main"),
        Some("issue-99-redwhisk"),
        Some(wt_dir.to_string_lossy().as_ref()),
        Some("main"),
        WorktreeOwner::Redwhisk,
        None,
        None,
        log_file.to_string_lossy().as_ref(),
        "json",
        2,
    )
    .expect("insert wt session");
    tx.commit().expect("commit");

    let issue_service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    );
    let delete_result = issue_service
        .delete_issue(DeleteIssueInput {
            project_id,
            issue_id: wt_issue.id,
            sync_delete_host: false,
        })
        .expect("delete issue");
    assert!(delete_result.worktree_cleanup.is_some());
    assert_eq!(delete_result.linked_session_id, Some(wt_session.id));

    let mut roots_updates: Vec<(PathBuf, i64)> = Vec::new();
    let mut session_list_events: Vec<(i64, Option<i64>, &'static str)> = Vec::new();
    let outcome = cleanup_deleted_issue_runtime_with_emitters(
        &data_dir,
        project_id,
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
        &ProjectTerminalRegistry::new(),
        &delete_result,
        |event_data_dir, event_project_id| {
            roots_updates.push((event_data_dir.to_path_buf(), event_project_id));
        },
        |event_project_id, session_id, reason| {
            session_list_events.push((event_project_id, session_id, reason));
        },
    );
    assert_eq!(
        outcome,
        CleanupDeletedIssueRuntimeOutcome {
            worktree_cleaned: true,
            emit_session_list_changed: true,
        }
    );
    assert_eq!(roots_updates, vec![(data_dir.clone(), project_id)]);
    assert_eq!(
        session_list_events,
        vec![(project_id, Some(wt_session.id), "session_deleted")]
    );
    assert!(!wt_dir.exists());
    assert!(!branch_exists(&repo_dir, "issue-99-redwhisk").expect("branch check"));
}

#[test]
fn cleanup_deleted_issue_runtime_with_emitters_skips_roots_update_when_no_worktree_cleanup() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("repo");
    let data_dir = temp_dir.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let (connection, project_id, issue, session) = setup_issue_with_session(&data_dir, &repo_dir);

    let issue_service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    );
    let delete_result = issue_service
        .delete_issue(DeleteIssueInput {
            project_id,
            issue_id: issue.id,
            sync_delete_host: false,
        })
        .expect("delete current_branch issue");
    assert!(delete_result.worktree_cleanup.is_none());
    assert_eq!(delete_result.linked_session_id, Some(session.id));

    let mut roots_updates: Vec<(PathBuf, i64)> = Vec::new();
    let mut session_list_events: Vec<(i64, Option<i64>, &'static str)> = Vec::new();
    let outcome = cleanup_deleted_issue_runtime_with_emitters(
        &data_dir,
        project_id,
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
        &ProjectTerminalRegistry::new(),
        &delete_result,
        |event_data_dir, event_project_id| {
            roots_updates.push((event_data_dir.to_path_buf(), event_project_id));
        },
        |event_project_id, session_id, reason| {
            session_list_events.push((event_project_id, session_id, reason));
        },
    );
    assert_eq!(
        outcome,
        CleanupDeletedIssueRuntimeOutcome {
            worktree_cleaned: false,
            emit_session_list_changed: true,
        }
    );
    assert!(roots_updates.is_empty());
    assert_eq!(
        session_list_events,
        vec![(project_id, Some(session.id), "session_deleted")]
    );
}

#[test]
fn delete_issue_allows_all_issue_statuses_and_tracks_session_list_changed() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let repo_dir = temp_dir.path().join("repo");
    let data_dir = temp_dir.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");
    let (connection, project_id, _, _) = setup_issue_with_session(&data_dir, &repo_dir);
    let profile_id: i64 = connection
        .query_row("SELECT id FROM agent_profiles LIMIT 1", [], |r| r.get(0))
        .expect("profile");

    for (idx, status_str) in ["backlog", "running", "review", "completed"]
        .into_iter()
        .enumerate()
    {
        let tx = connection.unchecked_transaction().expect("tx");
        let issue = IssueRepository::insert_in_transaction(
            &tx,
            project_id,
            &format!("Issue {status_str}"),
            "",
            "[]",
        )
        .expect("insert issue");
        let target_status = match status_str {
            "backlog" => IssueStatus::Backlog,
            "running" => IssueStatus::Running,
            "review" => IssueStatus::Review,
            _ => IssueStatus::Completed,
        };
        let issue =
            IssueRepository::update_status_in_transaction(&tx, project_id, issue.id, target_status)
                .expect("update status")
                .expect("issue");
        let has_session = status_str != "backlog";
        let expected_session_id = if has_session {
            let log = data_dir.join(format!("s-{idx}.jsonl"));
            fs::write(&log, "").expect("write log");
            let session = AgentSessionRepository::insert_in_transaction(
                &tx,
                project_id,
                issue.id,
                profile_id,
                None,
                repo_dir.to_string_lossy().as_ref(),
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
                log.to_string_lossy().as_ref(),
                "json",
                (idx + 10) as i64,
            )
            .expect("insert session");
            Some(session.id)
        } else {
            None
        };
        tx.commit().expect("commit");

        let delete_result = IssueService::new(
            IssueRepository::new(&connection),
            ProjectRepository::new(&connection),
        )
        .delete_issue(DeleteIssueInput {
            project_id,
            issue_id: issue.id,
            sync_delete_host: false,
        })
        .expect("delete issue in status");

        let mut roots_updates: Vec<(PathBuf, i64)> = Vec::new();
        let mut session_list_events: Vec<(i64, Option<i64>, &'static str)> = Vec::new();
        let outcome = cleanup_deleted_issue_runtime_with_emitters(
            &data_dir,
            project_id,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
            &ProjectTerminalRegistry::new(),
            &delete_result,
            |event_data_dir, event_project_id| {
                roots_updates.push((event_data_dir.to_path_buf(), event_project_id));
            },
            |event_project_id, session_id, reason| {
                session_list_events.push((event_project_id, session_id, reason));
            },
        );
        assert_eq!(outcome.worktree_cleaned, false, "{status_str}");
        assert_eq!(
            outcome.emit_session_list_changed, has_session,
            "{status_str}"
        );
        assert!(roots_updates.is_empty(), "{status_str}");
        if has_session {
            assert_eq!(
                session_list_events,
                vec![(project_id, expected_session_id, "session_deleted")],
                "{status_str}"
            );
        } else {
            assert!(session_list_events.is_empty(), "{status_str}");
        }

        let remaining: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM issues WHERE id = ?1 AND del = 0",
                params![issue.id],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(remaining, 0, "{status_str}");
    }
}
