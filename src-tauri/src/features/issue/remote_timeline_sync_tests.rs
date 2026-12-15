use std::path::Path;

use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;
use crate::types::issue::{IssueTimelineActionType, IssueTimelineSource};

use super::super::github_issue_mirror::{with_scripted_forge_output, ForgeIssueError};
use super::super::remote_timeline::load_issue_timeline;
use super::sync_remote_issue_timeline;

fn seed_external_issue(provider: &str, host: &str, repo: &str, external_url: &str) -> Connection {
    let connection = Connection::open_in_memory().expect("open database");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del)
             VALUES (16, 1, 128, 'Remote Issue', '', 'backlog', 'remote', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO issue_external_refs (
                issue_id, project_id, provider, host, repo, external_id, external_number,
                external_url, remote_state, remote_author_login, remote_assignees_json,
                remote_labels_json, remote_updated_at, synced_at, sync_status
             ) VALUES (16, 1, ?1, ?2, ?3, 'EXT_128', 128, ?4, 'open', 'lin', '[]', '[]', 10, 10, 'synced')",
            params![provider, host, repo, external_url],
        )
        .expect("insert external ref");
    connection
}

#[test]
fn github_sync_persists_comments_and_events_with_ghost_fallback_and_idempotency() {
    let connection = seed_external_issue(
        "github",
        "github.com",
        "acme/redwhisk",
        "https://github.com/acme/redwhisk/issues/128",
    );
    let comments_json = r#"[
        {
            "id": 101,
            "body": "first comment",
            "created_at": "2026-11-05T10:00:00Z",
            "user": { "login": "maya", "avatar_url": "https://avatars.githubusercontent.com/u/1" }
        },
        {
            "id": "102",
            "body": "deleted user comment",
            "created_at": "2026-11-05T10:05:00Z",
            "user": null
        }
    ]"#;
    let events_json = r#"[
        {
            "id": 201,
            "event": "labeled",
            "created_at": "2026-11-05T10:10:00Z",
            "actor": { "login": "lin", "avatar_url": "https://avatars.githubusercontent.com/u/2" }
        }
    ]"#;

    let (stats, invocations) = with_scripted_forge_output(
        vec![Ok(comments_json.to_string()), Ok(events_json.to_string())],
        || sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128),
    );
    assert!(stats.expect("sync stats").has_changes());
    assert_eq!(invocations.len(), 2);
    assert_eq!(invocations[0].program, "gh");
    assert_eq!(
        invocations[0].args,
        vec![
            "api",
            "repos/acme/redwhisk/issues/128/comments?per_page=100"
        ]
    );
    assert_eq!(
        invocations[1].args,
        vec!["api", "repos/acme/redwhisk/issues/128/events?per_page=100"]
    );

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    assert_eq!(timeline.entries.len(), 3);
    assert_eq!(timeline.entries[0].actor.name, "maya");
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/1")
    );
    assert_eq!(
        timeline.entries[0].action_type,
        IssueTimelineActionType::RemoteComment
    );
    assert_eq!(timeline.entries[1].actor.name, "ghost");
    assert_eq!(timeline.entries[1].actor.avatar_url, None);
    assert_eq!(timeline.entries[2].actor.name, "lin");
    assert_eq!(
        timeline.entries[2].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/2")
    );
    assert_eq!(
        timeline.entries[2].action_type,
        IssueTimelineActionType::RemoteEvent
    );
    assert_eq!(timeline.entries[2].source, IssueTimelineSource::Remote);

    let (repeat_stats, _) = with_scripted_forge_output(
        vec![Ok(comments_json.to_string()), Ok(events_json.to_string())],
        || sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128),
    );
    assert!(
        !repeat_stats.expect("repeat stats").has_changes(),
        "re-syncing identical data should report no changes"
    );
}

