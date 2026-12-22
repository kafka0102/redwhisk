use std::collections::HashMap;
use std::sync::Mutex;

use rusqlite::params;

use crate::types::issue::IssueStatus;
use crate::types::issue_mirror::IssueSyncOutcome;

use super::super::board::list_board_issues;
use super::super::port::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort, RemoteCommentPage,
    RemoteEventPage, RemoteIssue, RemoteIssueState, RemotePostedComment, RemoteTargetState,
    TrackerCapabilities, TrackerPort,
};
use super::super::sync::sync_project_issues_with_options as sync_opts;
use super::support::{
    action_count, issue_row_count, issue_status, last_sync_error, ready_github_project,
    remote_issue, seed_remote_issue, Harness,
};

struct ReconcileForge {
    listed: Vec<RemoteIssue>,
    by_number: HashMap<i64, Result<RemoteIssue, ForgeIssueError>>,
    list_calls: Mutex<Vec<ForgeIssueListQuery>>,
    get_calls: Mutex<Vec<String>>,
    comment_calls: Mutex<Vec<String>>,
}

impl ReconcileForge {
    fn new(
        listed: Vec<RemoteIssue>,
        by_number: Vec<(i64, Result<RemoteIssue, ForgeIssueError>)>,
    ) -> Self {
        Self {
            listed,
            by_number: by_number.into_iter().collect(),
            list_calls: Mutex::new(Vec::new()),
            get_calls: Mutex::new(Vec::new()),
            comment_calls: Mutex::new(Vec::new()),
        }
    }
    fn list_calls(&self) -> Vec<ForgeIssueListQuery> {
        self.list_calls.lock().expect("list_calls").clone()
    }
    fn get_calls(&self) -> Vec<String> {
        self.get_calls.lock().expect("get_calls").clone()
    }
    fn comment_calls(&self) -> Vec<String> {
        self.comment_calls.lock().expect("comment_calls").clone()
    }
}

impl ForgeIssuePort for ReconcileForge {
    fn list_issues(&self, q: &ForgeIssueListQuery) -> Result<Vec<RemoteIssue>, ForgeIssueError> {
        self.list_calls.lock().expect("list_calls").push(q.clone());
        Ok(self.listed.clone())
    }
}

impl TrackerPort for ReconcileForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        Ok(TrackerCapabilities {
            can_write: false,
            can_edit_comment: false,
            can_pin_comment: false,
            supports_custom_status: false,
            supports_parent_child: false,
            max_comment_chars: 65_536,
        })
    }
    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        self.get_calls
            .lock()
            .expect("get_calls")
            .push(key_or_number.to_string());
        let num = key_or_number.trim().parse::<i64>().unwrap_or(0);
        self.by_number
            .get(&num)
            .cloned()
            .unwrap_or(Err(ForgeIssueError::NotFound))
    }
    fn find_issue_by_token(&self, _: &str) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        Ok(None)
    }
    fn create_issue_with_token(&self, _: &ForgeIssueDraft) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn set_state(&self, _: &str, _: RemoteTargetState) -> Result<(), ForgeIssueError> {
        Ok(())
    }
    fn update_fields(
        &self,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn post_comment(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn edit_comment(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }
    fn list_comments(
        &self,
        issue_ref: &str,
        _: Option<&str>,
        _: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        self.comment_calls
            .lock()
            .expect("comment_calls")
            .push(issue_ref.to_string());
        Ok(RemoteCommentPage::default())
    }
    fn list_events(&self, _: &str, _: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        Ok(RemoteEventPage::default())
    }
}

fn seed(h: &Harness, status: &str, ext: &str, num: i64, state: &str, del: bool) -> i64 {
    seed_remote_issue(&h.connection, h.project_id, status, ext, num, state, del)
}

fn set_watermark(h: &Harness, ts: i64) {
    h.connection
        .execute(
            "UPDATE projects SET last_issue_synced_at = ?1 WHERE id = ?2",
            params![ts, h.project_id],
        )
        .expect("watermark");
}

fn set_sync_status(h: &Harness, issue_id: i64, status: &str) {
    h.connection
        .execute(
            "UPDATE issue_external_refs SET sync_status = ?1 WHERE issue_id = ?2",
            params![status, issue_id],
        )
        .expect("sync_status");
}

fn closed_while_running(h: &Harness, issue_id: i64) -> bool {
    h.connection
        .query_row(
            "SELECT remote_closed_while_running FROM issue_external_refs WHERE issue_id = ?1",
            params![issue_id],
            |r| Ok(r.get::<_, i64>(0)? != 0),
        )
        .expect("flag")
}

#[test]
fn incremental_non_all_scopes_query_open_and_closed_and_skip_new_closed() {
    for (scope, label) in [
        ("assigned_to_me", None),
        ("all_open", None),
        ("label", Some("bug")),
    ] {
        let h = ready_github_project(scope, label);
        set_watermark(&h, 1_000);
        let existing = seed(&h, "backlog", "issue-10", 10, "open", false);
        let unseen = seed(&h, "backlog", "issue-50", 50, "open", false);
        let forge = ReconcileForge::new(
            vec![
                remote_issue(10, RemoteIssueState::Closed, "Closed existing"),
                remote_issue(99, RemoteIssueState::Closed, "Unknown closed"),
            ],
            vec![],
        );
        let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, false).expect("sync");
        assert_eq!(res.outcome, IssueSyncOutcome::Synced, "scope={scope}");
        assert!(forge.get_calls().is_empty(), "scope={scope}");
        assert_eq!(
            forge.list_calls()[0].states,
            vec![RemoteIssueState::Open, RemoteIssueState::Closed],
            "scope={scope}"
        );
        assert_eq!(
            issue_status(&h.connection, existing),
            "completed",
            "scope={scope}"
        );
        assert_eq!(
            issue_status(&h.connection, unseen),
            "backlog",
            "scope={scope}"
        );
        assert_eq!(action_count(&h.connection, existing), 1);
        assert_eq!(
            issue_row_count(&h.connection, h.project_id),
            2,
            "scope={scope}"
        );
    }
}

