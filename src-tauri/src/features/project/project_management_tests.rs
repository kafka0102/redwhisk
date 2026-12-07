use std::fs;
use std::path::Path;

use tempfile::TempDir;

use super::ProjectService;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
    SetProjectGlobalVisibilityInput, SetProjectPinnedInput,
};

fn create_test_project(data_dir: &Path, repos_dir: &Path, name: &str) -> i64 {
    let repo_dir = repos_dir.join(name);
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
    let created = ProjectService::create_project_in_data_dir(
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
    .expect("create project");
    assert!(!created.hidden_in_all);
    assert!(created.pinned_at.is_none());
    assert!(created.last_issue_activity_at.is_none());
    created.id
}

fn seed_issue_activity(data_dir: &Path, project_id: i64, timestamp_ms: i64) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");
    ProjectRepository::new(&database.connection)
        .touch_issue_activity(project_id, timestamp_ms)
        .expect("touch_issue_activity");
}

#[test]
fn set_project_global_visibility_persists_without_changing_activity_or_pin() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");
    seed_issue_activity(data_dir.path(), project_id, 12_345);
    let pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id,
            pinned: true,
        },
    )
    .expect("pin project");
    let pinned_at = pinned.pinned_at.expect("pinned timestamp");

    let hidden = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: true,
        },
    )
    .expect("set_project_global_visibility true");
    assert!(hidden.hidden_in_all);
    assert_eq!(hidden.pinned_at, Some(pinned_at));
    assert_eq!(hidden.last_issue_activity_at, Some(12_345));

    let shown = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: false,
        },
    )
    .expect("set_project_global_visibility false");
    assert!(!shown.hidden_in_all);
    assert_eq!(shown.pinned_at, Some(pinned_at));
    assert_eq!(shown.last_issue_activity_at, Some(12_345));
}

#[test]
fn set_project_global_visibility_rejects_missing_and_removed_projects() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    let missing_error = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id: 999_999,
            hidden_in_all: true,
        },
    )
    .expect_err("set_project_global_visibility must fail for missing project");
    assert_eq!(missing_error.code, CommandErrorCode::ProjectNotFound);

    ProjectService::remove_project_from_list_in_data_dir(data_dir.path(), project_id)
        .expect("remove project");
    let removed_error = ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id,
            hidden_in_all: true,
        },
    )
    .expect_err("set_project_global_visibility must fail for removed project");
    assert_eq!(removed_error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn set_project_pinned_uses_monotonic_timestamps_and_preserves_activity_and_visibility() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let first_id = create_test_project(data_dir.path(), repos_dir.path(), "first");
    let second_id = create_test_project(data_dir.path(), repos_dir.path(), "second");
    seed_issue_activity(data_dir.path(), first_id, 55_555);
    ProjectService::set_project_global_visibility_in_data_dir(
        data_dir.path(),
        SetProjectGlobalVisibilityInput {
            project_id: first_id,
            hidden_in_all: true,
        },
    )
    .expect("hide first project");

    let first_pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: first_id,
            pinned: true,
        },
    )
    .expect("pin first");
    let second_pinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: second_id,
            pinned: true,
        },
    )
    .expect("pin second");

    let first_pinned_at = first_pinned.pinned_at.expect("first pinned_at");
    let second_pinned_at = second_pinned.pinned_at.expect("second pinned_at");
    assert!(
        second_pinned_at > first_pinned_at,
        "later pin must receive strictly larger pinned_at even in the same millisecond"
    );
    assert!(first_pinned.hidden_in_all);
    assert_eq!(first_pinned.last_issue_activity_at, Some(55_555));
    assert!(second_pinned.last_issue_activity_at.is_none());

    let listed = ProjectService::list_projects_in_data_dir(data_dir.path()).expect("list projects");
    assert_eq!(
        listed
            .projects
            .iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        vec![second_id, first_id]
    );
    assert!(listed.projects[1].hidden_in_all);
    assert_eq!(listed.projects[1].pinned_at, Some(first_pinned_at));
    assert_eq!(listed.projects[1].last_issue_activity_at, Some(55_555));

    let unpinned = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: second_id,
            pinned: false,
        },
    )
    .expect("unpin second");
    assert!(unpinned.pinned_at.is_none());
    assert!(unpinned.last_issue_activity_at.is_none());

    let listed_after_unpin =
        ProjectService::list_projects_in_data_dir(data_dir.path()).expect("list after unpin");
    assert_eq!(
        listed_after_unpin
            .projects
            .iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        vec![first_id, second_id]
    );
}

#[test]
fn set_project_pinned_rejects_missing_and_removed_projects() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    let missing_error = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id: 999_999,
            pinned: true,
        },
    )
    .expect_err("set_project_pinned must fail for missing project");
    assert_eq!(missing_error.code, CommandErrorCode::ProjectNotFound);

    ProjectService::remove_project_from_list_in_data_dir(data_dir.path(), project_id)
        .expect("remove project");
    let removed_error = ProjectService::set_project_pinned_in_data_dir(
        data_dir.path(),
        SetProjectPinnedInput {
            project_id,
            pinned: true,
        },
    )
    .expect_err("set_project_pinned must fail for removed project");
    assert_eq!(removed_error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn touch_issue_activity_advances_monotonically() {
    let data_dir = TempDir::new().expect("data dir");
    let repos_dir = TempDir::new().expect("repos dir");
    let project_id = create_test_project(data_dir.path(), repos_dir.path(), "alpha");

    seed_issue_activity(data_dir.path(), project_id, 5_000);
    seed_issue_activity(data_dir.path(), project_id, 8_000);
    seed_issue_activity(data_dir.path(), project_id, 3_000);

    let loaded =
        ProjectService::project_summary_in_data_dir(data_dir.path(), project_id).expect("summary");
    assert_eq!(loaded.last_issue_activity_at, Some(8_000));
}