#[test]
fn github_comments_and_events_are_isolated_and_preserve_existing_rows_on_failure() {
    let connection = seed_external_issue(
        "github",
        "github.com",
        "acme/redwhisk",
        "https://github.com/acme/redwhisk/issues/128",
    );
    let events_json = r#"[{
        "id": 301,
        "event": "closed",
        "created_at": "2026-11-05T11:00:00Z",
        "actor": { "login": "lin", "avatar_url": "https://avatars.githubusercontent.com/u/3" }
    }]"#;

    let (events_res, _) = with_scripted_forge_output(
        vec![
            Err(ForgeIssueError::CommandFailed),
            Ok(events_json.to_string()),
        ],
        || sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128),
    );
    assert_eq!(
        events_res.expect_err("comments failure must propagate"),
        ForgeIssueError::CommandFailed
    );
    assert_eq!(
        load_issue_timeline(&connection, 16)
            .expect("load timeline")
            .entries
            .len(),
        1,
        "events still land when comments CLI call fails"
    );

    let comments_json = r#"[{
        "id": 401,
        "body": "survived",
        "created_at": "2026-11-05T10:00:00Z",
        "user": { "login": "maya", "avatar_url": "https://avatars.githubusercontent.com/u/4" }
    }]"#;
    let (comments_res, _) = with_scripted_forge_output(
        vec![Ok(comments_json.to_string()), Ok("not-json".to_string())],
        || sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128),
    );
    assert_eq!(
        comments_res.expect_err("events parse error must propagate"),
        ForgeIssueError::Unparseable
    );
    assert_eq!(
        load_issue_timeline(&connection, 16)
            .expect("load timeline")
            .entries
            .len(),
        2,
        "comments still land when events JSON is invalid"
    );

    let (double_fail, _) = with_scripted_forge_output(
        vec![
            Ok("{\"message\":\"Not Found\"}".to_string()),
            Err(ForgeIssueError::Offline),
        ],
        || sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128),
    );
    assert!(double_fail.is_err());

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    assert_eq!(
        timeline.entries.len(),
        2,
        "failures never wipe existing comments or events"
    );
}

#[test]
fn invalid_repo_identifier_skips_sync_without_running_cli() {
    for bad_repo in [
        "",
        "   ",
        "acme/red whisk",
        "acme/redwhisk\n",
        "acme/redwhisk\u{0007}",
        "acme/redwhisk?a=1",
    ] {
        let connection = seed_external_issue(
            "github",
            "github.com",
            bad_repo,
            "https://github.com/acme/redwhisk/issues/128",
        );
        let (stats, invocations) = with_scripted_forge_output(vec![], || {
            sync_remote_issue_timeline(&connection, 1, 16, "github", Path::new("/tmp/repo"), 128)
        });
        assert!(!stats.expect("skipped stats").has_changes());
        assert!(
            invocations.is_empty(),
            "repo `{bad_repo}` must not invoke CLI, got {invocations:?}"
        );
    }
}

#[test]
fn gitlab_sync_splits_notes_and_normalizes_relative_avatar_urls_while_preserving_on_failure() {
    let connection = seed_external_issue(
        "gitlab",
        "gitlab.internal",
        "acme/redwhisk",
        "http://gitlab.internal:8080/acme/redwhisk/-/issues/128",
    );
    let notes_json = r#"[
        {
            "id": 501,
            "system": false,
            "body": "looks good",
            "created_at": "2026-11-05T10:00:00Z",
            "author": {
                "username": "maya",
                "avatar_url": "/uploads/-/system/user/avatar/5/avatar.png"
            }
        },
        {
            "id": 502,
            "system": true,
            "body": "closed",
            "created_at": "2026-11-05T10:05:00Z",
            "author": {
                "login": "lin",
                "avatar_url": "//cdn.example.com/lin.png"
            }
        }
    ]"#;

    let (stats, invocations) = with_scripted_forge_output(vec![Ok(notes_json.to_string())], || {
        sync_remote_issue_timeline(&connection, 1, 16, "gitlab", Path::new("/tmp/repo"), 128)
    });
    assert!(stats.expect("gitlab stats").has_changes());
    assert_eq!(invocations.len(), 1);
    assert_eq!(invocations[0].program, "glab");
    assert_eq!(
        invocations[0].args,
        vec!["api", "projects/:fullpath/issues/128/notes?per_page=100"]
    );

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    assert_eq!(timeline.entries.len(), 2);
    assert_eq!(
        timeline.entries[0].action_type,
        IssueTimelineActionType::RemoteComment
    );
    assert_eq!(timeline.entries[0].actor.name, "maya");
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("http://gitlab.internal:8080/uploads/-/system/user/avatar/5/avatar.png")
    );
    assert_eq!(
        timeline.entries[0].comment_body.as_deref(),
        Some("looks good")
    );

    assert_eq!(
        timeline.entries[1].action_type,
        IssueTimelineActionType::RemoteEvent
    );
    assert_eq!(timeline.entries[1].actor.name, "lin");
    assert_eq!(
        timeline.entries[1].actor.avatar_url.as_deref(),
        Some("http://cdn.example.com/lin.png")
    );
    let (event_type, payload_json): (String, String) = connection
        .query_row(
            "SELECT event_type, payload_json FROM issue_remote_events WHERE issue_id = 16 AND remote_event_id = '502'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("query gitlab event_type");
    assert_eq!(event_type, "system_note");
    assert!(payload_json.contains("closed"));

    let (fail_res, _) = with_scripted_forge_output(vec![Err(ForgeIssueError::Offline)], || {
        sync_remote_issue_timeline(&connection, 1, 16, "gitlab", Path::new("/tmp/repo"), 128)
    });
    assert_eq!(fail_res.expect_err("offline err"), ForgeIssueError::Offline);
    let (bad_json_res, _) =
        with_scripted_forge_output(vec![Ok("{\"error\":\"bad\"}".to_string())], || {
            sync_remote_issue_timeline(&connection, 1, 16, "gitlab", Path::new("/tmp/repo"), 128)
        });
    assert_eq!(
        bad_json_res.expect_err("bad json err"),
        ForgeIssueError::Unparseable
    );
    assert_eq!(
        load_issue_timeline(&connection, 16)
            .expect("load timeline")
            .entries
            .len(),
        2
    );

    let (repeat_stats, _) = with_scripted_forge_output(vec![Ok(notes_json.to_string())], || {
        sync_remote_issue_timeline(&connection, 1, 16, "gitlab", Path::new("/tmp/repo"), 128)
    });
    assert!(
        !repeat_stats.expect("repeat gitlab").has_changes(),
        "re-syncing identical gitlab notes should report no changes"
    );
}