#[test]
fn incremental_non_all_scope_falls_back_to_external_number_and_skips_excluded_rows() {
    let h = ready_github_project("all_open", None);
    set_watermark(&h, 1_000);
    let renamed = seed(&h, "backlog", "legacy-ext-20", 20, "open", false);
    let kept = seed(&h, "backlog", "issue-21", 21, "open", false);
    let unlinked = seed(&h, "backlog", "issue-22", 22, "open", false);
    let deleted = seed(&h, "backlog", "issue-23", 23, "open", true);
    set_sync_status(&h, kept, "kept_local");
    set_sync_status(&h, unlinked, "unlinked");
    let forge = ReconcileForge::new(
        vec![
            remote_issue(20, RemoteIssueState::Closed, "Number match"),
            remote_issue(21, RemoteIssueState::Closed, "Kept"),
            remote_issue(22, RemoteIssueState::Closed, "Unlinked"),
            remote_issue(23, RemoteIssueState::Closed, "Deleted"),
        ],
        vec![],
    );
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, false).expect("sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(issue_status(&h.connection, renamed), "completed");
    for id in [kept, unlinked, deleted] {
        assert_eq!(issue_status(&h.connection, id), "backlog");
    }
}

#[test]
fn full_sync_non_all_scope_reconciles_unseen_open_issues_via_get_issue() {
    let h = ready_github_project("all_open", None);
    let backlog = seed(&h, "backlog", "issue-10", 10, "open", false);
    let running = seed(&h, "running", "issue-11", 11, "open", false);
    let cancelled = seed(&h, "cancelled", "issue-12", 12, "open", false);
    let deleted = seed(&h, "backlog", "issue-13", 13, "open", true);
    let kept = seed(&h, "backlog", "issue-14", 14, "open", false);
    let unlinked = seed(&h, "backlog", "issue-15", 15, "open", false);
    let _seen = seed(&h, "backlog", "issue-16", 16, "open", false);
    set_sync_status(&h, kept, "kept_local");
    set_sync_status(&h, unlinked, "unlinked");
    let mut closed_10 = remote_issue(10, RemoteIssueState::Closed, "Closed 10");
    closed_10.updated_at = 50;
    let forge = ReconcileForge::new(
        vec![remote_issue(16, RemoteIssueState::Open, "Still open")],
        vec![
            (10, Ok(closed_10)),
            (11, Ok(remote_issue(11, RemoteIssueState::Closed, "Run 11"))),
            (12, Ok(remote_issue(12, RemoteIssueState::Closed, "Can 12"))),
        ],
    );
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, true).expect("full sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    let mut called = forge.get_calls();
    called.sort();
    assert_eq!(called, vec!["10", "11", "12"]);
    assert_eq!(issue_status(&h.connection, backlog), "completed");
    assert_eq!(action_count(&h.connection, backlog), 1);
    assert_eq!(issue_status(&h.connection, running), "running");
    assert!(closed_while_running(&h, running));
    assert_eq!(issue_status(&h.connection, cancelled), "cancelled");
    assert_eq!(action_count(&h.connection, cancelled), 0);
    for id in [deleted, kept, unlinked] {
        assert_eq!(issue_status(&h.connection, id), "backlog");
    }
    assert!(forge.comment_calls().contains(&"10".to_string()));
}

