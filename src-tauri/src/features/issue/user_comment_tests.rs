use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::issue::service::IssueService;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{
    AddIssueCommentInput, GetIssueTimelineInput, IssueTimelineActionType, IssueTimelineSource,
};
use rusqlite::params;
use std::path::Path;
use tempfile::tempdir;

fn seed_user_comment_fixture(data_dir: &Path) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("run migrations");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'P1', '/tmp/p1', 1, 1), (2, 'P2', '/tmp/p2', 1, 1)",
            [],
        )
        .expect("insert projects");
    database
        .connection
        .execute(
            "INSERT INTO user_profiles (id, name, avatar_path)
             VALUES (1, 'Alice', '/tmp/alice.png')
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, avatar_path = excluded.avatar_path",
            [],
        )
        .expect("insert user profile");
    database
        .connection
        .execute(
            "INSERT INTO issues (id, project_id, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (16, 1, 'Issue 16', '', 'backlog', '[]', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
}

#[test]
fn add_user_issue_comment_writes_comment_and_timeline_entry_with_user_actor() {
    let dir = tempdir().expect("temp dir");
    seed_user_comment_fixture(dir.path());

    IssueService::add_issue_comment_in_data_dir(
        dir.path(),
        AddIssueCommentInput {
            project_id: 1,
            issue_id: 16,
            body: "  Looks good to me  ".to_string(),
        },
    )
    .expect("first user comment should succeed");

    IssueService::add_issue_comment_in_data_dir(
        dir.path(),
        AddIssueCommentInput {
            project_id: 1,
            issue_id: 16,
            body: "Second note".to_string(),
        },
    )
    .expect("second user comment should succeed without unique collision");

    let timeline = IssueService::get_issue_timeline_in_data_dir(
        dir.path(),
        GetIssueTimelineInput {
            project_id: 1,
            issue_id: 16,
        },
    )
    .expect("read timeline");
    assert_eq!(timeline.entries.len(), 2);

    let first = &timeline.entries[0];
    assert_eq!(
        first.action_type,
        IssueTimelineActionType::IssueCommentAdded
    );
    assert_eq!(first.source, IssueTimelineSource::Local);
    assert_eq!(first.actor.actor_kind, "user");
    assert_eq!(first.actor.name, "Alice");
    assert_eq!(first.actor.avatar_path.as_deref(), Some("/tmp/alice.png"));
    assert_eq!(first.comment_body.as_deref(), Some("Looks good to me"));

    assert_eq!(
        timeline.entries[1].comment_body.as_deref(),
        Some("Second note")
    );

    let database = DatabaseConfig::new(dir.path()).open().expect("open db");
    let activity: Option<i64> = database
        .connection
        .query_row(
            "SELECT last_issue_activity_at FROM projects WHERE id = 1",
            params![],
            |r| r.get(0),
        )
        .expect("query activity");
    assert!(activity.is_some());
}

#[test]
fn add_user_issue_comment_rejects_blank_body_missing_issue_and_cross_project() {
    let dir = tempdir().expect("temp dir");
    seed_user_comment_fixture(dir.path());

    let blank_err = IssueService::add_issue_comment_in_data_dir(
        dir.path(),
        AddIssueCommentInput {
            project_id: 1,
            issue_id: 16,
            body: "   \n\t  ".to_string(),
        },
    )
    .expect_err("blank body must fail");
    assert_eq!(blank_err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(blank_err.reason.as_deref(), Some("commentBodyEmpty"));

    let missing_err = IssueService::add_issue_comment_in_data_dir(
        dir.path(),
        AddIssueCommentInput {
            project_id: 1,
            issue_id: 999_999,
            body: "Valid".to_string(),
        },
    )
    .expect_err("missing issue must fail");
    assert_eq!(missing_err.code, CommandErrorCode::IssueNotFound);

    let cross_project_err = IssueService::add_issue_comment_in_data_dir(
        dir.path(),
        AddIssueCommentInput {
            project_id: 2,
            issue_id: 16,
            body: "Cross project".to_string(),
        },
    )
    .expect_err("cross-project issue must fail");
    assert_eq!(
        cross_project_err.code,
        CommandErrorCode::IssueValidationFailed
    );
    assert_eq!(
        cross_project_err.reason.as_deref(),
        Some("issueNotInProject")
    );

    let timeline = IssueService::get_issue_timeline_in_data_dir(
        dir.path(),
        GetIssueTimelineInput {
            project_id: 1,
            issue_id: 16,
        },
    )
    .expect("read timeline");
    assert!(timeline.entries.is_empty());
}
