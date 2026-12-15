use std::path::PathBuf;

use rusqlite::{params, Connection};

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::migrations::MigrationRunner;
use crate::types::issue::IssueTimelineActionType;

use super::github_issue_mirror::{
    with_scripted_forge_output, ForgeIssueError, GithubCliForge, GitlabCliForge, TrackerPort,
};
use super::remote_timeline::{
    load_issue_timeline, upsert_remote_comments_on_connection, RemoteCommentWrite,
};
use super::remote_timeline_sync::sync_remote_issue_timeline;

fn seed_issue_with_link(
    provider: &str,
    host: &str,
    repo: &str,
    external_url: &str,
) -> (Connection, i64) {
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
             VALUES (16, 1, 128, 'Remote Issue', 'old body', 'backlog', 'remote', 1, 1, 0)",
            [],
        )
        .expect("issue");
    let link_id = IssueLinkRepository::new(&connection)
        .insert(&NewIssueLink {
            issue_id: 16,
            project_id: 1,
            tracker_kind: provider,
            tracker_instance: host,
            scope: repo,
            external_id: "EXT_128",
            external_number: Some(128),
            external_key: if provider == "github" {
                "GH #128"
            } else {
                "GL #128"
            },
            external_url,
            role: "origin",
            sync_status: "synced",
            client_token: None,
            now: 10,
        })
        .expect("insert link");
    (connection, link_id)
}

