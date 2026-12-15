use serde_json::json;
use tempfile::TempDir;

use super::issue_source::{
    get_project_issue_source_settings_in_data_dir, inspect_project_issue_connection_with_sample,
    update_project_issue_source_settings_in_data_dir, CliAuthOutcome, CliAuthSample,
};
use super::issue_source_settings_tests::{create_project, git_repo, input_from};
use crate::db::connection::DATABASE_FILE_NAME;
use crate::types::errors::CommandErrorCode;
use crate::types::project_issue_source::IssueProgressMode;

fn ready_github_sample() -> CliAuthSample {
    CliAuthSample {
        installed: true,
        outcome: CliAuthOutcome::Finished {
            success: true,
            output: "Logged in to github.com account alice".to_string(),
        },
    }
}

#[test]
fn issue_progress_mode_defaults_round_trips_and_keeps_null_or_omitted() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(&repos, "app", "git@github.com:acme/redwhisk.git");
    let project_id = create_project(data_dir.path(), repo);

    assert_eq!(
        get_project_issue_source_settings_in_data_dir(data_dir.path(), project_id)
            .expect("default settings")
            .issue_progress_mode,
        IssueProgressMode::CardPlusMilestones
    );

    inspect_project_issue_connection_with_sample(
        data_dir.path(),
        project_id,
        ready_github_sample(),
    )
    .expect("inspect connection");

    let conn =
        rusqlite::Connection::open(data_dir.path().join(DATABASE_FILE_NAME)).expect("open db");

    for (raw, expected) in [
        ("card", IssueProgressMode::Card),
        ("append", IssueProgressMode::Append),
        ("off", IssueProgressMode::Off),
    ] {
        let updated = update_project_issue_source_settings_in_data_dir(
            data_dir.path(),
            input_from(json!({
                "projectId": project_id,
                "issueProgressMode": raw,
            })),
        )
        .expect("update progress mode");
        assert_eq!(updated.issue_progress_mode, expected);

        let reloaded = get_project_issue_source_settings_in_data_dir(data_dir.path(), project_id)
            .expect("reload settings");
        assert_eq!(reloaded.issue_progress_mode, expected);

        let stored_default: String = conn
            .query_row(
                "SELECT default_progress_mode FROM project_issue_sources
                 WHERE project_id = ?1 AND tracker_kind = 'github'",
                [project_id],
                |row| row.get(0),
            )
            .expect("source default_progress_mode");
        assert_eq!(stored_default, raw);
    }

    let kept_on_null = update_project_issue_source_settings_in_data_dir(
        data_dir.path(),
        input_from(json!({
            "projectId": project_id,
            "issueProgressMode": null,
        })),
    )
    .expect("null keeps existing progress mode");
    assert_eq!(kept_on_null.issue_progress_mode, IssueProgressMode::Off);

    let kept_on_omitted = update_project_issue_source_settings_in_data_dir(
        data_dir.path(),
        input_from(json!({
            "projectId": project_id,
        })),
    )
    .expect("omitted keeps existing progress mode");
    assert_eq!(kept_on_omitted.issue_progress_mode, IssueProgressMode::Off);
}

#[test]
fn issue_progress_mode_rejects_invalid_values_without_writing() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(&repos, "app", "git@github.com:acme/redwhisk.git");
    let project_id = create_project(data_dir.path(), repo);

    inspect_project_issue_connection_with_sample(
        data_dir.path(),
        project_id,
        ready_github_sample(),
    )
    .expect("inspect connection");
    update_project_issue_source_settings_in_data_dir(
        data_dir.path(),
        input_from(json!({
            "projectId": project_id,
            "issueProgressMode": "card",
        })),
    )
    .expect("seed card progress mode");

    let before =
        get_project_issue_source_settings_in_data_dir(data_dir.path(), project_id).expect("before");

    for invalid in [json!(""), json!("invalid"), json!(1)] {
        let error = update_project_issue_source_settings_in_data_dir(
            data_dir.path(),
            input_from(json!({
                "projectId": project_id,
                "issueProgressMode": invalid,
            })),
        )
        .expect_err("invalid progress mode");
        assert_eq!(error.code, CommandErrorCode::ProjectValidationFailed);
        assert_eq!(error.reason.as_deref(), Some("issueProgressModeInvalid"));
    }

    let after =
        get_project_issue_source_settings_in_data_dir(data_dir.path(), project_id).expect("after");
    assert_eq!(after, before);

    let conn =
        rusqlite::Connection::open(data_dir.path().join(DATABASE_FILE_NAME)).expect("open db");
    let stored_default: String = conn
        .query_row(
            "SELECT default_progress_mode FROM project_issue_sources WHERE project_id = ?1",
            [project_id],
            |row| row.get(0),
        )
        .expect("stored default_progress_mode");
    assert_eq!(stored_default, "card");
}

#[test]
fn inspect_connection_syncs_and_updates_project_issue_sources() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let repo = git_repo(&repos, "app", "git@github.com:acme/redwhisk.git");
    let project_id = create_project(data_dir.path(), repo.clone());

    let conn =
        rusqlite::Connection::open(data_dir.path().join(DATABASE_FILE_NAME)).expect("open db");
    let initial_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM project_issue_sources WHERE project_id = ?1",
            [project_id],
            |row| row.get(0),
        )
        .expect("initial count");
    assert_eq!(initial_count, 0);

    update_project_issue_source_settings_in_data_dir(
        data_dir.path(),
        input_from(json!({
            "projectId": project_id,
            "issueProgressMode": "append",
            "issueSyncIntervalSeconds": 180,
        })),
    )
    .expect("update settings before inspect");

    inspect_project_issue_connection_with_sample(
        data_dir.path(),
        project_id,
        ready_github_sample(),
    )
    .expect("inspect github connection");

    let synced: (String, String, String, i64, String) = conn
        .query_row(
            "SELECT tracker_kind, tracker_instance, scope, sync_interval_seconds, default_progress_mode
             FROM project_issue_sources
             WHERE project_id = ?1",
            [project_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .expect("synced project_issue_sources row");
    assert_eq!(
        synced,
        (
            "github".to_string(),
            "github.com".to_string(),
            "acme/redwhisk".to_string(),
            180,
            "append".to_string(),
        )
    );

    // Mutate project_issue_sources row stale and re-inspect to verify sync updates existing row.
    conn.execute(
        "UPDATE project_issue_sources
         SET default_progress_mode = 'off', sync_interval_seconds = 60
         WHERE project_id = ?1",
        [project_id],
    )
    .expect("stale source row");

    inspect_project_issue_connection_with_sample(
        data_dir.path(),
        project_id,
        ready_github_sample(),
    )
    .expect("re-inspect connection");

    let refreshed: (String, i64) = conn
        .query_row(
            "SELECT default_progress_mode, sync_interval_seconds
             FROM project_issue_sources
             WHERE project_id = ?1 AND tracker_kind = 'github' AND scope = 'acme/redwhisk'",
            [project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("refreshed row");
    assert_eq!(refreshed, ("append".to_string(), 180));
}
