mod assignee;
pub(crate) mod board;
mod cli;
mod create_cli;
mod forge_process;
mod gitlab;
mod parse;
mod port;
mod sync;
mod sync_decision;
mod sync_reconcile;
mod sync_upsert;
mod tracker_github;
mod tracker_gitlab;
mod tracker_port;

#[cfg(test)]
mod fixed_forge;
#[cfg(test)]
mod fixed_forge_tracker;

pub(crate) use cli::{parse_remote_issue_view, view_remote_issue};
pub use cli::{GithubCliForge, ProjectIssueForge};
pub(crate) use forge_process::capture_forge_output;
pub(crate) use forge_process::capture_forge_stdout;
pub(crate) use forge_process::classify_host_stderr;
pub use gitlab::GitlabCliForge;
pub use port::RemoteIssueState;
pub use port::{
    ChangeRequestWriteError, ForgeIssueDraft, ForgeIssueError, ForgeIssuePort, RemoteChangeRequest,
    RemoteChangeRequestDetails, RemoteCommentPage, RemoteEventPage, RemoteIssue,
    RemotePostedComment, RemoteTargetState, RemoteTimelineComment, RemoteTimelineEvent,
    TrackerCapabilities, TrackerPort,
};
pub(in crate::features::issue) use sync_decision::{
    decide, json_list, resolve_remote_import_timestamps,
};
pub(in crate::features::issue) use sync_upsert::apply_remote;
pub(crate) use tracker_github::GithubTrackerClient;
pub(crate) use tracker_gitlab::GitlabTrackerClient;
pub(crate) use tracker_port::ConnectedProjectForge;
pub(in crate::features::issue) use tracker_port::{
    filter_issue_by_token, parse_timestamp_millis, validate_safe_segment,
};

#[cfg(test)]
pub(crate) use behavior::support::{ready_github_project, seed_remote_issue, set_auth, set_mode};
#[cfg(test)]
pub(crate) use fixed_forge::{open_issue, FixedForge};
#[cfg(test)]
pub(crate) use forge_process::{
    with_captured_forge_invocations, with_scripted_forge_output, with_simulated_forge_failure,
    ForgeInvocation,
};
#[cfg(test)]
pub(crate) use sync::sync_project_issues;

pub(crate) use assignee::assignee_logins;
pub(in crate::features::issue) use assignee::first_board_assignee;
#[cfg(test)]
pub(crate) use board::load_issue_board;
pub(crate) use board::IssueBoardListResponse;
#[cfg(test)]
pub(crate) use sync::sync_connected_issues;
pub(crate) use sync::sync_connected_issues_with_options;
#[cfg(test)]
pub(crate) use sync::sync_connected_issues_with_secrets;

#[cfg(test)]
mod behavior;

#[cfg(test)]
mod tests {
    use super::behavior::support::ready_github_project;
    use super::behavior::support::seed_remote_issue;
    use super::behavior::support::set_mode;
    use super::board::list_board_issues;
    use super::board::list_board_page;
    use super::board::list_board_with_source_filter;
    use super::fixed_forge::{open_issue, FixedForge};
    use super::sync::sync_project_issues;
    use crate::types::issue::IssueStatus;
    use rusqlite::params;
    use rusqlite::Connection;

    #[test]
    fn import_open_github_issue_creates_one_backlog_issue() {
        let harness = ready_github_project("all_open", None);
        let forge = FixedForge::new(vec![open_issue(17, "Imported from GitHub")]);
        sync_project_issues(&harness.connection, harness.project_id, &forge, 1_000).expect("sync");

        let listed = list_board_issues(&harness.connection, harness.project_id).expect("list");
        assert_eq!(listed.len(), 1, "sync creates exactly one issue");
        assert_eq!(listed[0].source, "remote");
        assert_eq!(listed[0].status, crate::types::issue::IssueStatus::Backlog);
        assert_eq!(listed[0].external_number, Some(17));
        assert_eq!(listed[0].provider.as_deref(), Some("github"));
    }

