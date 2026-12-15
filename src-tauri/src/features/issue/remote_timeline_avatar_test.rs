use rusqlite::{params, Connection};

use super::tests::{epoch_millis, prepare_issue};
use super::{
    load_issue_timeline, upsert_remote_comments_on_connection, upsert_remote_events_on_connection,
    RemoteCommentWrite, RemoteEventWrite,
};

#[test]
fn repeat_upsert_backfills_missing_avatars_and_updates_edited_body_with_exact_counts() {
    let connection = Connection::open_in_memory().expect("open database");
    prepare_issue(&connection);
    let first_at = epoch_millis("2026-11-05T10:00:00Z");
    let later_at = epoch_millis("2026-11-05T12:00:00Z");

    let initial_comment = RemoteCommentWrite {
        provider: "github".to_string(),
        remote_comment_id: "c-fill".to_string(),
        author_login: "maya".to_string(),
        author_avatar_url: None,
        body: "original body".to_string(),
        remote_created_at: first_at,
        remote_updated_at: first_at,
    };
    assert_eq!(
        upsert_remote_comments_on_connection(&connection, 16, &[initial_comment.clone()])
            .expect("insert comment"),
        1
    );
    let mut backfill_comment = initial_comment.clone();
    backfill_comment.author_avatar_url = Some("https://avatars.githubusercontent.com/u/7".into());
    backfill_comment.remote_created_at = later_at;
    assert_eq!(
        upsert_remote_comments_on_connection(&connection, 16, &[backfill_comment.clone()])
            .expect("backfill comment avatar"),
        1
    );
    assert_eq!(
        upsert_remote_comments_on_connection(&connection, 16, &[backfill_comment.clone()])
            .expect("repeat identical comment avatar"),
        0
    );
    assert_eq!(
        upsert_remote_comments_on_connection(&connection, 16, &[initial_comment])
            .expect("null avatar does not clear existing avatar"),
        0
    );

    let initial_event = RemoteEventWrite {
        provider: "github".to_string(),
        remote_event_id: "e-fill".to_string(),
        event_type: "labeled".to_string(),
        actor_login: Some("lin".to_string()),
        actor_avatar_url: None,
        payload_json: None,
        remote_created_at: first_at + 1,
    };
    assert_eq!(
        upsert_remote_events_on_connection(&connection, 16, &[initial_event.clone()])
            .expect("insert event"),
        1
    );
    let mut backfill_event = initial_event.clone();
    backfill_event.actor_avatar_url = Some("https://avatars.githubusercontent.com/u/8".into());
    backfill_event.remote_created_at = later_at + 1;
    assert_eq!(
        upsert_remote_events_on_connection(&connection, 16, &[backfill_event.clone()])
            .expect("backfill event avatar"),
        1
    );
    assert_eq!(
        upsert_remote_events_on_connection(&connection, 16, &[backfill_event.clone()])
            .expect("repeat identical event avatar"),
        0
    );
    assert_eq!(
        upsert_remote_events_on_connection(&connection, 16, &[initial_event])
            .expect("null event avatar does not clear existing avatar"),
        0
    );

    let mut updated_comment = backfill_comment;
    updated_comment.author_avatar_url = Some("https://avatars.githubusercontent.com/u/70".into());
    updated_comment.body = "edited body".to_string();
    updated_comment.remote_updated_at = later_at;
    assert_eq!(
        upsert_remote_comments_on_connection(&connection, 16, &[updated_comment])
            .expect("update existing comment avatar and body"),
        1
    );
    let mut updated_event = backfill_event;
    updated_event.actor_avatar_url = Some("https://avatars.githubusercontent.com/u/80".into());
    assert_eq!(
        upsert_remote_events_on_connection(&connection, 16, &[updated_event])
            .expect("update existing event avatar"),
        1
    );

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    assert_eq!(timeline.entries.len(), 2);
    assert_eq!(timeline.entries[0].created_at, first_at);
    assert_eq!(
        timeline.entries[0].comment_body.as_deref(),
        Some("edited body")
    );
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/70")
    );
    assert_eq!(timeline.entries[1].created_at, first_at + 1);
    assert_eq!(
        timeline.entries[1].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/80")
    );
}

