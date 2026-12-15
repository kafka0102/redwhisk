use std::path::Path;

use rusqlite::{params, Connection};

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::migrations::MigrationRunner;

use super::super::github_issue_mirror::{
    with_scripted_forge_output, FixedForge, RemoteCommentPage, RemoteTimelineComment,
};
use super::{
    extract_attr, is_valid_repo_identifier, parse_redwhisk_comment_marker,
    sync_remote_issue_timeline, sync_remote_issue_timeline_with_port, RedwhiskCommentMarker,
    TimelineSyncStats,
};

fn seed_timeline_db() -> (Connection, i64) {
    let connection = Connection::open_in_memory().expect("open db");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("project");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del)
             VALUES (16, 1, 128, 'Remote Issue', '', 'backlog', 'remote', 1, 1, 0)",
            [],
        )
        .expect("issue");
    let link_id = IssueLinkRepository::new(&connection)
        .insert(&NewIssueLink {
            issue_id: 16,
            project_id: 1,
            tracker_kind: "github",
            tracker_instance: "github.com",
            scope: "acme/redwhisk",
            external_id: "EXT_128",
            external_number: Some(128),
            external_key: "GH #128",
            external_url: "https://github.com/acme/redwhisk/issues/128",
            role: "origin",
            sync_status: "synced",
            client_token: None,
            now: 10,
        })
        .expect("link");
    (connection, link_id)
}

#[test]
fn timeline_sync_stats_has_changes_tracks_each_counter_independently() {
    assert!(!TimelineSyncStats::default().has_changes());
    assert!(TimelineSyncStats {
        comments_changed: 1,
        events_changed: 0,
        claimed_posts: 0,
    }
    .has_changes());
    assert!(TimelineSyncStats {
        comments_changed: 0,
        events_changed: 1,
        claimed_posts: 0,
    }
    .has_changes());
    assert!(TimelineSyncStats {
        comments_changed: 0,
        events_changed: 0,
        claimed_posts: 1,
    }
    .has_changes());
}

#[test]
fn extract_attr_rejects_empty_values_and_marker_parser_requires_boundary() {
    assert_eq!(extract_attr("run= v=3", "run"), None);
    assert_eq!(extract_attr("session=7 turn=", "turn"), None);
    assert_eq!(extract_attr("run=12 v=3", "run"), Some("12"));

    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:progress -->"),
        Some(RedwhiskCommentMarker::Progress { run_id: None })
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:progress run= -->"),
        Some(RedwhiskCommentMarker::Progress { run_id: None })
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:delivery session=7 turn= -->"),
        Some(RedwhiskCommentMarker::Delivery {
            session_id: Some(7),
            turn_id: None,
        })
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:client_token=tok1 -->"),
        Some(RedwhiskCommentMarker::ClientToken)
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:client_token -->"),
        Some(RedwhiskCommentMarker::ClientToken)
    );

    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:progress_extra run=1 -->"),
        None
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:delivery_extra session=1 -->"),
        None
    );
    assert_eq!(
        parse_redwhisk_comment_marker("<!-- redwhisk:client_token_extra -->"),
        None
    );
}

#[test]
fn empty_marker_attributes_do_not_claim_local_comments() {
    let (connection, link_id) = seed_timeline_db();
    connection
        .execute(
            "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, workspace_mode, started_at, updated_at)
             VALUES (12, 1, 16, 'WF', 'Team', '{}', 'running', 'current_branch', 1, 1)",
            [],
        )
        .expect("workflow run");
    connection
        .execute(
            "INSERT INTO issue_comments (id, issue_id, body, kind, run_id, created_at, updated_at)
             VALUES (55, 16, 'progress body', 'progress', 12, 100, 100)",
            [],
        )
        .expect("progress comment");

    let forge = FixedForge::new(vec![]).with_comment_pages(vec![RemoteCommentPage {
        items: vec![RemoteTimelineComment {
            remote_comment_id: "rc-empty-run".to_string(),
            author_login: "bot".to_string(),
            author_avatar_url: None,
            body: "<!-- redwhisk:progress run= -->\nstep".to_string(),
            remote_created_at: 200,
            remote_updated_at: 200,
        }],
        inline_events: Vec::new(),
        has_next: false,
    }]);

    let stats =
        sync_remote_issue_timeline_with_port(&connection, 16, "github", Some(link_id), 128, &forge)
            .expect("sync");
    assert_eq!(stats.claimed_posts, 0);
    let claimed_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM issue_comment_remote_posts WHERE link_id = ?1",
            params![link_id],
            |row| row.get(0),
        )
        .expect("claimed count");
    assert_eq!(claimed_count, 0);
}

#[test]
fn repo_identifier_with_hash_skips_timeline_cli() {
    assert!(!is_valid_repo_identifier("acme/redwhisk#frag"));
    assert!(is_valid_repo_identifier("acme/redwhisk"));

    let (connection, _) = seed_timeline_db();
    connection
        .execute(
            "UPDATE issue_links SET scope = 'acme/redwhisk#frag' WHERE issue_id = 16",
            [],
        )
        .expect("update scope");
    connection
        .execute(
            "UPDATE issue_external_refs SET repo = 'acme/redwhisk#frag' WHERE issue_id = 16",
            [],
        )
        .expect("update ref");

    let (stats, invocations) = with_scripted_forge_output(vec![], || {
        sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128)
    });
    assert!(!stats.expect("skipped stats").has_changes());
    assert!(invocations.is_empty());
}
