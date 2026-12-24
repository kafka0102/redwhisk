use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use super::github_issue_mirror::{open_issue, FixedForge};
use super::{create_in_data_dir_with_forge, IssueService};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::features::project::ProjectService;
use crate::types::issue::{
    AdvanceIssueStatusInput, CompleteIssueCleanInput, CompleteIssueManualInput, CreateIssueInput,
    IssueStatus, MarkIssueReviewInput, UpdateIssueInput,
};
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectCompletionAction,
    ProjectWorktreeLocation,
};

fn init_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("run git");
        assert!(out.status.success(), "git {args:?} failed");
    };
    run(&["init"]);
    run(&["config", "user.email", "redwhisk@example.test"]);
    run(&["config", "user.name", "RedWhisk Test"]);
    run(&["checkout", "-b", "main"]);
    fs::write(repo_dir.join("README.md"), "base\n").expect("write readme");
    run(&["add", "README.md"]);
    run(&["commit", "-m", "initial"]);
}

pub(super) fn create_test_project(
    data_dir: &Path,
    repos_dir: &Path,
    name: &str,
    created_at: i64,
) -> i64 {
    let repo_dir = repos_dir.join(name);
    init_git_repo(&repo_dir);
    let created = ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: name.to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            confirm_completion_action: Some(false),
            pr_target: None,
            pr_draft: None,
            completion_action: Some(ProjectCompletionAction::MergeToBase),
            issue_source: CreateProjectIssueSourceInput::default(),
        },
    )
    .expect("create project");
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    db.connection
        .execute(
            "UPDATE projects SET created_at = ?2 WHERE id = ?1",
            params![created.id, created_at],
        )
        .expect("set created_at");
    created.id
}

pub(super) fn ordered_project_ids(data_dir: &Path) -> Vec<i64> {
    ProjectService::list_projects_in_data_dir(data_dir)
        .expect("list projects")
        .projects
        .into_iter()
        .map(|p| p.id)
        .collect()
}

pub(super) fn activity_of(data_dir: &Path, project_id: i64) -> Option<i64> {
    ProjectService::project_summary_in_data_dir(data_dir, project_id)
        .expect("project summary")
        .last_issue_activity_at
}

pub(super) fn seed_profile_and_session(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    profile_id: i64,
    session_id: i64,
    working_dir: &Path,
) {
    conn.execute(
        "INSERT OR IGNORE INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del, display_mode, enabled
         ) VALUES (
           ?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-auto', 1,
           '', '', 0, 'json', 1
         )",
        params![profile_id, project_id],
    )
    .expect("insert profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, agent_profile_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, workspace_mode,
           worktree_owner, log_path, list_inserted_at, last_active_at, started_at, del,
           display_mode
         ) VALUES (
           ?1, ?2, ?1, ?3, ?4, 'running', 'none',
           ?5, 'codex', '', 'current_branch',
           'external', '/tmp/session.log', 1, 1, 1, 0, 'json'
         )",
        params![
            session_id,
            project_id,
            issue_id,
            profile_id,
            working_dir.to_string_lossy().to_string(),
        ],
    )
    .expect("insert session");
}

#[test]
fn issue_activity_touches_on_create_local_and_remote_and_lifts_project() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_a = create_test_project(data_dir.path(), repos_dir.path(), "alpha", 2_000);
    let project_b = create_test_project(data_dir.path(), repos_dir.path(), "beta", 1_000);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    let local_b = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_b,
            title: "Local B".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("local create");
    assert_eq!(local_b.project_id, project_b);
    let b_activity = activity_of(data_dir.path(), project_b).expect("create_issue must touch");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    {
        let db = DatabaseConfig::new(data_dir.path())
            .open()
            .expect("open db");
        db.connection
            .execute(
                "UPDATE projects SET issue_source_mode = 'mixed', issue_create_source = 'remote' WHERE id = ?1",
                params![project_a],
            )
            .expect("mixed mode");
        db.connection
            .execute(
                "INSERT INTO project_forge_connections (
                   project_id, provider, host_url, repo_path, login, auth_status,
                   cli_installed, cli_authenticated, checked_at
                 ) VALUES (?1, 'github', 'https://github.com/', 'acme/alpha', 'lin', 'ready', 1, 1, 1)",
                params![project_a],
            )
            .expect("forge conn");
    }

    let forge = FixedForge::new(Vec::new()).with_created(open_issue(42, "Remote A"));
    create_in_data_dir_with_forge(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_a,
            title: "Remote A".to_string(),
            description: "body".to_string(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
        &forge,
    )
    .expect("remote create");
    let a_activity = activity_of(data_dir.path(), project_a).expect("remote create must touch");
    assert!(a_activity > b_activity);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );
}

