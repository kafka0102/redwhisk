use std::path::Path;
use std::process::Command;

use rusqlite::params;

use super::github_issue_mirror::{open_issue, FixedForge};
use super::remote_create::create_issue_with_forge;
use super::service::IssueService;
use crate::db::app_preferences_repository::{
    AppPreferencesRepository, ENABLE_PLANNING_STAGE_PREFERENCE_KEY,
};
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::project::ProjectService;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{CreateIssueInput, IssueRecord, IssueStatus, IssueStatusTotals};
use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};

fn setup_project(root: &Path) -> (rusqlite::Connection, i64) {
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
    (db.connection, project.id)
}

fn create_with_status(
    svc: &IssueService<'_>,
    project_id: i64,
    title: &str,
    status: Option<IssueStatus>,
) -> Result<IssueRecord, crate::types::errors::CommandError> {
    svc.create_issue(CreateIssueInput {
        project_id,
        title: title.to_string(),
        description: String::new(),
        attachments: Vec::new(),
        label_ids: Vec::new(),
        status,
    })
}

#[test]
fn create_issue_supports_none_backlog_and_planning_and_rejects_disabled_or_disallowed_status() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id) = setup_project(temp.path());
    let svc = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));

    assert!(serde_json::to_value(IssueStatusTotals::default())
        .expect("totals")
        .get("cancelled")
        .is_some());

    let default_issue = create_with_status(&svc, project_id, "Default", None).expect("default");
    assert_eq!(default_issue.status, IssueStatus::Backlog);

    let backlog_issue = create_with_status(&svc, project_id, "Backlog", Some(IssueStatus::Backlog))
        .expect("backlog");
    assert_eq!(backlog_issue.status, IssueStatus::Backlog);

    let planning_issue =
        create_with_status(&svc, project_id, "Planning", Some(IssueStatus::Planning))
            .expect("planning");
    assert_eq!(planning_issue.status, IssueStatus::Planning);

    let created_payload: String = conn
        .query_row(
            "SELECT payload_json FROM issue_actions WHERE issue_id = ?1 AND action_type = 'issue_created'",
            params![planning_issue.id],
            |r| r.get(0),
        )
        .expect("created action");
    let parsed: serde_json::Value = serde_json::from_str(&created_payload).expect("json");
    assert_eq!(parsed["status"], "planning");

    for disallowed in [
        IssueStatus::Running,
        IssueStatus::Review,
        IssueStatus::Blocked,
        IssueStatus::Completed,
        IssueStatus::Cancelled,
    ] {
        let err = create_with_status(&svc, project_id, "Bad", Some(disallowed))
            .expect_err("disallowed initial status");
        assert_eq!(err.code, CommandErrorCode::IssueValidationFailed);
        assert_eq!(err.reason.as_deref(), Some("initialStatusNotAllowed"));
    }

    AppPreferencesRepository::new(&conn)
        .set(ENABLE_PLANNING_STAGE_PREFERENCE_KEY, "false")
        .expect("disable planning");
    conn.execute(
        "UPDATE projects SET issue_source_mode = 'remote' WHERE id = ?1",
        params![project_id],
    )
    .expect("remote mode");
    let forge = FixedForge::new(Vec::new()).with_created(open_issue(1, "Never created"));
    let err = create_issue_with_forge(
        &svc,
        CreateIssueInput {
            project_id,
            title: "Blocked by flag".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: Some(IssueStatus::Planning),
        },
        &forge,
        |_| Ok(()),
    )
    .expect_err("disabled planning must fail before remote create");
    assert_eq!(err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("stageDisabled"));
    assert!(forge.create_calls.lock().expect("lock").is_empty());
}
