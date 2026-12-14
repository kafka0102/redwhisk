use rusqlite::params;

use super::github_issue_mirror::{
    ready_github_project, set_auth, set_mode, with_captured_forge_invocations,
};
use super::service::IssueService;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{CreateIssueInput, IssueStatus};

fn service(connection: &rusqlite::Connection) -> IssueService<'_> {
    IssueService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
    )
}

fn input(project_id: i64, title: &str, status: Option<IssueStatus>) -> CreateIssueInput {
    CreateIssueInput {
        project_id,
        title: title.to_string(),
        description: "  local draft description  ".to_string(),
        attachments: Vec::new(),
        label_ids: Vec::new(),
        status,
    }
}

fn count_issues(connection: &rusqlite::Connection) -> i64 {
    connection
        .query_row("SELECT COUNT(*) FROM issues", [], |row| row.get(0))
        .expect("count issues")
}

fn count_external_refs(connection: &rusqlite::Connection) -> i64 {
    connection
        .query_row("SELECT COUNT(*) FROM issue_external_refs", [], |row| {
            row.get(0)
        })
        .expect("count external refs")
}

#[test]
fn create_local_issue_bypasses_forge_even_in_remote_or_mixed_remote_modes() {
    let harness = ready_github_project("all_open", None);
    set_mode(&harness.connection, harness.project_id, "remote");
    set_auth(
        &harness.connection,
        harness.project_id,
        "github",
        "unauthenticated",
    );

    let (first, invocations) = with_captured_forge_invocations(|| {
        service(&harness.connection).create_local_issue(input(
            harness.project_id,
            "  Local Promote Issue  ",
            None,
        ))
    });
    let first = first.expect("remote mode must still create local issue");
    assert!(
        invocations.is_empty(),
        "forge must not be invoked for create_local_issue: {invocations:?}"
    );
    assert_eq!(first.number, 1);
    assert_eq!(first.title, "Local Promote Issue");
    assert_eq!(first.description, "local draft description");
    assert_eq!(first.status, IssueStatus::Backlog);

    set_mode(&harness.connection, harness.project_id, "mixed");
    set_auth(&harness.connection, harness.project_id, "github", "ready");
    harness
        .connection
        .execute(
            "UPDATE projects SET issue_create_source = 'remote' WHERE id = ?1",
            params![harness.project_id],
        )
        .expect("set mixed create source remote");

    let (second, second_invocations) = with_captured_forge_invocations(|| {
        service(&harness.connection).create_local_issue(input(
            harness.project_id,
            "Second Local Issue",
            Some(IssueStatus::Planning),
        ))
    });
    let second = second.expect("mixed remote mode must still create local issue");
    assert!(second_invocations.is_empty());
    assert_eq!(second.number, 2);
    assert_eq!(second.status, IssueStatus::Planning);
    assert_eq!(count_issues(&harness.connection), 2);
    assert_eq!(count_external_refs(&harness.connection), 0);

    let source: String = harness
        .connection
        .query_row(
            "SELECT source FROM issues WHERE id = ?1",
            params![first.id],
            |row| row.get(0),
        )
        .expect("query issue source");
    assert_eq!(source, "local");

    let last_activity: Option<i64> = harness
        .connection
        .query_row(
            "SELECT last_issue_activity_at FROM projects WHERE id = ?1",
            params![harness.project_id],
            |row| row.get(0),
        )
        .expect("query last_issue_activity_at");
    assert!(
        last_activity.is_some(),
        "create_local_issue must touch project issue activity timestamp"
    );
}

#[test]
fn create_local_issue_validates_title_initial_status_and_project() {
    let harness = ready_github_project("all_open", None);
    let svc = service(&harness.connection);

    let blank_err = svc
        .create_local_issue(input(harness.project_id, "   \n\t ", None))
        .expect_err("blank title must fail");
    assert_eq!(blank_err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(blank_err.reason.as_deref(), Some("titleRequired"));

    let empty_err = svc
        .create_local_issue(input(harness.project_id, "", None))
        .expect_err("empty title must fail");
    assert_eq!(empty_err.code, CommandErrorCode::IssueValidationFailed);

    let mut invalid_label_input = input(harness.project_id, "Valid Title", None);
    invalid_label_input.label_ids = vec![999_999];
    let bad_label_err = svc
        .create_local_issue(invalid_label_input)
        .expect_err("unknown label_id must fail");
    assert_eq!(bad_label_err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(bad_label_err.reason.as_deref(), Some("labelsInvalid"));

    let bad_status_err = svc
        .create_local_issue(input(
            harness.project_id,
            "Valid Title",
            Some(IssueStatus::Running),
        ))
        .expect_err("disallowed initial status must fail");
    assert_eq!(bad_status_err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(
        bad_status_err.reason.as_deref(),
        Some("initialStatusNotAllowed")
    );

    let missing_project_err = svc
        .create_local_issue(input(999_999, "Valid Title", None))
        .expect_err("missing project must fail");
    assert_eq!(missing_project_err.code, CommandErrorCode::ProjectNotFound);
}