    #[test]
    fn board_keeps_first_assignee_and_reads_legacy_login_names() {
        let harness = ready_github_project("all_open", None);
        let mut remote = open_issue(17, "Imported from GitHub");
        remote.assignees = vec!["yujianjia".to_string(), "other".to_string()];
        remote.remote_assignee = Some(crate::types::issue_mirror::IssueBoardAssignee {
            login: "yujianjia".to_string(),
            name: "\u{4e8e}\u{5efa}\u{5bb6}".to_string(),
            avatar_url: Some("https://avatars.example/y.png".to_string()),
        });
        let forge = FixedForge::new(vec![remote]);
        sync_project_issues(&harness.connection, harness.project_id, &forge, 1_000).expect("sync");

        let listed = list_board_page(
            &harness.connection,
            harness.project_id,
            None,
            None,
            None,
            None,
            None,
        )
        .expect("board");
        let assignee = listed.issues[0].remote_assignee.as_ref().expect("assignee");
        assert_eq!(assignee.login, "yujianjia");
        assert_eq!(assignee.name, "\u{4e8e}\u{5efa}\u{5bb6}");
        assert_eq!(
            assignee.avatar_url.as_deref(),
            Some("https://avatars.example/y.png")
        );
        let issue_id = listed.issues[0].issue.id;
        assert_eq!(
            detail_logins(&harness.connection, harness.project_id, issue_id),
            vec!["yujianjia".to_string(), "other".to_string(),]
        );

        harness
            .connection
            .execute(
                "UPDATE issue_external_refs SET remote_assignees_json = ?1 WHERE issue_id = ?2",
                params![r#"["ada"]"#, issue_id],
            )
            .expect("legacy assignees");
        let listed = list_board_page(
            &harness.connection,
            harness.project_id,
            None,
            None,
            None,
            None,
            None,
        )
        .expect("legacy board");
        let legacy = listed.issues[0].remote_assignee.as_ref().expect("legacy");
        assert_eq!(legacy.login, "ada");
        assert_eq!(legacy.name, "ada");
        assert!(legacy.avatar_url.is_none());
        assert_eq!(
            detail_logins(&harness.connection, harness.project_id, issue_id),
            vec!["ada".to_string()]
        );
    }

    #[test]
    fn sync_normalizes_relative_remote_avatar_urls_and_filters_unsafe_stored_schemes() {
        let harness = super::behavior::support::ready_gitlab_project("all_open", None);
        harness
            .connection
            .execute(
                "UPDATE project_forge_connections SET host_url = 'https://gitlab.example/' WHERE project_id = ?1",
                params![harness.project_id],
            )
            .expect("host_url");
        let mut remote = open_issue(21, "Self-hosted GitLab relative avatar");
        remote.url = String::new();
        remote.assignees = vec!["alice".to_string()];
        remote.remote_assignee = Some(crate::types::issue_mirror::IssueBoardAssignee {
            login: "alice".to_string(),
            name: "Alice".to_string(),
            avatar_url: Some("/uploads/avatar.png".to_string()),
        });
        let forge = FixedForge::new(vec![remote.clone()]);
        sync_project_issues(&harness.connection, harness.project_id, &forge, 1_000).expect("sync");

        let listed = list_board_page(
            &harness.connection,
            harness.project_id,
            None,
            None,
            None,
            None,
            None,
        )
        .expect("board");
        let assignee = listed.issues[0].remote_assignee.as_ref().expect("assignee");
        assert_eq!(
            assignee.avatar_url.as_deref(),
            Some("https://gitlab.example/uploads/avatar.png")
        );

        let mut updated = remote;
        updated.url = "http://gitlab.internal:8080/acme/redwhisk/-/issues/21".to_string();
        updated.remote_assignee = Some(crate::types::issue_mirror::IssueBoardAssignee {
            login: "alice".to_string(),
            name: "Alice".to_string(),
            avatar_url: Some("//cdn.example/updated.png".to_string()),
        });
        let forge_update = FixedForge::new(vec![updated]);
        sync_project_issues(
            &harness.connection,
            harness.project_id,
            &forge_update,
            2_000,
        )
        .expect("resync");

        let listed = list_board_page(
            &harness.connection,
            harness.project_id,
            None,
            None,
            None,
            None,
            None,
        )
        .expect("updated board");
        let assignee = listed.issues[0]
            .remote_assignee
            .as_ref()
            .expect("updated assignee");
        assert_eq!(
            assignee.avatar_url.as_deref(),
            Some("http://cdn.example/updated.png")
        );

        let issue_id = listed.issues[0].issue.id;
        for unsafe_url in ["javascript:alert(1)", "data:image/png;base64,AAA"] {
            harness
                .connection
                .execute(
                    "UPDATE issue_external_refs SET remote_assignees_json = ?1 WHERE issue_id = ?2",
                    params![
                        serde_json::json!([
                            { "login": "alice", "name": "Alice", "avatarUrl": unsafe_url }
                        ])
                        .to_string(),
                        issue_id
                    ],
                )
                .expect("unsafe stored avatar");
            let filtered = list_board_page(
                &harness.connection,
                harness.project_id,
                None,
                None,
                None,
                None,
                None,
            )
            .expect("filtered board");
            let assignee = filtered.issues[0]
                .remote_assignee
                .as_ref()
                .expect("assignee");
            assert_eq!(assignee.avatar_url, None);
        }
    }

    fn detail_logins(connection: &Connection, project_id: i64, issue_id: i64) -> Vec<String> {
        crate::features::issue::detail_read::read_issue_detail(
            connection,
            &crate::types::issue_detail::GetIssueDetailInput {
                project_id,
                issue_id,
            },
        )
        .expect("detail")
        .projection
        .expect("projection")
        .assignees
    }

    #[test]
    fn source_filter_local_returns_only_local_issue() {
        let harness = ready_github_project("all_open", None);
        harness
            .connection
            .execute(
                "INSERT INTO issues (
                    project_id, number, title, description, status, source, created_at, updated_at,
                    status_changed_at, del
                 ) VALUES (?1, 12, 'local-12', 'body', 'backlog', 'local', 10, 20, 20, 0)",
                params![harness.project_id],
            )
            .expect("local issue");
        seed_remote_issue(
            &harness.connection,
            harness.project_id,
            "backlog",
            "gh-128",
            128,
            "open",
            false,
        );
        seed_remote_issue(
            &harness.connection,
            harness.project_id,
            "running",
            "gh-130",
            130,
            "open",
            false,
        );

        let listed =
            list_board_with_source_filter(&harness.connection, harness.project_id, "local")
                .expect("list");

        assert_eq!(
            listed.issues.len(),
            1,
            "local filter keeps only the local issue"
        );
        assert_eq!(listed.issues[0].issue.number, 12);
        assert_eq!(listed.issues[0].source, "local");
        assert_eq!(listed.issues[0].issue.status, IssueStatus::Backlog);
        let totals = listed.status_totals.expect("filtered totals");
        assert_eq!(totals.backlog, 1);
        assert_eq!(totals.running, 0);
    }

