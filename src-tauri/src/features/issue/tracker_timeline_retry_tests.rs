use std::path::PathBuf;

use rusqlite::params;

use crate::types::issue_mirror::IssueSyncOutcome;

use super::github_issue_mirror::{
    open_issue, ready_github_project, sync_connected_issues, sync_project_issues,
    with_scripted_forge_output, FixedForge, ForgeIssueError, RemoteCommentPage,
    RemoteTimelineComment,
};
use super::remote_timeline::load_issue_timeline;

#[test]
fn sync_project_issues_retries_timeline_after_offline_failure_with_same_updated_at() {
    let harness = ready_github_project("all_open", None);

    let mut issue_17 = open_issue(17, "Retry timeline");
    issue_17.updated_at = 1_000;
    let seed_forge = FixedForge::new(vec![issue_17.clone()]);
    assert_eq!(
        sync_project_issues(&harness.connection, harness.project_id, &seed_forge, 10_000)
            .expect("seed")
            .outcome,
        IssueSyncOutcome::Synced
    );

    // Update remote_updated_at -> 2_000, but timeline fails Offline.
    let mut updated_17 = issue_17;
    updated_17.updated_at = 2_000;
    let failing_forge =
        FixedForge::new(vec![updated_17.clone()]).with_timeline_error(ForgeIssueError::Offline);
    let fail_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &failing_forge,
        20_000,
    )
    .expect("offline returns outcome");
    assert_eq!(fail_res.outcome, IssueSyncOutcome::CacheFailed);

    let (staged_ref_ts, staged_link_ts, staged_rev): (i64, i64, Option<String>) = harness
        .connection
        .query_row(
            "SELECT r.remote_updated_at, l.remote_updated_at, l.remote_revision
             FROM issue_external_refs r
             JOIN issue_links l ON l.issue_id = r.issue_id AND l.tracker_kind = 'github'
             WHERE r.external_number = 17",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("staged timestamps");
    assert_eq!(staged_ref_ts, 1_000);
    assert_eq!(staged_link_ts, 1_000);
    assert_eq!(staged_rev.as_deref(), Some("1000"));

    // Also test a newly inserted issue whose initial timeline sync fails Offline.
    let mut issue_18 = open_issue(18, "New issue with failed timeline");
    issue_18.updated_at = 2_500;
    let new_fail_forge = FixedForge::new(vec![updated_17.clone(), issue_18.clone()])
        .with_timeline_error(ForgeIssueError::Offline);
    let new_fail_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &new_fail_forge,
        25_000,
    )
    .expect("new offline returns outcome");
    assert_eq!(new_fail_res.outcome, IssueSyncOutcome::CacheFailed);

    // Next sync receives the exact same updated_at (2_000 and 2_500) -> MUST retry timelines.
    let comment_page = RemoteCommentPage {
        items: vec![RemoteTimelineComment {
            remote_comment_id: "c-retry-1".to_string(),
            author_login: "maya".to_string(),
            author_avatar_url: None,
            body: "comment persisted after recovery".to_string(),
            remote_created_at: 2_000,
            remote_updated_at: 2_000,
        }],
        inline_events: Vec::new(),
        has_next: false,
    };
    let recovery_forge =
        FixedForge::new(vec![updated_17, issue_18]).with_comment_pages(vec![comment_page]);
    let ok_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &recovery_forge,
        30_000,
    )
    .expect("recovery sync");
    assert_eq!(ok_res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(recovery_forge.comment_list_calls().len(), 2);

    let issue_17_id: i64 = harness
        .connection
        .query_row(
            "SELECT issue_id FROM issue_external_refs WHERE external_number = 17",
            [],
            |row| row.get(0),
        )
        .expect("issue 17 id");
    let issue_18_id: i64 = harness
        .connection
        .query_row(
            "SELECT issue_id FROM issue_external_refs WHERE external_number = 18",
            [],
            |row| row.get(0),
        )
        .expect("issue 18 id");

    for iid in [issue_17_id, issue_18_id] {
        let count: i64 = harness
            .connection
            .query_row(
                "SELECT COUNT(*) FROM issue_remote_comments WHERE issue_id = ?1",
                params![iid],
                |row| row.get(0),
            )
            .expect("comment count");
        assert_eq!(count, 1, "issue {iid} must recover remote comments");
    }

    let stored_updated_at: i64 = harness
        .connection
        .query_row(
            "SELECT remote_updated_at FROM issue_external_refs WHERE issue_id = ?1",
            params![issue_17_id],
            |row| row.get(0),
        )
        .expect("stored updated_at");
    assert_eq!(stored_updated_at, 2_000);
}

