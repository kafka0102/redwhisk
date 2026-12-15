use rusqlite::Connection;

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::migrations::MigrationRunner;

use super::{link_arg, seed_project_and_issues};

#[test]
fn published_link_preserves_existing_origin_in_legacy_refs_and_writes_when_local() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let repo = IssueLinkRepository::new(&conn);

    // Case 1: issue 10 has an origin link; inserting or updating a published link must not overwrite it.
    let mut origin = link_arg(
        10,
        "github",
        "github.com",
        "owner/origin-repo",
        "GH_10",
        Some(10),
        "GH #10",
        "synced",
        None,
    );
    origin.role = "origin";
    repo.insert(&origin).unwrap();

    let published_on_origin = link_arg(
        10,
        "gitlab",
        "gitlab.com",
        "team/pub-repo",
        "GL_20",
        Some(20),
        "GL #20",
        "synced",
        None,
    );
    let published_id = repo.insert(&published_on_origin).unwrap();
    repo.update_sync_status(published_id, "error", Some("rate limit"), 200)
        .unwrap();

    let preserved: (String, String, i64, String) = conn
        .query_row(
            "SELECT provider, repo, external_number, sync_status
             FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        preserved,
        (
            "github".into(),
            "owner/origin-repo".into(),
            10,
            "synced".into()
        )
    );

    // Case 2: pure local issue 11 has no origin link; inserting a published link writes issue_external_refs.
    let published_on_local = link_arg(
        11,
        "gitlab",
        "gitlab.com",
        "team/pub-repo",
        "GL_21",
        Some(21),
        "GL #21",
        "synced",
        None,
    );
    repo.insert(&published_on_local).unwrap();

    let written: (String, String, i64, String) = conn
        .query_row(
            "SELECT provider, repo, external_number, sync_status
             FROM issue_external_refs WHERE issue_id = 11",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        written,
        ("gitlab".into(), "team/pub-repo".into(), 21, "synced".into())
    );
}

#[test]
fn delete_published_link_with_same_provider_and_number_preserves_origin_legacy_ref() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let repo = IssueLinkRepository::new(&conn);

    let mut origin = link_arg(
        10,
        "github",
        "github.com",
        "owner/origin-repo",
        "GH_origin_10",
        Some(10),
        "GH #10",
        "synced",
        None,
    );
    origin.role = "origin";
    let origin_id = repo.insert(&origin).unwrap();

    let published = link_arg(
        10,
        "github",
        "github.com",
        "owner/pub-repo",
        "GH_pub_10",
        Some(10),
        "GH #10",
        "synced",
        None,
    );
    let published_id = repo.insert(&published).unwrap();

    assert!(repo.delete_link(published_id).unwrap());
    assert!(repo.find_by_id(published_id).unwrap().is_none());
    assert!(repo.find_by_id(origin_id).unwrap().is_some());

    let remaining: (String, i64) = conn
        .query_row(
            "SELECT repo, external_number FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(remaining, ("owner/origin-repo".into(), 10));

    assert!(repo.delete_link(origin_id).unwrap());
    let after_origin_delete: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(after_origin_delete, 0);
}

#[test]
fn find_by_client_token_matches_project_and_token_only() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (2, 'Other', '/tmp/other', 10, 10)",
        [],
    )
    .unwrap();

    let repo = IssueLinkRepository::new(&conn);
    let link_id = repo
        .insert(&NewIssueLink {
            issue_id: 10,
            project_id: 1,
            tracker_kind: "github",
            tracker_instance: "github.com",
            scope: "owner/repo",
            external_id: "",
            external_number: None,
            external_key: "GH #?",
            external_url: "",
            role: "published",
            sync_status: "creating",
            client_token: Some("tok-p1"),
            now: 100,
        })
        .unwrap();

    let hit = repo
        .find_by_client_token(1, "tok-p1")
        .unwrap()
        .expect("matching link");
    assert_eq!(hit.id, link_id);
    assert_eq!(hit.issue_id, 10);
    assert_eq!(hit.client_token.as_deref(), Some("tok-p1"));

    assert!(repo.find_by_client_token(2, "tok-p1").unwrap().is_none());
    assert!(repo
        .find_by_client_token(1, "tok-missing")
        .unwrap()
        .is_none());
}