    #[test]
    fn source_filter_remote_hides_local_issue() {
        let harness = mixed_board();
        let listed =
            list_board_with_source_filter(&harness.connection, harness.project_id, "remote")
                .expect("list");

        assert_eq!(listed.issues.len(), 2);
        assert!(listed.issues.iter().all(|issue| issue.source == "remote"));
        assert!(listed.issues.iter().all(|issue| issue.issue.number != 12));
        let totals = listed.status_totals.expect("totals");
        assert_eq!(totals.backlog, 1);
        assert_eq!(totals.running, 1);
    }

    #[test]
    fn source_filter_blank_and_all_keep_every_visible_issue() {
        let harness = mixed_board();
        let blank = list_board_page(
            &harness.connection,
            harness.project_id,
            Some(""),
            None,
            None,
            None,
            None,
        )
        .expect("blank");
        let absent = list_board_page(
            &harness.connection,
            harness.project_id,
            None,
            None,
            None,
            None,
            None,
        )
        .expect("absent");
        let all = list_board_with_source_filter(&harness.connection, harness.project_id, "all")
            .expect("all");

        assert_eq!(blank.issues.len(), 3);
        assert_eq!(absent.issues.len(), 3);
        assert_eq!(all.issues.len(), 3);
        let totals = blank.status_totals.expect("totals");
        assert_eq!(totals.backlog, 2);
        assert_eq!(totals.running, 1);
        assert_eq!(absent.status_totals, blank.status_totals);
        assert_eq!(all.status_totals, blank.status_totals);
    }

    #[test]
    fn source_filter_is_ignored_outside_mixed_mode() {
        let harness = mixed_board();
        set_mode(&harness.connection, harness.project_id, "local");
        let listed =
            list_board_with_source_filter(&harness.connection, harness.project_id, "remote")
                .expect("list");

        assert_eq!(listed.issues.len(), 1);
        assert_eq!(listed.issues[0].issue.number, 12);
        assert_eq!(listed.issues[0].source, "local");
    }

    #[test]
    fn source_filter_local_page_keeps_backlog_total() {
        let harness = ready_github_project("all_open", None);
        for number in 1..=6 {
            insert_local(
                &harness.connection,
                harness.project_id,
                number,
                "backlog",
                1,
            );
        }
        seed_remote_issue(
            &harness.connection,
            harness.project_id,
            "backlog",
            "gh-128",
            128,
            "open",
            false,
        );

        let listed = list_board_page(
            &harness.connection,
            harness.project_id,
            Some("local"),
            None,
            None,
            None,
            Some(5),
        )
        .expect("list");

        assert_eq!(listed.issues.len(), 5);
        assert!(listed.issues.iter().all(|issue| issue.source == "local"));
        let totals = listed.status_totals.expect("totals");
        assert_eq!(totals.backlog, 6);
        assert_eq!(totals.running, 0);
    }

    fn mixed_board() -> super::behavior::support::Harness {
        let harness = ready_github_project("all_open", None);
        insert_local(&harness.connection, harness.project_id, 12, "backlog", 20);
        seed_remote_issue(
            &harness.connection,
            harness.project_id,
            "backlog",
            "gh-128",
            128,
            "open",
            false,
        );
        seed_remote_issue(
            &harness.connection,
            harness.project_id,
            "running",
            "gh-130",
            130,
            "open",
            false,
        );
        harness
    }

    fn insert_local(
        connection: &Connection,
        project_id: i64,
        number: i64,
        status: &str,
        status_changed_at: i64,
    ) {
        connection
            .execute(
                "INSERT INTO issues (
                    project_id, number, title, description, status, source, created_at, updated_at,
                    status_changed_at, del
                 ) VALUES (?1, ?2, 'local', 'body', ?3, 'local', 10, 20, ?4, 0)",
                params![project_id, number, status, status_changed_at],
            )
            .expect("local issue");
    }
}