#[test]
fn full_sync_reconcile_returns_credential_expired_on_unauthenticated() {
    let h = ready_github_project("all_open", None);
    let tracked = seed(&h, "backlog", "issue-10", 10, "open", false);
    let forge = ReconcileForge::new(vec![], vec![(10, Err(ForgeIssueError::Unauthenticated))]);
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, true).expect("sync");
    assert_eq!(res.outcome, IssueSyncOutcome::CredentialExpired);
    assert_eq!(
        last_sync_error(&h.connection, h.project_id).as_deref(),
        Some("credential_expired")
    );
    assert_eq!(issue_status(&h.connection, tracked), "backlog");
}

#[test]
fn full_sync_reconcile_skips_single_item_errors_and_continues_later_items() {
    let h = ready_github_project("all_open", None);
    let mut skipped = Vec::new();
    let mut responses = Vec::new();
    for (num, err) in [
        (10, ForgeIssueError::NotFound),
        (11, ForgeIssueError::Gone),
        (12, ForgeIssueError::Forbidden),
        (13, ForgeIssueError::CommandFailed),
        (14, ForgeIssueError::Unparseable),
    ] {
        skipped.push(seed(
            &h,
            "backlog",
            &format!("issue-{num}"),
            num,
            "open",
            false,
        ));
        responses.push((num, Err(err)));
    }
    let trailing = seed(&h, "backlog", "issue-15", 15, "open", false);
    responses.push((15, Ok(remote_issue(15, RemoteIssueState::Closed, "Closed"))));
    let forge = ReconcileForge::new(vec![], responses);
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, true).expect("sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(last_sync_error(&h.connection, h.project_id), None);
    for id in skipped {
        assert_eq!(issue_status(&h.connection, id), "backlog");
    }
    assert_eq!(issue_status(&h.connection, trailing), "completed");
}

#[test]
fn sync_heals_closed_ref_active_issues_without_network_and_respects_exclusions() {
    let h = ready_github_project("all_open", None);
    let planning = seed(&h, "planning", "i-1", 1, "closed", false);
    let backlog = seed(&h, "backlog", "i-2", 2, "closed", false);
    let review = seed(&h, "review", "i-3", 3, "closed", false);
    let blocked = seed(&h, "blocked", "i-4", 4, "closed", false);
    let running = seed(&h, "running", "i-5", 5, "closed", false);
    let cancelled = seed(&h, "cancelled", "i-6", 6, "closed", false);
    let deleted = seed(&h, "backlog", "i-7", 7, "closed", true);
    let kept = seed(&h, "backlog", "i-8", 8, "closed", false);
    let unlinked = seed(&h, "backlog", "i-9", 9, "closed", false);
    set_sync_status(&h, kept, "kept_local");
    set_sync_status(&h, unlinked, "unlinked");
    let forge = ReconcileForge::new(vec![], vec![]);
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, true).expect("sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert!(forge.get_calls().is_empty());
    for id in [planning, backlog, review, blocked] {
        assert_eq!(issue_status(&h.connection, id), "completed");
        assert_eq!(action_count(&h.connection, id), 1);
    }
    assert_eq!(issue_status(&h.connection, running), "running");
    assert_eq!(issue_status(&h.connection, cancelled), "cancelled");
    for id in [deleted, kept, unlinked] {
        assert_eq!(issue_status(&h.connection, id), "backlog");
    }
}

#[test]
fn all_scope_still_imports_new_closed_issue_directly_as_completed() {
    let h = ready_github_project("all", None);
    let unseen = seed(&h, "backlog", "issue-50", 50, "open", false);
    let forge = ReconcileForge::new(
        vec![remote_issue(77, RemoteIssueState::Closed, "Closed import")],
        vec![],
    );
    let res = sync_opts(&h.connection, h.project_id, &forge, 5_000, false).expect("sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert!(forge.get_calls().is_empty());
    let listed = list_board_issues(&h.connection, h.project_id).expect("list");
    assert_eq!(listed.len(), 2);
    let imported = listed
        .iter()
        .find(|item| item.external_number == Some(77))
        .expect("imported");
    assert_eq!(imported.status, IssueStatus::Completed);
    assert_eq!(action_count(&h.connection, imported.id), 0);
    let kept = listed
        .iter()
        .find(|item| item.id == unseen)
        .expect("unseen");
    assert_eq!(kept.status, IssueStatus::Backlog);
}