#[test]
fn issue_activity_touches_on_update_review_status_and_completions_and_ignores_noop_or_dirty_prompt()
{
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_a = create_test_project(data_dir.path(), repos_dir.path(), "alpha", 2_000);
    let project_b = create_test_project(data_dir.path(), repos_dir.path(), "beta", 1_000);

    let issue_a = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_a,
            title: "A1".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create a");
    let issue_b = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_b,
            title: "B1".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create b");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    // update_issue on A lifts A above B
    IssueService::update_issue_in_data_dir(
        data_dir.path(),
        UpdateIssueInput {
            project_id: project_a,
            issue_id: issue_a.id,
            title: "A1 updated".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            skip_remote_sync: false,
        },
    )
    .expect("update a");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    // advance_issue_status on B lifts B above A; same-status no-op does not touch
    IssueService::advance_issue_status_in_data_dir(
        data_dir.path(),
        AdvanceIssueStatusInput {
            project_id: project_b,
            issue_id: issue_b.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        },
    )
    .expect("advance b");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    let b_before_noop = activity_of(data_dir.path(), project_b);
    IssueService::advance_issue_status_in_data_dir(
        data_dir.path(),
        AdvanceIssueStatusInput {
            project_id: project_b,
            issue_id: issue_b.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        },
    )
    .expect("noop advance");
    assert_eq!(activity_of(data_dir.path(), project_b), b_before_noop);

    // mark_issue_review on A (with linked session) lifts A above B
    IssueService::advance_issue_status_in_data_dir(
        data_dir.path(),
        AdvanceIssueStatusInput {
            project_id: project_a,
            issue_id: issue_a.id,
            target_status: IssueStatus::Running,
            skip_remote_close: false,
        },
    )
    .expect("advance a running");
    {
        let db = DatabaseConfig::new(data_dir.path())
            .open()
            .expect("open db");
        seed_profile_and_session(
            &db.connection,
            project_a,
            issue_a.id,
            101,
            501,
            &repos_dir.path().join("alpha"),
        );
        seed_profile_and_session(
            &db.connection,
            project_b,
            issue_b.id,
            102,
            502,
            &repos_dir.path().join("beta"),
        );
    }
    IssueService::mark_issue_review_in_data_dir(
        data_dir.path(),
        MarkIssueReviewInput {
            project_id: project_a,
            issue_id: issue_a.id,
        },
    )
    .expect("mark review a");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    // Non-completed complete_issue_flow (PromptDirtyDecision) must NOT touch
    fs::write(repos_dir.path().join("beta").join("dirty.txt"), "dirty\n").expect("dirty");
    let b_before_dirty = activity_of(data_dir.path(), project_b);
    let dirty_flow = IssueService::complete_issue_flow_in_data_dir(
        data_dir.path(),
        CompleteIssueFlowInput {
            project_id: project_b,
            issue_id: issue_b.id,
            ignore_dirty: None,
            dirty_decision: None,
            branch_name: None,
            actual_path: None,
            continue_after_commit: None,
            worktree_cleanup_decision: None,
            closeout_action: None,
            closeout_base: None,
            closeout_draft: None,
            remote_close_decision: None,
        },
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
    )
    .expect("dirty flow");
    assert_eq!(
        dirty_flow.action,
        CompleteIssueFlowAction::PromptDirtyDecision
    );
    assert_eq!(activity_of(data_dir.path(), project_b), b_before_dirty);

    // complete_issue_manual on B completes and lifts B above A
    IssueService::complete_issue_manual_in_data_dir(
        data_dir.path(),
        CompleteIssueManualInput {
            project_id: project_b,
            issue_id: issue_b.id,
        },
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
    )
    .expect("complete manual b");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    // complete_issue_clean on A completes and lifts A above B
    IssueService::complete_issue_clean_in_data_dir(
        data_dir.path(),
        CompleteIssueCleanInput {
            project_id: project_a,
            issue_id: issue_a.id,
        },
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
    )
    .expect("complete clean a");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    // complete_issue_flow (Completed) on B lifts B above A
    let issue_b2 = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_b,
            title: "B2".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create b2");
    IssueService::update_issue_in_data_dir(
        data_dir.path(),
        UpdateIssueInput {
            project_id: project_a,
            issue_id: issue_a.id,
            title: "A1 re-lift".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            skip_remote_sync: false,
        },
    )
    .expect("re-lift a");
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );
    {
        let db = DatabaseConfig::new(data_dir.path())
            .open()
            .expect("open db");
        seed_profile_and_session(
            &db.connection,
            project_b,
            issue_b2.id,
            102,
            503,
            &repos_dir.path().join("beta"),
        );
    }
    let flow_completed = IssueService::complete_issue_flow_in_data_dir(
        data_dir.path(),
        CompleteIssueFlowInput {
            project_id: project_b,
            issue_id: issue_b2.id,
            ignore_dirty: Some(true),
            dirty_decision: None,
            branch_name: None,
            actual_path: None,
            continue_after_commit: None,
            worktree_cleanup_decision: None,
            closeout_action: None,
            closeout_base: None,
            closeout_draft: None,
            remote_close_decision: None,
        },
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
    )
    .expect("complete flow b2");
    assert_eq!(flow_completed.action, CompleteIssueFlowAction::Completed);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );
}
