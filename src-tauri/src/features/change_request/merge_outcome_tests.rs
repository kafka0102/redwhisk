use crate::features::issue::ForgeIssueError;
use crate::types::errors::CommandError;

use super::merge_action_tests::{
    insert_remote_project, merge, merged_details, open_details, open_memory, persisted_state,
    synced_details,
};

#[test]
fn merge_reread_open_returns_host_text_without_deleting_source() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "failed to delete local branch")
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("still open");

    assert_eq!(error.reason.as_deref(), Some("changeRequestActionFailed"));
    assert_eq!(
        cause_message(&error).as_deref(),
        Some("failed to delete local branch")
    );
    assert_eq!(forge.merge_calls().len(), 1);
    assert!(forge.delete_calls().is_empty());
    assert_eq!(persisted_state(&connection), "open");
}

#[test]
fn merge_reread_closed_is_not_merged() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let mut closed = open_details(Some("MERGEABLE"), Vec::new());
    closed.state = "closed".to_string();
    let forge = failure_forge(&connection, project_id, "failed to delete local branch")
        .with_action_details(closed);

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("closed");

    assert_ne!(error.reason.as_deref(), Some("changeRequestNotMergeable"));
    assert!(forge.delete_calls().is_empty());
    assert_eq!(persisted_state(&connection), "open");
}

#[test]
fn merge_reread_missing_is_not_found() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "failed to delete local branch")
        .with_reread_error(ForgeIssueError::NotFound);

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("missing");

    assert_eq!(error.reason.as_deref(), Some("changeRequestNotFound"));
    assert!(forge.delete_calls().is_empty());
}

#[test]
fn merge_reread_failure_keeps_merge_command_text() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "failed to delete local branch")
        .with_reread_error(ForgeIssueError::CommandFailed);

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("reread failed");

    assert_eq!(
        cause_message(&error).as_deref(),
        Some("failed to delete local branch")
    );
    assert_ne!(error.reason.as_deref(), Some("changeRequestNotMergeable"));
    assert!(forge.delete_calls().is_empty());
}

#[test]
fn merge_without_delete_leaves_source_branch_unknown() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let mut refreshed = merged_details();
    refreshed.source_branch_deleted = Some(false);
    let forge = synced_details(&connection, project_id, Some("MERGEABLE"), Vec::new())
        .with_action_details(refreshed);

    let detail = merge(&connection, project_id, &forge, "merge", false).expect("merged");

    assert_eq!(detail.state, "merged");
    assert_eq!(detail.source_branch_deleted, None);
    assert!(forge.delete_calls().is_empty());
}

#[test]
fn merge_deletes_remote_source_branch_after_merge() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let mut refreshed = merged_details();
    refreshed.source_branch_deleted = None;
    let forge = synced_details(&connection, project_id, Some("MERGEABLE"), Vec::new())
        .with_action_details(refreshed);

    let detail = merge(&connection, project_id, &forge, "squash", true).expect("merged");

    assert_eq!(detail.state, "merged");
    assert_eq!(detail.source_branch_deleted, Some(true));
    assert_eq!(forge.delete_calls(), vec!["feat/window".to_string()]);
}

#[test]
fn merge_missing_remote_branch_counts_as_deleted() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = synced_details(&connection, project_id, Some("MERGEABLE"), Vec::new())
        .with_action_details(merged_details())
        .with_delete_error(ForgeIssueError::NotFound);

    let detail = merge(&connection, project_id, &forge, "squash", true).expect("merged");

    assert_eq!(detail.state, "merged");
    assert_eq!(detail.source_branch_deleted, Some(true));
}

#[test]
fn merge_remote_delete_failure_keeps_merged() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let mut refreshed = merged_details();
    refreshed.merge_method = None;
    let forge = synced_details(&connection, project_id, Some("MERGEABLE"), Vec::new())
        .with_action_details(refreshed)
        .with_delete_error(ForgeIssueError::CommandFailed);

    let detail = merge(&connection, project_id, &forge, "rebase", true).expect("merged");

    assert_eq!(detail.state, "merged");
    assert_eq!(detail.merge_method.as_deref(), Some("rebase"));
    assert_eq!(detail.source_branch_deleted, Some(false));
}

#[test]
fn merge_failure_includes_unmergeable_host_text() {
    let text = "X Pull request acme/repo#12 is not mergeable";
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, text)
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", false).expect_err("unmergeable");

    assert_eq!(cause_message(&error).as_deref(), Some(text));
}

#[test]
fn merge_failure_without_host_text_has_no_cause() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "")
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("empty host");

    assert_eq!(cause_message(&error), None);
}

#[test]
fn merge_failure_cause_keeps_two_thousand_host_characters() {
    let text = "m".repeat(2_000);
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, &text)
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("long host");

    assert_eq!(cause_message(&error).as_deref(), Some(text.as_str()));
}

#[test]
fn merge_failure_cause_drops_the_two_thousand_first_host_character() {
    let text = format!("{}z", "m".repeat(2_000));
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, &text)
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("longer host");
    let cause = cause_message(&error).expect("cause");

    assert_eq!(cause, "m".repeat(2_000));
    assert!(!cause.contains('z'));
}

#[test]
fn merge_host_offline_is_not_missing() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "Could not resolve host github.com")
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("offline");

    assert_eq!(error.reason.as_deref(), Some("forgeOffline"));
}

#[test]
fn merge_missing_pull_request_text_is_not_offline() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(
        &connection,
        project_id,
        "Could not resolve to a Pull Request with the number of 12.",
    )
    .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("missing pr");

    assert_eq!(error.reason.as_deref(), Some("changeRequestNotFound"));
    assert_ne!(error.reason.as_deref(), Some("forgeOffline"));
}

#[test]
fn merge_unresolved_text_is_neither_offline_nor_missing() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = failure_forge(&connection, project_id, "Could not resolve")
        .with_action_details(open_details(Some("MERGEABLE"), Vec::new()));

    let error = merge(&connection, project_id, &forge, "squash", true).expect_err("unresolved");

    assert_ne!(error.reason.as_deref(), Some("forgeOffline"));
    assert_ne!(error.reason.as_deref(), Some("changeRequestNotFound"));
}

#[test]
fn merge_admin_does_not_call_host() {
    let connection = open_memory();
    let project_id = insert_remote_project(&connection);
    let forge = synced_details(&connection, project_id, Some("MERGEABLE"), Vec::new());

    let error = merge(&connection, project_id, &forge, "admin", true).expect_err("admin");

    assert_eq!(
        error.reason.as_deref(),
        Some("changeRequestMergeMethodUnsupported")
    );
    assert!(forge.merge_calls().is_empty());
    assert!(forge.delete_calls().is_empty());
}

fn failure_forge(
    connection: &rusqlite::Connection,
    project_id: i64,
    text: &str,
) -> crate::features::issue::FixedForge {
    synced_details(connection, project_id, Some("MERGEABLE"), Vec::new())
        .with_action_failure_text(text)
        .with_action_error(ForgeIssueError::CommandFailed)
}

fn cause_message(error: &CommandError) -> Option<String> {
    let value = serde_json::to_value(error).expect("error json");
    let details = value.get("details")?.as_array()?;
    for detail in details {
        if detail.get("@type").and_then(|kind| kind.as_str()) == Some("Cause") {
            return detail
                .get("message")
                .and_then(|message| message.as_str())
                .map(str::to_string);
        }
    }
    None
}
