use rusqlite::{params, Connection};

use super::ProjectIssueSourceRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::project_issue_source::{
    IssueCreateSource, IssueDisplayMode, IssueProgressMode, IssueSourceMode, IssueSyncScope,
    UpdateProjectIssueSourceSettings,
};

fn setup_project(
    mode: IssueSourceMode,
    scope: IssueSyncScope,
    label: Option<&str>,
    last_synced_at: i64,
) -> (Connection, i64) {
    let connection = Connection::open_in_memory().expect("memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrations");
    connection
        .execute(
            "INSERT INTO projects (
                name, repo_path, created_at, last_opened_at, worktree_location,
                worktree_setup_command, completion_action, pr_target, pr_draft,
                issue_source_mode, issue_sync_scope, issue_sync_label, last_issue_synced_at
             ) VALUES (
                'sync-clock', '/tmp/sync-clock', 1, 1, 'repo_sibling', '',
                'open_pull_request', 'repo_default', 0, ?1, ?2, ?3, ?4
             )",
            params![mode.as_str(), scope.as_str(), label, last_synced_at],
        )
        .expect("project");
    let project_id = connection.last_insert_rowid();
    (connection, project_id)
}

fn empty_patch(project_id: i64) -> UpdateProjectIssueSourceSettings {
    UpdateProjectIssueSourceSettings {
        project_id,
        issue_source_mode: None,
        issue_sync_scope: None,
        issue_sync_label: None,
        issue_sync_enabled: None,
        issue_sync_interval_seconds: None,
        issue_writeback_close_on_complete: None,
        issue_writeback_close_on_pr_merge: None,
        issue_writeback_comment: None,
        issue_create_source: None,
        issue_display_mode: None,
        issue_progress_mode: None,
    }
}

fn read_sync_clock(connection: &Connection, project_id: i64) -> Option<i64> {
    connection
        .query_row(
            "SELECT last_issue_synced_at FROM projects WHERE id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .expect("sync clock")
}

#[test]
fn resets_sync_clock_when_only_scope_changes() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Mixed,
        IssueSyncScope::AssignedToMe,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_sync_scope = Some(IssueSyncScope::AllOpen);
    repository.update(patch).expect("update scope");

    assert_eq!(read_sync_clock(&connection, project_id), None);
}

#[test]
fn resets_sync_clock_when_only_label_changes() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Mixed,
        IssueSyncScope::Label,
        Some("bug"),
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_sync_label = Some("p0".to_string());
    repository.update(patch).expect("update label");

    assert_eq!(read_sync_clock(&connection, project_id), None);
}

#[test]
fn resets_sync_clock_when_switching_from_local_to_mixed() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Local,
        IssueSyncScope::AllOpen,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_source_mode = Some(IssueSourceMode::Mixed);
    repository.update(patch).expect("switch local to mixed");

    assert_eq!(read_sync_clock(&connection, project_id), None);
}

#[test]
fn preserves_sync_clock_when_switching_between_mixed_and_remote_with_same_scope() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Mixed,
        IssueSyncScope::AllOpen,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_source_mode = Some(IssueSourceMode::Remote);
    repository.update(patch).expect("switch mixed to remote");

    assert_eq!(read_sync_clock(&connection, project_id), Some(123_456));
}

#[test]
fn preserves_sync_clock_when_staying_local() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Local,
        IssueSyncScope::AllOpen,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_source_mode = Some(IssueSourceMode::Local);
    patch.issue_display_mode = Some(IssueDisplayMode::List);
    repository.update(patch).expect("stay local");

    assert_eq!(read_sync_clock(&connection, project_id), Some(123_456));
}

#[test]
fn preserves_sync_clock_when_only_unrelated_fields_or_identical_settings_save() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Mixed,
        IssueSyncScope::AllOpen,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut patch = empty_patch(project_id);
    patch.issue_sync_interval_seconds = Some(180);
    patch.issue_display_mode = Some(IssueDisplayMode::List);
    patch.issue_progress_mode = Some(IssueProgressMode::Append);
    patch.issue_writeback_comment = Some(false);
    patch.issue_create_source = Some(IssueCreateSource::Remote);
    repository.update(patch).expect("update unrelated fields");

    assert_eq!(read_sync_clock(&connection, project_id), Some(123_456));

    let mut same = empty_patch(project_id);
    same.issue_source_mode = Some(IssueSourceMode::Mixed);
    same.issue_sync_scope = Some(IssueSyncScope::AllOpen);
    repository.update(same).expect("resave identical scope");

    assert_eq!(read_sync_clock(&connection, project_id), Some(123_456));
}

#[test]
fn preserves_sync_clock_when_validation_fails() {
    let (connection, project_id) = setup_project(
        IssueSourceMode::Mixed,
        IssueSyncScope::AllOpen,
        None,
        123_456,
    );
    let repository = ProjectIssueSourceRepository::new(&connection);

    let mut invalid = empty_patch(project_id);
    invalid.issue_sync_scope = Some(IssueSyncScope::Label);
    invalid.issue_sync_label = Some("   ".to_string());
    let err = repository
        .update(invalid)
        .expect_err("blank label must fail");
    assert!(
        err.to_string().contains("issueSyncLabelRequired"),
        "{err:?}"
    );

    assert_eq!(read_sync_clock(&connection, project_id), Some(123_456));
}