#[test]
fn sync_project_issues_skips_timeline_for_soft_deleted_issue_even_when_updated_at_changes() {
    let harness = ready_github_project("all_open", None);
    let mut issue_42 = open_issue(42, "Will be deleted");
    issue_42.updated_at = 1_000;
    let seed_forge = FixedForge::new(vec![issue_42.clone()]);
    sync_project_issues(&harness.connection, harness.project_id, &seed_forge, 10_000)
        .expect("seed");

    let issue_id: i64 = harness
        .connection
        .query_row(
            "SELECT issue_id FROM issue_external_refs WHERE external_number = 42",
            [],
            |row| row.get(0),
        )
        .expect("issue id");
    harness
        .connection
        .execute("UPDATE issues SET del = 1 WHERE id = ?1", params![issue_id])
        .expect("soft delete");

    issue_42.updated_at = 2_000;
    let forge = FixedForge::new(vec![issue_42]);
    let res = sync_project_issues(&harness.connection, harness.project_id, &forge, 20_000)
        .expect("sync deleted");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert!(
        forge.comment_list_calls().is_empty(),
        "applied == false must not trigger timeline comment fetch"
    );
    assert!(
        forge.event_list_calls().is_empty(),
        "applied == false must not trigger timeline event fetch"
    );
}

#[test]
fn sync_connected_issues_uses_project_forge_origin_for_self_hosted_gitlab_avatars() {
    let harness = ready_github_project("all_open", None);
    harness
        .connection
        .execute(
            "UPDATE project_forge_connections
             SET provider = 'gitlab', host_url = 'http://gitlab.internal:8080/', repo_path = 'acme/redwhisk'
             WHERE project_id = ?1",
            params![harness.project_id],
        )
        .expect("set gitlab connection");

    let list_json = r#"[{
        "id": 901,
        "iid": 55,
        "title": "Self-hosted avatar",
        "description": "body",
        "state": "opened",
        "web_url": "http://gitlab.internal:8080/acme/redwhisk/-/issues/55",
        "updated_at": "2026-11-05T10:00:00Z",
        "author": { "username": "alice" },
        "assignees": [],
        "labels": []
    }]"#;
    let notes_json = r#"[{
        "id": 701,
        "system": false,
        "body": "hello from self-hosted gitlab",
        "created_at": "2026-11-05T10:05:00Z",
        "author": {
            "username": "bob",
            "avatar_url": "/uploads/-/system/user/avatar/9/bob.png"
        }
    }]"#;

    let (res, _) = with_scripted_forge_output(
        vec![Ok(list_json.to_string()), Ok(notes_json.to_string())],
        || {
            sync_connected_issues(
                &harness.connection,
                harness.project_id,
                PathBuf::from("/tmp/redwhisk"),
                30_000,
            )
        },
    );
    assert_eq!(
        res.expect("sync connected").outcome,
        IssueSyncOutcome::Synced
    );

    let issue_id: i64 = harness
        .connection
        .query_row(
            "SELECT issue_id FROM issue_external_refs WHERE external_number = 55",
            [],
            |row| row.get(0),
        )
        .expect("issue id");
    let timeline = load_issue_timeline(&harness.connection, issue_id).expect("timeline");
    assert_eq!(timeline.entries.len(), 1);
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("http://gitlab.internal:8080/uploads/-/system/user/avatar/9/bob.png")
    );
}
