use std::sync::Mutex;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::db::connection::DATABASE_FILE_NAME;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
use crate::features::issue::commands::sync_project_issues_in_data_dir_with_secrets;
use crate::secret_store::InMemorySecretStore;
use crate::types::issue_mirror::IssueSyncOutcome;
use crate::types::project_issue_source::{IssueSyncScope, UpdateProjectIssueSourceSettings};

use super::super::board::list_board_issues;
use super::super::cli::github_issue_list_args;
use super::super::forge_process::with_scripted_forge_output;
use super::super::gitlab::{gitlab_issue_list_args, retain_issues_since};
use super::super::port::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort, RemoteCommentPage,
    RemoteEventPage, RemoteIssue, RemoteIssueState, RemotePostedComment, RemoteTargetState,
    TrackerCapabilities, TrackerPort,
};
use super::super::sync::sync_project_issues_with_options as sync_opts;
use super::support::{ready_github_project, ready_gitlab_project, remote_issue, Harness};

struct WindowForge {
    issues: Vec<RemoteIssue>,
    calls: Mutex<Vec<ForgeIssueListQuery>>,
    timeline_calls: Mutex<Vec<String>>,
}

impl WindowForge {
    fn new(issues: Vec<RemoteIssue>) -> Self {
        Self {
            issues,
            calls: Mutex::new(Vec::new()),
            timeline_calls: Mutex::new(Vec::new()),
        }
    }

    fn calls(&self) -> Vec<ForgeIssueListQuery> {
        self.calls.lock().expect("calls").clone()
    }

    fn timeline_calls(&self) -> Vec<String> {
        self.timeline_calls.lock().expect("timeline_calls").clone()
    }
}

impl ForgeIssuePort for WindowForge {
    fn list_issues(
        &self,
        query: &ForgeIssueListQuery,
    ) -> Result<Vec<RemoteIssue>, ForgeIssueError> {
        self.calls.lock().expect("calls").push(query.clone());
        let filtered: Vec<RemoteIssue> = self
            .issues
            .iter()
            .filter(|issue| match query.assignee.as_deref() {
                Some("@me") => issue.assignees.iter().any(|login| login == "me"),
                Some(target) => issue.assignees.iter().any(|login| login == target),
                None => true,
            })
            .cloned()
            .collect();
        Ok(retain_issues_since(
            filtered,
            query.updated_after,
            query.limit,
        ))
    }
}

impl TrackerPort for WindowForge {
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

    fn get_issue(&self, _key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::NotFound)
    }

    fn find_issue_by_token(
        &self,
        _client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        Ok(None)
    }

    fn create_issue_with_token(
        &self,
        _draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }

    fn set_state(
        &self,
        _issue_ref: &str,
        _target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        Ok(())
    }

    fn update_fields(
        &self,
        _issue_ref: &str,
        _title: Option<&str>,
        _body: Option<&str>,
        _expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }

    fn post_comment(
        &self,
        _issue_ref: &str,
        _body: &str,
        _idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }

    fn edit_comment(
        &self,
        _issue_ref: &str,
        _remote_comment_id: &str,
        _body: &str,
        _expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Err(ForgeIssueError::CommandFailed)
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        _since: Option<&str>,
        _page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        self.timeline_calls
            .lock()
            .expect("timeline_calls")
            .push(issue_ref.to_string());
        Ok(RemoteCommentPage::default())
    }

    fn list_events(
        &self,
        _issue_ref: &str,
        _page: u32,
    ) -> Result<RemoteEventPage, ForgeIssueError> {
        Ok(RemoteEventPage::default())
    }
}

fn utc_millis(value: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(value)
        .expect("rfc3339")
        .timestamp_millis()
}

fn seed_watermark(harness: &Harness, synced_at: i64) {
    harness
        .connection
        .execute(
            "UPDATE projects SET last_issue_synced_at = ?1 WHERE id = ?2",
            params![synced_at, harness.project_id],
        )
        .expect("watermark");
}

fn board_numbers(harness: &Harness) -> Vec<i64> {
    list_board_issues(&harness.connection, harness.project_id)
        .expect("list")
        .into_iter()
        .filter_map(|issue| issue.external_number)
        .collect()
}

fn run_sync(harness: &Harness, forge: &WindowForge, ts: i64, full: bool) -> IssueSyncOutcome {
    sync_opts(&harness.connection, harness.project_id, forge, ts, full)
        .expect("sync")
        .outcome
}

