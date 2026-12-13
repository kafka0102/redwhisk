use std::fs;
use std::path::Path;

use tempfile::TempDir;

use super::ProjectService;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::types::errors::CommandErrorCode;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, OpenProjectInput, ProjectWorktreeLocation,
    UpdateProjectSettingsInput,
};

fn create_project_for_workflow_test(data_dir: &Path, repos_dir: &Path, name: &str) -> i64 {
    let repo_dir = repos_dir.join(name);
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
    ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: name.to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            confirm_completion_action: None,
            pr_target: None,
            pr_draft: None,
            completion_action: None,
            issue_source: CreateProjectIssueSourceInput::default(),
        },
    )
    .expect("create project")
    .id
}

#[test]
fn project_default_workflow_id_supports_tri_state_update_and_validation() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_project_for_workflow_test(data_dir.path(), repos_dir.path(), "wf-proj");

    let initial =
        ProjectService::project_summary_in_data_dir(data_dir.path(), project_id).expect("summary");
    assert_eq!(initial.default_workflow_id, None);

    let database = DatabaseConfig::new(data_dir.path())
        .open()
        .expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrations");
    database
        .connection
        .execute(
            "INSERT INTO agent_teams (id, name, description, is_default, del, created_at, updated_at)
             VALUES (100, 'Test Team', '', 0, 0, 1, 1)",
            [],
        )
        .expect("insert team");
    database
        .connection
        .execute(
            "INSERT INTO workflow_definitions (id, name, default_team_id, template_key, is_default, nodes_json, del, created_at, updated_at)
             VALUES (100, 'Standard Flow', 100, NULL, 0, '[]', 0, 1, 1),
                    (101, 'Deleted Flow', 100, NULL, 0, '[]', 1, 1, 1)",
            [],
        )
        .expect("insert workflows");

    let invalid_err = ProjectService::update_project_settings_in_data_dir(
        data_dir.path(),
        UpdateProjectSettingsInput {
            project_id,
            name: initial.name.clone(),
            repo_path: initial.repo_path.clone(),
            worktree_location: initial.worktree_location,
            worktree_setup_command: String::new(),
            completion_action: None,
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: None,
            default_workflow_id: Some(Some(999_999)),
        },
    )
    .expect_err("non-existent workflow must fail");
    assert_eq!(invalid_err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(invalid_err.reason.as_deref(), Some("workflowNotFound"));

    let deleted_err = ProjectService::update_project_settings_in_data_dir(
        data_dir.path(),
        UpdateProjectSettingsInput {
            project_id,
            name: initial.name.clone(),
            repo_path: initial.repo_path.clone(),
            worktree_location: initial.worktree_location,
            worktree_setup_command: String::new(),
            completion_action: None,
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: None,
            default_workflow_id: Some(Some(101)),
        },
    )
    .expect_err("soft-deleted workflow must fail");
    assert_eq!(deleted_err.code, CommandErrorCode::ProjectValidationFailed);
    assert_eq!(deleted_err.reason.as_deref(), Some("workflowNotFound"));

    let bound = ProjectService::update_project_settings_in_data_dir(
        data_dir.path(),
        UpdateProjectSettingsInput {
            project_id,
            name: initial.name.clone(),
            repo_path: initial.repo_path.clone(),
            worktree_location: initial.worktree_location,
            worktree_setup_command: String::new(),
            completion_action: None,
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: None,
            default_workflow_id: Some(Some(100)),
        },
    )
    .expect("bind valid workflow");
    assert_eq!(bound.default_workflow_id, Some(100));

    let listed = ProjectService::list_projects_in_data_dir(data_dir.path()).expect("list");
    assert_eq!(listed.projects[0].default_workflow_id, Some(100));

    let opened =
        ProjectService::open_project_in_data_dir(data_dir.path(), OpenProjectInput { project_id })
            .expect("open project");
    assert_eq!(opened.default_workflow_id, Some(100));

    let omitted_input: UpdateProjectSettingsInput = serde_json::from_value(serde_json::json!({
        "projectId": project_id,
        "name": "wf-proj-renamed",
        "repoPath": initial.repo_path.clone(),
        "worktreeLocation": "repo_sibling",
        "worktreeSetupCommand": "",
    }))
    .expect("deserialize omitted defaultWorkflowId");
    assert_eq!(omitted_input.default_workflow_id, None);
    let preserved =
        ProjectService::update_project_settings_in_data_dir(data_dir.path(), omitted_input)
            .expect("omitted defaultWorkflowId must preserve");
    assert_eq!(preserved.default_workflow_id, Some(100));

    let null_input: UpdateProjectSettingsInput = serde_json::from_value(serde_json::json!({
        "projectId": project_id,
        "name": "wf-proj-renamed",
        "repoPath": initial.repo_path,
        "worktreeLocation": "repo_sibling",
        "worktreeSetupCommand": "",
        "defaultWorkflowId": null,
    }))
    .expect("deserialize explicit null defaultWorkflowId");
    assert_eq!(null_input.default_workflow_id, Some(None));
    let cleared = ProjectService::update_project_settings_in_data_dir(data_dir.path(), null_input)
        .expect("explicit null defaultWorkflowId must clear");
    assert_eq!(cleared.default_workflow_id, None);
}
