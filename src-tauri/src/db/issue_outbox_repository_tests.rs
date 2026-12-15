use rusqlite::Connection;

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
use crate::types::project_issue_source::{
    IssueProgressMode, IssueSourceMode, UpdateProjectIssueSourceSettings,
};

use super::{link_arg, seed_project_and_issues};

#[path = "issue_outbox_state_tests.rs"]
mod state_tests;

#[test]
fn outbox_and_comment_remote_posts_enforce_idempotency_and_crud() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let link_id = IssueLinkRepository::new(&conn)
        .insert(&NewIssueLink {
            issue_id: 10,
            project_id: 1,
            tracker_kind: "github",
            tracker_instance: "github.com",
            scope: "acme/rw",
            external_id: "GH_10",
            external_number: Some(10),
            external_key: "GH #10",
            external_url: "https://example.invalid/10",
            role: "origin",
            sync_status: "synced",
            client_token: None,
            now: 100,
        })
        .unwrap();
    let outbox = IssueOutboxRepository::new(&conn);
    let item = NewOutboxItem {
        issue_id: 10,
        link_id,
        op: "post_comment",
        payload_json: "{\"body\":\"hi\"}",
        idempotency_key: "k-1",
        coalesce_key: Some("progress_card:1"),
        next_attempt_at: 100,
        now: 100,
    };
    assert!(outbox.enqueue_idempotent(&item).unwrap().is_some());
    assert!(outbox.enqueue_idempotent(&item).unwrap().is_none());

    conn.execute(
        "INSERT INTO issue_comments (id, issue_id, body, kind, created_at, updated_at)
         VALUES (77, 10, 'p', 'progress', 100, 100)",
        [],
    )
    .unwrap();
    outbox
        .upsert_comment_remote_post(77, link_id, "rc-1", "h-1", None, 100)
        .unwrap();
    assert_eq!(
        outbox
            .find_comment_remote_post(77, link_id)
            .unwrap()
            .as_deref(),
        Some("rc-1")
    );
}

#[test]
fn mirror_role_skips_legacy_dual_write_and_delete_only_cleans_matching_origin() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let repo = IssueLinkRepository::new(&conn);
    let mut mirror = link_arg(
        10,
        "github",
        "github.com",
        "acme/rw",
        "GH_70",
        Some(70),
        "GH #70",
        "synced",
        None,
    );
    mirror.role = "mirror";
    let mirror_id = repo.insert(&mirror).unwrap();
    let legacy_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(legacy_count, 0);
    assert!(repo.delete_link(mirror_id).unwrap());

    let mut origin = mirror;
    origin.role = "origin";
    let origin_id = repo.insert(&origin).unwrap();
    let after_origin: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(after_origin, 1);
    assert!(repo.delete_link(origin_id).unwrap());
    let after_delete: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_external_refs WHERE issue_id = 10",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(after_delete, 0);
}

#[test]
fn project_issue_progress_mode_defaults_and_syncs_project_issue_sources() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RW', '/tmp/rw', 10, 10)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, auth_status, checked_at
         ) VALUES (1, 'github', 'https://github.com', 'acme/rw', 'ready', 10)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, created_at, updated_at
         ) VALUES (1, 'github', 'github.com', 'acme/rw', 10, 10)",
        [],
    )
    .unwrap();

    let repo = ProjectIssueSourceRepository::new(&conn);
    assert_eq!(
        repo.get(1).unwrap().unwrap().issue_progress_mode,
        IssueProgressMode::CardPlusMilestones
    );
    let mut remote_patch = updated_patch(1, Some(IssueSourceMode::Remote));
    remote_patch.issue_sync_enabled = Some(true);
    remote_patch.issue_progress_mode = Some(IssueProgressMode::Append);
    let updated = repo.update(remote_patch).unwrap();
    assert_eq!(updated.issue_progress_mode, IssueProgressMode::Append);
    let src: (String, i64, String) = conn
        .query_row(
            "SELECT default_progress_mode, enabled, sync_filter_json FROM project_issue_sources WHERE project_id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(src, ("append".into(), 1, "{}".into()));

    let mut remote_disabled = updated_patch(1, Some(IssueSourceMode::Remote));
    remote_disabled.issue_sync_enabled = Some(false);
    repo.update(remote_disabled).unwrap();
    let disabled_by_flag: i64 = conn
        .query_row(
            "SELECT enabled FROM project_issue_sources WHERE project_id = 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(disabled_by_flag, 0);

    conn.execute(
        "UPDATE project_forge_connections SET host_url = NULL WHERE project_id = 1",
        [],
    )
    .unwrap();
    let mut local_patch = updated_patch(1, Some(IssueSourceMode::Local));
    local_patch.issue_sync_enabled = Some(true);
    repo.update(local_patch).unwrap();
    let disabled_by_local: i64 = conn
        .query_row(
            "SELECT enabled FROM project_issue_sources WHERE project_id = 1 AND tracker_instance = 'github.com'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(disabled_by_local, 0);
}

fn updated_patch(
    project_id: i64,
    mode: Option<IssueSourceMode>,
) -> UpdateProjectIssueSourceSettings {
    UpdateProjectIssueSourceSettings {
        project_id,
        issue_source_mode: mode,
        issue_display_mode: None,
        issue_sync_scope: None,
        issue_sync_label: None,
        issue_sync_enabled: None,
        issue_sync_interval_seconds: None,
        issue_writeback_close_on_complete: None,
        issue_writeback_close_on_pr_merge: None,
        issue_writeback_comment: None,
        issue_create_source: None,
        issue_progress_mode: None,
    }
}
