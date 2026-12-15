use rusqlite::params;

use super::super::archive::open_issue_database;
use super::super::detail_read::read_issue_detail_in_data_dir;
use super::super::github_issue_mirror::{
    with_captured_forge_invocations, with_scripted_forge_output,
};
use super::super::remote_timeline::load_issue_timeline;
use super::refresh_issue_remote_availability_in_data_dir_with_status;
use super::tests::seed_file_issue;
use crate::types::issue_detail::GetIssueDetailInput;

#[test]
fn available_probe_syncs_github_timeline_once_and_skips_reemit_when_unchanged() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) = seed_file_issue(repo.path());
    let comments_json = r#"[{
        "id": 901,
        "body": "remote feedback",
        "created_at": "2026-11-05T10:00:00Z",
        "user": { "login": "maya", "avatar_url": "https://avatars.githubusercontent.com/u/11" }
    }]"#;
    let events_json = r#"[{
        "id": 902,
        "event": "closed",
        "created_at": "2026-11-05T10:05:00Z",
        "actor": { "login": "lin", "avatar_url": "https://avatars.githubusercontent.com/u/12" }
    }]"#;

    let ((detail, updated), invocations) = with_scripted_forge_output(
        vec![
            Ok("{}".to_string()),
            Ok(comments_json.to_string()),
            Ok(events_json.to_string()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("refresh available github")
        },
    );
    assert!(updated);
    assert_eq!(invocations.len(), 3);
    assert_eq!(invocations[0].args[0], "issue");
    assert_eq!(invocations[1].args[0], "api");
    assert_eq!(invocations[2].args[0], "api");
    assert!(detail.unavailable_banner.is_none());

    let database = open_issue_database(temp.path()).expect("reopen database");
    let timeline = load_issue_timeline(&database.connection, issue_id).expect("load timeline");
    assert_eq!(timeline.entries.len(), 2);
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/11")
    );
    assert_eq!(
        timeline.entries[1].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/12")
    );
    drop(database);

    let ((_detail_again, updated_again), invocations_again) = with_scripted_forge_output(
        vec![
            Ok("{}".to_string()),
            Ok(comments_json.to_string()),
            Ok(events_json.to_string()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("repeat refresh available github")
        },
    );
    assert!(!updated_again);
    assert_eq!(invocations_again.len(), 3);
}

#[test]
fn available_probe_syncs_gitlab_timeline_and_detail_read_remains_zero_cli() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) = seed_file_issue(repo.path());
    let database = open_issue_database(temp.path()).expect("open database");
    database
        .connection
        .execute(
            "UPDATE issue_external_refs
             SET provider = 'gitlab', host = 'gitlab.internal',
                 external_url = 'https://gitlab.internal/acme/redwhisk/-/issues/128'
             WHERE issue_id = ?1",
            params![issue_id],
        )
        .expect("switch to gitlab");
    drop(database);

    let notes_json = r#"[{
        "id": 910,
        "system": false,
        "body": "gitlab note",
        "created_at": "2026-11-05T10:00:00Z",
        "author": { "username": "maya", "avatar_url": "/uploads/maya.png" }
    }]"#;

    let ((_detail, updated), invocations) = with_scripted_forge_output(
        vec![Ok("{}".to_string()), Ok(notes_json.to_string())],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("refresh available gitlab")
        },
    );
    assert!(updated);
    assert_eq!(invocations.len(), 2);
    assert_eq!(invocations[0].program, "glab");
    assert_eq!(invocations[1].program, "glab");
    assert_eq!(invocations[1].args[0], "api");

    let database = open_issue_database(temp.path()).expect("reopen database");
    let timeline = load_issue_timeline(&database.connection, issue_id).expect("load timeline");
    assert_eq!(timeline.entries.len(), 1);
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("https://gitlab.internal/uploads/maya.png")
    );
    drop(database);

    let (detail, detail_invocations) = with_captured_forge_invocations(|| {
        read_issue_detail_in_data_dir(
            temp.path(),
            GetIssueDetailInput {
                project_id,
                issue_id,
            },
        )
        .expect("read issue detail")
    });
    assert!(detail_invocations.is_empty());
    assert!(detail.projection.is_some());
}