#[test]
fn unsafe_remote_avatar_urls_are_stripped_on_write_and_read_while_local_keeps_avatar_path() {
    let connection = Connection::open_in_memory().expect("open database");
    prepare_issue(&connection);
    connection
        .execute(
            "INSERT INTO user_profiles (id, name, avatar_path)
             VALUES (1, 'Alice', '/tmp/avatars/profile-1.png')
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, avatar_path = excluded.avatar_path",
            [],
        )
        .expect("upsert user profile");
    let local_at = epoch_millis("2026-11-05T09:00:00Z");
    connection
        .execute(
            "INSERT INTO issue_actions (issue_id, action_type, payload_json, created_at, actor_kind, actor_user_profile_id)
             VALUES (16, 'issue_created', '{}', ?1, 'user', 1)",
            params![local_at],
        )
        .expect("insert local action");

    upsert_remote_comments_on_connection(
        &connection,
        16,
        &[RemoteCommentWrite {
            provider: "github".to_string(),
            remote_comment_id: "c-unsafe".to_string(),
            author_login: "maya".to_string(),
            author_avatar_url: Some("javascript:alert(1)".to_string()),
            body: "x".to_string(),
            remote_created_at: local_at + 1,
            remote_updated_at: local_at + 1,
        }],
    )
    .expect("write unsafe comment avatar");
    upsert_remote_events_on_connection(
        &connection,
        16,
        &[RemoteEventWrite {
            provider: "github".to_string(),
            remote_event_id: "e-unsafe-write".to_string(),
            event_type: "labeled".to_string(),
            actor_login: Some("lin".to_string()),
            actor_avatar_url: Some("javascript:alert(2)".to_string()),
            payload_json: None,
            remote_created_at: local_at + 2,
        }],
    )
    .expect("write unsafe event avatar");
    connection
        .execute(
            "INSERT INTO issue_remote_comments (
                issue_id, provider, remote_comment_id, author_login, author_avatar_url,
                body, remote_created_at, remote_updated_at
             ) VALUES (16, 'github', 'c-dirty', 'maya', 'data:image/png;base64,BBB', 'dirty', ?1, ?1)",
            params![local_at + 3],
        )
        .expect("seed dirty comment avatar");
    connection
        .execute(
            "INSERT INTO issue_remote_events (
                issue_id, provider, remote_event_id, event_type, actor_login,
                actor_avatar_url, remote_created_at
             ) VALUES (16, 'github', 'e-dirty', 'closed', 'lin', 'data:image/png;base64,AAA', ?1)",
            params![local_at + 4],
        )
        .expect("seed dirty event avatar");

    let stored_comment_avatar: Option<String> = connection
        .query_row(
            "SELECT author_avatar_url FROM issue_remote_comments WHERE issue_id = 16 AND remote_comment_id = 'c-unsafe'",
            [],
            |row| row.get(0),
        )
        .expect("query stored comment avatar");
    assert_eq!(stored_comment_avatar, None);
    let stored_event_avatar: Option<String> = connection
        .query_row(
            "SELECT actor_avatar_url FROM issue_remote_events WHERE issue_id = 16 AND remote_event_id = 'e-unsafe-write'",
            [],
            |row| row.get(0),
        )
        .expect("query stored event avatar");
    assert_eq!(stored_event_avatar, None);

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    assert_eq!(timeline.entries.len(), 5);
    assert_eq!(
        timeline.entries[0].actor.avatar_path.as_deref(),
        Some("/tmp/avatars/profile-1.png")
    );
    assert_eq!(timeline.entries[0].actor.avatar_url, None);
    assert_eq!(timeline.entries[1].actor.avatar_url, None);
    assert_eq!(timeline.entries[2].actor.avatar_url, None);
    assert_eq!(timeline.entries[3].actor.avatar_url, None);
    assert_eq!(timeline.entries[4].actor.avatar_url, None);
}

#[test]
fn timeline_actor_json_serializes_avatar_url_only_when_present() {
    let connection = Connection::open_in_memory().expect("open database");
    prepare_issue(&connection);
    let local_at = epoch_millis("2026-11-05T09:00:00Z");
    connection
        .execute(
            "INSERT INTO issue_actions (issue_id, action_type, payload_json, created_at, actor_kind, actor_user_profile_id)
             VALUES (16, 'issue_created', '{}', ?1, 'user', 1)",
            params![local_at],
        )
        .expect("insert local action");
    upsert_remote_comments_on_connection(
        &connection,
        16,
        &[
            RemoteCommentWrite {
                provider: "github".to_string(),
                remote_comment_id: "c-with-avatar".to_string(),
                author_login: "maya".to_string(),
                author_avatar_url: Some("https://avatars.githubusercontent.com/u/1".to_string()),
                body: "with avatar".to_string(),
                remote_created_at: local_at + 1,
                remote_updated_at: local_at + 1,
            },
            RemoteCommentWrite {
                provider: "github".to_string(),
                remote_comment_id: "c-no-avatar".to_string(),
                author_login: "ghost".to_string(),
                author_avatar_url: None,
                body: "without avatar".to_string(),
                remote_created_at: local_at + 2,
                remote_updated_at: local_at + 2,
            },
        ],
    )
    .expect("upsert remote comments");

    let timeline = load_issue_timeline(&connection, 16).expect("load timeline");
    let json = serde_json::to_value(&timeline).expect("serialize timeline");
    let entries = json["entries"].as_array().expect("entries array");
    assert_eq!(entries.len(), 3);
    assert!(entries[0]["actor"].get("avatarUrl").is_none());
    assert_eq!(
        entries[1]["actor"]
            .get("avatarUrl")
            .and_then(|v| v.as_str()),
        Some("https://avatars.githubusercontent.com/u/1")
    );
    assert!(entries[2]["actor"].get("avatarUrl").is_none());
}
