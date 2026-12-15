use rusqlite::{params, Connection};

#[path = "issue_link_edge_tests.rs"]
mod issue_link_edge_tests;
#[path = "issue_outbox_repository_tests.rs"]
mod issue_outbox_repository_tests;
#[path = "migration_0079_tests.rs"]
mod migration_0079_tests;

use crate::db::issue_external_ref_repository::{IssueExternalRefRepository, NewIssueExternalRef};
use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::migrations::MigrationRunner;
use crate::features::issue::completion::writeback::{
    CompletionForge, CompletionMethod, CompletionWriteback,
};
use crate::features::issue::completion::writeback_store::apply_persisted_writeback;
use crate::features::issue::github_issue_mirror::{ForgeIssueError, RemoteIssueState};
use crate::features::issue::remote_create::write_mirror_for_test;
use crate::features::issue::unavailable_recovery::mark_sync_status;

struct StubCloseForge;
impl CompletionForge for StubCloseForge {
    fn close_issue(&self) -> Result<(), ForgeIssueError> {
        Ok(())
    }
    fn comment_issue(&self, _body: &str) -> Result<(), ForgeIssueError> {
        Ok(())
    }
}

pub(super) fn seed_project_and_issues(conn: &Connection) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/rw', 10, 10)",
        [],
    )
    .unwrap();
    for id in [10_i64, 11, 12, 13] {
        conn.execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del)
             VALUES (?1, 1, ?1, 'Issue', '', 'backlog', 'local', 10, 10, 0)",
            params![id],
        )
        .unwrap();
    }
}

pub(super) fn link_arg<'a>(
    issue_id: i64,
    tracker_kind: &'a str,
    tracker_instance: &'a str,
    scope: &'a str,
    external_id: &'a str,
    external_number: Option<i64>,
    external_key: &'a str,
    sync_status: &'a str,
    client_token: Option<&'a str>,
) -> NewIssueLink<'a> {
    NewIssueLink {
        issue_id,
        project_id: 1,
        tracker_kind,
        tracker_instance,
        scope,
        external_id,
        external_number,
        external_key,
        external_url: if external_id.is_empty() {
            ""
        } else {
            "https://example.invalid/1"
        },
        role: "published",
        sync_status,
        client_token,
        now: 100,
    }
}

#[test]
fn issue_links_constraints_allow_multi_tracker_and_multiple_creating_but_block_duplicates() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let repo = IssueLinkRepository::new(&conn);

    repo.insert(&link_arg(
        10,
        "github",
        "github.com",
        "acme/rw",
        "GH_10",
        Some(10),
        "GH #10",
        "synced",
        None,
    ))
    .unwrap();
    repo.insert(&link_arg(
        10,
        "multica",
        "app.multica.ai",
        "ws-1",
        "MC_10",
        None,
        "MC-10",
        "synced",
        None,
    ))
    .unwrap();
    assert!(repo
        .insert(&link_arg(
            11,
            "github",
            "github.com",
            "acme/rw",
            "GH_10",
            Some(10),
            "GH #10",
            "synced",
            None
        ))
        .is_err());

    repo.insert(&link_arg(
        11,
        "github",
        "github.com",
        "acme/rw",
        "",
        None,
        "GH #?",
        "creating",
        Some("tok-1"),
    ))
    .unwrap();
    repo.insert(&link_arg(
        12,
        "github",
        "github.com",
        "acme/rw",
        "",
        None,
        "GH #?",
        "creating",
        Some("tok-2"),
    ))
    .unwrap();
    assert!(repo
        .insert(&link_arg(
            13,
            "github",
            "github.com",
            "acme/rw",
            "",
            None,
            "GH #?",
            "creating",
            Some("tok-1")
        ))
        .is_err());
}

#[test]
fn dual_write_keeps_issue_links_and_legacy_external_refs_consistent() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);

    let ref_repo = IssueExternalRefRepository::new(&conn);
    let row = NewIssueExternalRef {
        issue_id: 10,
        project_id: 1,
        provider: "github",
        host: "github.com",
        repo: "acme/rw",
        external_id: "GH_99",
        external_number: 99,
        external_url: "https://github.com/acme/rw/issues/99",
        remote_state: "open",
        author_login: Some("alice"),
        assignees_json: "[]",
        labels_json: "[]",
        remote_updated_at: 200,
        synced_at: 201,
        sync_status: "synced",
        remote_closed_while_running: false,
        remote_reopened: false,
    };
    ref_repo.insert_ref(&row).unwrap();
    let mut upd = row.clone();
    upd.remote_state = "closed";
    ref_repo.update_ref(&upd).unwrap();
    ref_repo.mark_ref_error(10).unwrap();

    let link_repo = IssueLinkRepository::new(&conn);
    let links = link_repo.list_for_issue(10).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].external_key, "GH #99");
    assert_eq!(links[0].remote_status_raw, "closed");
    assert_eq!(links[0].sync_status, "error");

    for (status, legacy) in [
        ("read_only", "error"),
        ("creating", "synced"),
        ("stale", "synced"),
    ] {
        link_repo
            .update_sync_status(links[0].id, status, None, 400)
            .unwrap();
        let stored: String = conn
            .query_row(
                "SELECT sync_status FROM issue_external_refs WHERE issue_id = 10",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored, legacy);
    }

    let tx = conn.unchecked_transaction().unwrap();
    write_mirror_for_test(
        &tx,
        11,
        1,
        "gitlab",
        "gitlab.com",
        "team/app",
        "GL_11",
        11,
        "https://gitlab.com/team/app/-/issues/11",
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(
        link_repo.list_for_issue(11).unwrap()[0].external_key,
        "GL #11"
    );

    mark_sync_status(&conn, 1, 11, "kept_local").unwrap();
    assert_eq!(
        link_repo.list_for_issue(11).unwrap()[0].sync_status,
        "kept_local"
    );

    apply_persisted_writeback(
        &conn,
        &StubCloseForge,
        11,
        CompletionMethod::MergeToBase,
        &CompletionWriteback {
            remote_state: RemoteIssueState::Open,
            close_remote_after_completion: true,
            comment_summary: false,
            completion: CompletionMethod::MergeToBase,
            local_completed: true,
            summary: String::new(),
            existing_open_pull_request: None,
            merged_change_request: false,
        },
    )
    .unwrap();
    assert_eq!(
        link_repo.list_for_issue(11).unwrap()[0].remote_lifecycle,
        "closed"
    );
}