#[test]
fn kept_local_and_unlinked_skip_remote_probe_and_timeline_sync() {
    for status in ["kept_local", "unlinked"] {
        let repo = tempfile::tempdir().expect("repo");
        let (temp, project_id, issue_id) = seed_file_issue(repo.path());
        let database = open_issue_database(temp.path()).expect("open database");
        database
            .connection
            .execute(
                "UPDATE issue_external_refs SET sync_status = ?1 WHERE issue_id = ?2",
                params![status, issue_id],
            )
            .expect("update sync_status");
        drop(database);

        let ((_detail, updated), invocations) = with_scripted_forge_output(vec![], || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("refresh skipped issue")
        });
        assert!(!updated);
        assert!(
            invocations.is_empty(),
            "status `{status}` must skip probe and timeline sync, got {invocations:?}"
        );
    }
}

#[test]
fn gone_probe_marks_unavailable_with_single_cli_call_and_skips_timeline_sync() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) = seed_file_issue(repo.path());
    let ((detail, updated), invocations) =
        super::super::github_issue_mirror::with_simulated_forge_failure(
            super::super::github_issue_mirror::ForgeIssueError::Gone,
            || {
                refresh_issue_remote_availability_in_data_dir_with_status(
                    temp.path(),
                    GetIssueDetailInput {
                        project_id,
                        issue_id,
                    },
                )
                .expect("refresh gone")
            },
        );
    assert!(!updated);
    assert_eq!(invocations.len(), 1);
    assert_eq!(
        detail.projection.expect("projection").remote_state,
        "unavailable"
    );
    assert!(detail.unavailable_banner.is_some());
}

#[test]
fn available_probe_reports_updated_when_missing_avatar_is_backfilled() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) = seed_file_issue(repo.path());
    let comment_without_avatar = r#"[{
        "id": 921,
        "body": "first",
        "created_at": "2026-11-05T10:00:00Z",
        "user": { "login": "maya", "avatar_url": null }
    }]"#;
    let comment_with_avatar = r#"[{
        "id": 921,
        "body": "edited remotely",
        "created_at": "2026-11-05T10:00:00Z",
        "user": { "login": "maya", "avatar_url": "https://avatars.githubusercontent.com/u/99" }
    }]"#;

    let ((_, first_updated), _) = with_scripted_forge_output(
        vec![
            Ok("{}".to_string()),
            Ok(comment_without_avatar.to_string()),
            Ok("[]".to_string()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("first refresh")
        },
    );
    assert!(first_updated);

    let ((_, repeat_updated), _) = with_scripted_forge_output(
        vec![
            Ok("{}".to_string()),
            Ok(comment_without_avatar.to_string()),
            Ok("[]".to_string()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("repeat refresh without avatar")
        },
    );
    assert!(!repeat_updated);

    let ((_, backfill_updated), _) = with_scripted_forge_output(
        vec![
            Ok("{}".to_string()),
            Ok(comment_with_avatar.to_string()),
            Ok("[]".to_string()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                temp.path(),
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("backfill refresh with avatar")
        },
    );
    assert!(backfill_updated);

    let database = open_issue_database(temp.path()).expect("reopen database");
    let timeline = load_issue_timeline(&database.connection, issue_id).expect("load timeline");
    assert_eq!(timeline.entries.len(), 1);
    assert_eq!(
        timeline.entries[0].comment_body.as_deref(),
        Some("edited remotely")
    );
    assert_eq!(
        timeline.entries[0].actor.avatar_url.as_deref(),
        Some("https://avatars.githubusercontent.com/u/99")
    );
}
