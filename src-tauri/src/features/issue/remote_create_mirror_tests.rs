use rusqlite::params;

use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::github_issue_mirror::board::list_board_issues;
use crate::features::issue::github_issue_mirror::{
    open_issue, ready_github_project, FixedForge, RemoteIssue,
};
use crate::features::issue::remote_create::create_issue_with_forge;
use crate::features::issue::service::IssueService;
use crate::types::issue::CreateIssueInput;

fn mirror_issue() -> RemoteIssue {
    let mut issue = open_issue(128, "Mirror the remote issue");
    issue.external_id = "issue-128".to_string();
    issue.body = "Created on the forge, stored once locally.".to_string();
    issue.author_login = Some("lin".to_string());
    issue.assignees = vec!["yujianjia".to_string()];
    issue.labels = vec!["sync".to_string()];
    issue.updated_at = 1_700_000_000_000;
    issue
}

#[test]
fn remote_create_persists_one_mirror() {
    let harness = ready_github_project("all_open", None);
    harness
        .connection
        .execute(
            "UPDATE projects SET issue_create_source = 'remote' WHERE id = ?1",
            params![harness.project_id],
        )
        .expect("choose remote");
    let service = IssueService::new(
        IssueRepository::new(&harness.connection),
        ProjectRepository::new(&harness.connection),
    );
    let forge = FixedForge::new(vec![mirror_issue()]).with_created(mirror_issue());
    let created = create_issue_with_forge(
        &service,
        CreateIssueInput {
            project_id: harness.project_id,
            title: "Mirror the remote issue".to_string(),
            description: "Created on the forge, stored once locally.".to_string(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
        &forge,
        |_| Ok(()),
    )
    .expect("remote create should succeed");

    let issues: i64 = harness
        .connection
        .query_row("SELECT COUNT(*) FROM issues", [], |row| row.get(0))
        .expect("issues");
    let refs: i64 = harness
        .connection
        .query_row("SELECT COUNT(*) FROM issue_external_refs", [], |row| {
            row.get(0)
        })
        .expect("refs");
    assert_eq!(issues, 1);
    assert_eq!(refs, 1);
    let row: (String, String, String, String, i64, String) = harness
        .connection
        .query_row(
            "SELECT remote_author_login, remote_labels_json, remote_assignees_json,
                    remote_state, external_number, external_url
             FROM issue_external_refs",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .expect("external ref");
    assert_eq!(row.4, 128);
    assert_eq!(row.5, "https://github.com/acme/redwhisk/issues/128");
    assert_eq!(row.0, "lin");
    assert_eq!(row.1, "[\"sync\"]");
    assert_eq!(row.2, "[\"yujianjia\"]");
    assert_eq!(row.3, "open");
    let listed = list_board_issues(&harness.connection, harness.project_id).expect("board");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, created.id);
    assert_eq!(listed[0].external_number, Some(128));
}