#[test]
fn gitlab_full_sync_bypasses_watermark_and_stays_idempotent() {
    let synced_at = utc_millis("2026-12-16T05:51:14Z");
    let harness = ready_gitlab_project("all_open", None);
    seed_watermark(&harness, synced_at);
    let mut historical = remote_issue(122, RemoteIssueState::Open, "Older issue");
    historical.updated_at = utc_millis("2026-12-16T02:26:54Z");
    let forge = WindowForge::new(vec![historical]);

    assert_eq!(
        run_sync(&harness, &forge, synced_at + 1_000, false),
        IssueSyncOutcome::Synced
    );
    assert!(board_numbers(&harness).is_empty());

    assert_eq!(
        run_sync(&harness, &forge, synced_at + 2_000, true),
        IssueSyncOutcome::Synced
    );
    assert_eq!(board_numbers(&harness), vec![122]);
    assert_eq!(forge.timeline_calls(), vec!["122".to_string()]);

    let calls = forge.calls();
    assert_eq!(
        (calls[0].updated_after, calls[0].limit),
        (Some(synced_at), 200)
    );
    assert_eq!((calls[1].updated_after, calls[1].limit), (None, 500));
    assert!(!gitlab_issue_list_args(&calls[1])
        .iter()
        .any(|arg| arg == "--updated-after"));

    assert_eq!(
        run_sync(&harness, &forge, synced_at + 3_000, true),
        IssueSyncOutcome::Synced
    );
    assert_eq!(board_numbers(&harness), vec![122]);
    assert_eq!(forge.timeline_calls(), vec!["122".to_string()]);
}

#[test]
fn github_full_sync_omits_updated_search_filter_and_imports_older_issue() {
    let synced_at = utc_millis("2026-12-16T05:51:14Z");
    let harness = ready_github_project("all_open", None);
    seed_watermark(&harness, synced_at);
    let mut historical = remote_issue(88, RemoteIssueState::Open, "Older GitHub issue");
    historical.updated_at = utc_millis("2026-12-16T02:00:00Z");
    let forge = WindowForge::new(vec![historical]);

    run_sync(&harness, &forge, synced_at + 1_000, false);
    assert!(board_numbers(&harness).is_empty());

    run_sync(&harness, &forge, synced_at + 2_000, true);
    assert_eq!(board_numbers(&harness), vec![88]);

    let args_inc = github_issue_list_args(&forge.calls()[0]);
    let args_full = github_issue_list_args(&forge.calls()[1]);
    assert!(args_inc.iter().any(|arg| arg == "--search"));
    assert!(!args_full.iter().any(|arg| arg == "--search"));
    assert!(args_full
        .windows(2)
        .any(|pair| pair[0] == "--limit" && pair[1] == "500"));
}

#[test]
fn changing_scope_resets_watermark_so_default_sync_imports_unassigned_history() {
    let synced_at = utc_millis("2026-12-16T05:51:14Z");
    let harness = ready_gitlab_project("assigned_to_me", None);
    let mut unassigned = remote_issue(116, RemoteIssueState::Open, "Unassigned issue");
    unassigned.assignees.clear();
    unassigned.updated_at = utc_millis("2026-12-16T02:26:08Z");
    let forge = WindowForge::new(vec![unassigned]);

    run_sync(&harness, &forge, synced_at, false);
    assert!(board_numbers(&harness).is_empty());

    ProjectIssueSourceRepository::new(&harness.connection)
        .update(UpdateProjectIssueSourceSettings {
            project_id: harness.project_id,
            issue_source_mode: None,
            issue_sync_scope: Some(IssueSyncScope::AllOpen),
            issue_sync_label: None,
            issue_sync_enabled: None,
            issue_sync_interval_seconds: None,
            issue_writeback_close_on_complete: None,
            issue_writeback_close_on_pr_merge: None,
            issue_writeback_comment: None,
            issue_create_source: None,
            issue_display_mode: None,
            issue_progress_mode: None,
        })
        .expect("switch to all_open");

    run_sync(&harness, &forge, synced_at + 5_000, false);
    assert_eq!(forge.calls()[1].updated_after, None);
    assert_eq!(board_numbers(&harness), vec![116]);
}

#[test]
fn command_entrypoint_passes_full_sync_and_rejects_missing_project() {
    let data_dir = TempDir::new().expect("data dir");
    let conn = Connection::open(data_dir.path().join(DATABASE_FILE_NAME)).expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (name, repo_path, created_at, last_opened_at, issue_source_mode, issue_sync_scope, last_issue_synced_at)
         VALUES ('itsm-risk', '/tmp/itsm-risk', 1, 1, 'mixed', 'all_open', ?1)",
        params![1_797_400_274_042_i64],
    )
    .expect("project");
    let project_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO project_forge_connections (project_id, provider, host_url, repo_path, login, auth_status, cli_installed, cli_authenticated, checked_at)
         VALUES (?1, 'gitlab', 'https://gitlab.example.com', 'acme/itsm-risk', NULL, 'ready', 1, 1, 1)",
        params![project_id],
    )
    .expect("connection");
    drop(conn);

    let secret_store = InMemorySecretStore::new();
    for (full, expect_updated_after) in [(false, true), (true, false)] {
        let (res, inv) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
            sync_project_issues_in_data_dir_with_secrets(
                data_dir.path(),
                project_id,
                &secret_store,
                full,
            )
            .expect("command sync")
        });
        assert_eq!(res.outcome, IssueSyncOutcome::Synced);
        assert_eq!(
            inv[0].args.iter().any(|arg| arg == "--updated-after"),
            expect_updated_after
        );
    }

    let err =
        sync_project_issues_in_data_dir_with_secrets(data_dir.path(), 999_999, &secret_store, true)
            .expect_err("missing project must fail");
    assert!(err.message.contains("Project not found"), "{err:?}");
}