#[test]
fn sync_strips_unsafe_avatars_handles_missing_actors_and_skips_invalid_issue_refs() {
    let github_connection = seed_external_issue(
        "github",
        "github.com",
        "acme/redwhisk",
        "https://github.com/acme/redwhisk/issues/128",
    );
    let github_comments = r#"[
        {
            "id": 601,
            "body": "unsafe avatar comment",
            "created_at": "2026-11-05T10:00:00Z",
            "user": { "login": "  ", "avatar_url": "javascript:alert(1)" }
        }
    ]"#;
    let github_events = r#"[
        {
            "id": 602,
            "event": "reopened",
            "created_at": "2026-11-05T10:05:00Z",
            "actor": null
        },
        {
            "id": 603,
            "event": "closed",
            "created_at": "2026-11-05T10:06:00Z",
            "actor": { "login": "lin", "avatar_url": "data:image/png;base64,AAA" }
        }
    ]"#;
    let (gh_stats, _) = with_scripted_forge_output(
        vec![
            Ok(github_comments.to_string()),
            Ok(github_events.to_string()),
        ],
        || {
            sync_remote_issue_timeline(
                &github_connection,
                1,
                16,
                "github",
                Path::new("/tmp/repo"),
                128,
            )
        },
    );
    assert!(gh_stats.expect("gh stats").has_changes());
    let gh_timeline = load_issue_timeline(&github_connection, 16).expect("load github timeline");
    assert_eq!(gh_timeline.entries.len(), 3);
    assert_eq!(gh_timeline.entries[0].actor.name, "ghost");
    assert_eq!(gh_timeline.entries[0].actor.avatar_url, None);
    assert_eq!(gh_timeline.entries[1].actor.name, "");
    assert_eq!(gh_timeline.entries[1].actor.avatar_url, None);
    assert_eq!(gh_timeline.entries[2].actor.name, "lin");
    assert_eq!(gh_timeline.entries[2].actor.avatar_url, None);

    let gitlab_connection = seed_external_issue(
        "gitlab",
        "gitlab.internal",
        "acme/redwhisk",
        "https://gitlab.internal/acme/redwhisk/-/issues/128",
    );
    let gitlab_notes = r#"[
        {
            "id": 701,
            "system": false,
            "body": "anonymous note",
            "created_at": "2026-11-05T10:00:00Z",
            "author": { "username": "", "avatar_url": "javascript:alert(2)" }
        }
    ]"#;
    let (gl_stats, _) = with_scripted_forge_output(vec![Ok(gitlab_notes.to_string())], || {
        sync_remote_issue_timeline(
            &gitlab_connection,
            1,
            16,
            "gitlab",
            Path::new("/tmp/repo"),
            128,
        )
    });
    assert!(gl_stats.expect("gl stats").has_changes());
    let gl_timeline = load_issue_timeline(&gitlab_connection, 16).expect("load gitlab timeline");
    assert_eq!(gl_timeline.entries.len(), 1);
    assert_eq!(gl_timeline.entries[0].actor.name, "ghost");
    assert_eq!(gl_timeline.entries[0].actor.avatar_url, None);

    let (non_positive, inv_non_positive) = with_scripted_forge_output(vec![], || {
        sync_remote_issue_timeline(
            &github_connection,
            1,
            16,
            "github",
            Path::new("/tmp/repo"),
            0,
        )
    });
    assert!(!non_positive.expect("non-positive stats").has_changes());
    assert!(inv_non_positive.is_empty());

    let (missing_ref, inv_missing_ref) = with_scripted_forge_output(vec![], || {
        sync_remote_issue_timeline(
            &github_connection,
            1,
            999,
            "github",
            Path::new("/tmp/repo"),
            128,
        )
    });
    assert!(!missing_ref.expect("missing ref stats").has_changes());
    assert!(inv_missing_ref.is_empty());
}
