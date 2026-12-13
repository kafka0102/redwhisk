use rusqlite::params;
use serde_json::json;
use tempfile::TempDir;

use super::github_issue_mirror::{open_issue, sync_project_issues, FixedForge};
use super::issue_activity_tests::{
    activity_of, create_test_project, ordered_project_ids, seed_profile_and_session,
};
use super::IssueService;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::project::{update_project_issue_source_settings_in_data_dir, ProjectService};
use crate::types::issue::CreateIssueInput;
use crate::types::issue_action::IssueActionActor;
use crate::types::project::{
    OpenProjectInput, ProjectCompletionAction, ProjectWorktreeLocation, UpdateProjectSettingsInput,
};
use crate::types::project_issue_source::UpdateProjectIssueSourceSettingsInput;

#[test]
fn issue_activity_touches_on_user_comment_only_and_ignores_agent_comment() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_a = create_test_project(data_dir.path(), repos_dir.path(), "alpha", 2_000);
    let project_b = create_test_project(data_dir.path(), repos_dir.path(), "beta", 1_000);

    let issue_a = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_a,
            title: "A".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create a");
    let _issue_b = IssueService::create_issue_in_data_dir(
        data_dir.path(),
        CreateIssueInput {
            project_id: project_b,
            title: "B".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
    )
    .expect("create b");
    let a_before = activity_of(data_dir.path(), project_a);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    let db = DatabaseConfig::new(data_dir.path())
        .open()
        .expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    seed_profile_and_session(
        &db.connection,
        project_a,
        issue_a.id,
        101,
        501,
        &repos_dir.path().join("alpha"),
    );
    let service = IssueService::new(
        IssueRepository::new(&db.connection),
        ProjectRepository::new(&db.connection),
    );
    service
        .add_issue_comment(
            issue_a.id,
            "Agent comment",
            IssueActionActor::Agent {
                profile_id: 101,
                name_snapshot: "Codex".to_string(),
            },
            Some(501),
            Some("turn-1"),
        )
        .expect("agent comment");
    assert_eq!(activity_of(data_dir.path(), project_a), a_before);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_b, project_a]
    );

    service
        .add_issue_comment(
            issue_a.id,
            "User comment",
            IssueActionActor::User { profile_id: 1 },
            None,
            None,
        )
        .expect("user comment");
    assert!(activity_of(data_dir.path(), project_a) > a_before);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );
}

#[test]
fn issue_activity_ignores_open_settings_issue_source_and_sync_operations() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_a = create_test_project(data_dir.path(), repos_dir.path(), "alpha", 2_000);
    let project_b = create_test_project(data_dir.path(), repos_dir.path(), "beta", 1_000);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    let opened = ProjectService::open_project_in_data_dir(
        data_dir.path(),
        OpenProjectInput {
            project_id: project_b,
        },
    )
    .expect("open project");
    assert_eq!(opened.last_issue_activity_at, None);
    assert_eq!(activity_of(data_dir.path(), project_b), None);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    let updated = ProjectService::update_project_settings_in_data_dir(
        data_dir.path(),
        UpdateProjectSettingsInput {
            project_id: project_b,
            name: "beta-renamed".to_string(),
            repo_path: repos_dir.path().join("beta").to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            completion_action: Some(ProjectCompletionAction::MergeToBase),
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: Some(false),
            default_workflow_id: None,
        },
    )
    .expect("update settings");
    assert_eq!(updated.last_issue_activity_at, None);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );

    let source_input: UpdateProjectIssueSourceSettingsInput = serde_json::from_value(json!({
        "projectId": project_b,
        "issueSyncEnabled": false
    }))
    .expect("deserialize issue source input");
    update_project_issue_source_settings_in_data_dir(data_dir.path(), source_input)
        .expect("update issue source settings");
    assert_eq!(activity_of(data_dir.path(), project_b), None);

    {
        let db = DatabaseConfig::new(data_dir.path())
            .open()
            .expect("open db");
        db.connection
            .execute(
                "UPDATE projects SET issue_source_mode = 'mixed' WHERE id = ?1",
                params![project_b],
            )
            .expect("mixed mode");
        db.connection
            .execute(
                "INSERT INTO project_forge_connections (
                   project_id, provider, host_url, repo_path, login, auth_status,
                   cli_installed, cli_authenticated, checked_at
                 ) VALUES (?1, 'github', 'https://github.com/', 'acme/beta', 'lin', 'ready', 1, 1, 1)",
                params![project_b],
            )
            .expect("forge conn");
        let forge = FixedForge::new(vec![open_issue(10, "Synced Remote")]);
        sync_project_issues(&db.connection, project_b, &forge, 9_999_999)
            .expect("sync project issues");
    }
    assert_eq!(activity_of(data_dir.path(), project_b), None);
    assert_eq!(
        ordered_project_ids(data_dir.path()),
        vec![project_a, project_b]
    );
}