#[test]
fn capabilities_handles_read_only_403_and_preserves_offline_or_unauth_errors() {
    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (ro_caps, invocations) = with_scripted_forge_output(
        vec![Ok(
            r#"{"permissions":{"push":false,"triage":false}}"#.to_string()
        )],
        || gh.capabilities(),
    );
    let ro_caps = ro_caps.expect("read-only github caps");
    assert!(!ro_caps.can_write);
    assert_eq!(ro_caps.max_comment_chars, 65_536);
    assert_eq!(invocations[0].program, "gh");

    let (forbidden_caps, _) =
        with_scripted_forge_output(vec![Err(ForgeIssueError::Forbidden)], || gh.capabilities());
    assert!(!forbidden_caps.expect("403 degrades to read_only").can_write);

    let (offline_err, _) =
        with_scripted_forge_output(vec![Err(ForgeIssueError::Offline)], || gh.capabilities());
    assert_eq!(
        offline_err.expect_err("offline must error"),
        ForgeIssueError::Offline
    );

    let (unauth_err, _) =
        with_scripted_forge_output(vec![Err(ForgeIssueError::Unauthenticated)], || {
            gh.capabilities()
        });
    assert_eq!(
        unauth_err.expect_err("unauth must error"),
        ForgeIssueError::Unauthenticated
    );

    let gl = GitlabCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (gl_ro, gl_inv) = with_scripted_forge_output(
        vec![Ok(
            r#"{"permissions":{"project_access":{"access_level":10},"group_access":null}}"#
                .to_string(),
        )],
        || gl.capabilities(),
    );
    let gl_ro = gl_ro.expect("gitlab guest is read-only");
    assert!(!gl_ro.can_write);
    assert_eq!(gl_ro.max_comment_chars, 1_000_000);
    assert_eq!(gl_inv[0].program, "glab");

    let (gh_triage, _) = with_scripted_forge_output(
        vec![Ok(
            r#"{"permissions":{"push":false,"triage":true}}"#.to_string()
        )],
        || gh.capabilities(),
    );
    assert!(gh_triage.expect("triage grants write").can_write);

    let (gl_group, _) = with_scripted_forge_output(
        vec![Ok(r#"{"permissions":{"project_access":{"access_level":10},"group_access":{"access_level":20}}}"#.to_string())],
        || gl.capabilities(),
    );
    assert!(gl_group.expect("group reporter grants write").can_write);
}

#[test]
fn post_and_edit_comment_return_remote_ids_and_map_404_to_not_found() {
    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (posted, post_inv) = with_scripted_forge_output(
        vec![Ok(
            r#"{"id":99123,"updated_at":"2026-11-05T12:00:00Z"}"#.to_string()
        )],
        || gh.post_comment("128", "hello", Some("k1")),
    );
    let posted = posted.expect("gh post_comment");
    assert_eq!(posted.remote_comment_id, "99123");
    assert!(posted.updated_at > 0);
    assert_eq!(post_inv[0].program, "gh");

    let (edited_err, edit_inv) =
        with_scripted_forge_output(vec![Err(ForgeIssueError::NotFound)], || {
            gh.edit_comment("128", "99123", "updated", None)
        });
    assert_eq!(edited_err.expect_err("404 edit"), ForgeIssueError::NotFound);
    assert!(edit_inv[0].args.contains(&"PATCH".to_string()));

    let gl = GitlabCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (gl_posted, gl_inv) = with_scripted_forge_output(
        vec![Ok(
            r#"{"id":7788,"updated_at":"2026-11-05T12:05:00Z"}"#.to_string()
        )],
        || gl.post_comment("128", "gl hello", None),
    );
    let gl_posted = gl_posted.expect("gl post_comment");
    assert_eq!(gl_posted.remote_comment_id, "7788");
    assert_eq!(gl_inv[0].program, "glab");

    let (gl_edited, gl_edit_inv) = with_scripted_forge_output(
        vec![Ok(
            r#"{"id":7788,"updated_at":"2026-11-05T12:06:00Z"}"#.to_string()
        )],
        || gl.edit_comment("128", "7788", "gl edited", None),
    );
    assert_eq!(gl_edited.expect("gl edit").remote_comment_id, "7788");
    assert!(gl_edit_inv[0].args.contains(&"PUT".to_string()));
}

#[test]
fn timeline_sync_paginates_over_100_comments_updates_edited_body_and_claims_own_comments() {
    let (connection, link_id) = seed_issue_with_link(
        "github",
        "github.com",
        "acme/redwhisk",
        "https://github.com/acme/redwhisk/issues/128",
    );
    connection
        .execute(
            "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, workspace_mode, started_at, updated_at)
             VALUES (12, 1, 16, 'WF', 'Team', '{}', 'running', 'current_branch', 1, 1)",
            [],
        )
        .expect("workflow_run");
    connection
        .execute(
            "INSERT INTO issue_comments (id, issue_id, body, kind, run_id, created_at, updated_at)
             VALUES (55, 16, 'progress body', 'progress', 12, 100, 100)",
            [],
        )
        .expect("local progress comment");

    let mut page1_items = Vec::new();
    for i in 1..=100 {
        page1_items.push(serde_json::json!({
            "id": i,
            "body": if i == 1 { "original body" } else { "c" },
            "created_at": "2026-11-05T10:00:00Z",
            "updated_at": "2026-11-05T10:00:00Z",
            "user": { "login": "maya", "avatar_url": "https://avatars.githubusercontent.com/u/1" }
        }));
    }
    let page2_items = serde_json::json!([
        {
            "id": 101,
            "body": "> 🤖 RedWhisk\n<!-- redwhisk:progress run=12 v=3 -->\nstep 1",
            "created_at": "2026-11-05T10:01:00Z",
            "updated_at": "2026-11-05T10:01:00Z",
            "user": { "login": "bot" }
        },
        {
            "id": 102,
            "body": "tail human comment",
            "created_at": "2026-11-05T10:02:00Z",
            "updated_at": "2026-11-05T10:02:00Z",
            "user": { "login": "maya" }
        }
    ]);

    let (stats, _) = with_scripted_forge_output(
        vec![
            Ok(serde_json::to_string(&page1_items).unwrap()),
            Ok(page2_items.to_string()),
            Ok("[]".to_string()),
        ],
        || {
            sync_remote_issue_timeline(
                &connection,
                1,
                16,
                "github",
                std::path::Path::new("/tmp/redwhisk"),
                128,
            )
        },
    );
    let stats = stats.expect("first multi-page sync");
    assert!(stats.has_changes());
    assert_eq!(stats.claimed_posts, 1);

    // 100 + 1 human comments persisted; progress comment 101 skipped and claimed.
    let timeline = load_issue_timeline(&connection, 16).expect("timeline");
    let remote_comments: Vec<_> = timeline
        .entries
        .iter()
        .filter(|e| e.action_type == IssueTimelineActionType::RemoteComment)
        .collect();
    assert_eq!(remote_comments.len(), 101);
    assert!(remote_comments.iter().all(|c| !c
        .comment_body
        .as_deref()
        .unwrap_or("")
        .contains("redwhisk:progress")));

    let claimed_remote_id: String = connection
        .query_row(
            "SELECT remote_comment_id FROM issue_comment_remote_posts WHERE comment_id = 55 AND link_id = ?1",
            params![link_id],
            |row| row.get(0),
        )
        .expect("claimed mapping");
    assert_eq!(claimed_remote_id, "101");

    // Now human comment #1 is edited remotely -> must overwrite local body & remote_updated_at.
    let edited_page = serde_json::json!([{
        "id": 1,
        "body": "edited remote body",
        "created_at": "2026-11-05T10:00:00Z",
        "updated_at": "2026-11-05T12:30:00Z",
        "user": { "login": "maya" }
    }]);
    let (resync, _) = with_scripted_forge_output(
        vec![Ok(edited_page.to_string()), Ok("[]".to_string())],
        || {
            sync_remote_issue_timeline(
                &connection,
                1,
                16,
                "github",
                std::path::Path::new("/tmp/redwhisk"),
                128,
            )
        },
    );
    assert!(resync.expect("resync").comments_changed >= 1);
    let (body, updated_at): (String, i64) = connection
        .query_row(
            "SELECT body, remote_updated_at FROM issue_remote_comments WHERE issue_id = 16 AND remote_comment_id = '1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("updated comment");
    assert_eq!(body, "edited remote body");
    assert!(updated_at > 1_793_872_800_000);

    // multica provider is accepted by remote_timeline.
    upsert_remote_comments_on_connection(
        &connection,
        16,
        &[RemoteCommentWrite {
            provider: "multica".to_string(),
            remote_comment_id: "mc-1".to_string(),
            author_login: "alex".to_string(),
            author_avatar_url: None,
            body: "from multica".to_string(),
            remote_created_at: 1000,
            remote_updated_at: 2000,
        }],
    )
    .expect("multica provider accepted");
}
