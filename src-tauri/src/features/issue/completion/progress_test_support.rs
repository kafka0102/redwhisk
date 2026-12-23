//! Shared test fixture for `completion::progress_tests`.

use std::{fs, path::PathBuf, process::Command};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use crate::agent::{
    pty_session_manager::PtySessionManager, session_registry::AgentSessionRegistry,
};
use crate::db::{
    issue_repository::IssueRepository, migrations::MigrationRunner,
    project_repository::ProjectRepository,
};
use crate::features::issue::service::IssueService;
use crate::secret_store::InMemorySecretStore;
use crate::types::completion_progress::CompletionProgressEvent;
use crate::types::issue::{AdvanceIssueStatusInput, IssueRecord, IssueStatus};
use crate::types::issue_completion::*;

use super::progress::CompletionProgressSink;

pub(super) struct Fx {
    _tmp: TempDir,
    pub(super) repo: PathBuf,
    pub(super) wt: PathBuf,
    data: PathBuf,
    pub(super) conn: Connection,
    pty: PtySessionManager,
    reg: AgentSessionRegistry,
}

impl Fx {
    pub(super) fn worktree(dirty: bool, new_commit: bool, close_on_complete: bool) -> Self {
        Self::base(true, dirty, new_commit, close_on_complete)
    }

    pub(super) fn current_branch(close_on_complete: bool) -> Self {
        Self::base(false, false, false, close_on_complete)
    }

    fn base(is_wt: bool, dirty: bool, new_commit: bool, close_on_complete: bool) -> Self {
        let tmp = tempdir().expect("tmp");
        let repo = tmp.path().join("repo");
        let wt = tmp.path().join("wt");
        let data = tmp.path().join("data");
        fs::create_dir_all(&repo).expect("repo");
        fs::create_dir_all(&data).expect("data");
        git(&repo, &["init"]);
        git(&repo, &["config", "user.email", "rw@example.test"]);
        git(&repo, &["config", "user.name", "RW"]);
        git(&repo, &["checkout", "-b", "main"]);
        fs::write(repo.join("base.txt"), "base\n").expect("base");
        git(&repo, &["add", "base.txt"]);
        git(&repo, &["commit", "-m", "init"]);
        let wt_s = wt.to_string_lossy().to_string();
        let repo_s = repo.to_string_lossy().to_string();
        if is_wt {
            git(&repo, &["worktree", "add", "-b", "issue-16", &wt_s, "main"]);
            if new_commit {
                fs::write(wt.join("feat.txt"), "feat\n").expect("feat");
                git(&wt, &["add", "feat.txt"]);
                git(&wt, &["commit", "-m", "feat"]);
            }
            if dirty {
                fs::write(wt.join("dirty.txt"), "dirty\n").expect("dirty");
            }
        }
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
        MigrationRunner::default().run(&conn).expect("migrate");
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_writeback_close_on_complete)
             VALUES (1, 'RW', ?1, 1, 1, ?2)",
            params![repo_s, i64::from(close_on_complete)],
        )
        .expect("proj");
        conn.execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
             VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
            [],
        )
        .expect("prof");
        conn.execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, source, created_at, updated_at, del)
             VALUES (16, 1, 4, 'Issue 16', '', 'review', '[]', 'remote', 1, 1, 0)",
            [],
        )
        .expect("issue");
        let (mode, dir, wb, wp, ob) = if is_wt {
            (
                "worktree",
                wt_s.clone(),
                Some("issue-16"),
                Some(wt_s),
                Some("main"),
            )
        } else {
            ("current_branch", repo_s, None, None, None)
        };
        conn.execute(
            "INSERT INTO agent_sessions (id, project_id, number, issue_id, title, agent_profile_id, provider_session_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch, worktree_owner, log_path, list_inserted_at, last_active_at, started_at, closed_at, del)
             VALUES (30, 1, 7, 16, NULL, 101, 't-16', 'running', 'none', ?1, 'codex', '', ?2, ?3, ?4, ?5, ?3, 'redwhisk', '', 1, 2, 1, NULL, 0)",
            params![dir, mode, ob, wb, wp],
        )
        .expect("sess");
        Self {
            _tmp: tmp,
            repo,
            wt,
            data,
            conn,
            pty: PtySessionManager::new(),
            reg: AgentSessionRegistry::new(),
        }
    }

    pub(super) fn set_owner(&self, owner: &str) {
        self.conn
            .execute(
                "UPDATE agent_sessions SET worktree_owner = ?1 WHERE id = 30",
                params![owner],
            )
            .expect("owner");
    }

    pub(super) fn unlink_session(&self) {
        self.conn
            .execute("DELETE FROM agent_sessions WHERE id = 30", [])
            .expect("unlink");
    }

    pub(super) fn add_mirror_source(&self, close_on_complete: bool) {
        self.conn
            .execute(
                "INSERT INTO project_issue_sources (project_id, tracker_kind, tracker_instance, scope, enabled, writeback_close_on_complete, created_at, updated_at)
                 VALUES (1, 'github', 'github.com', 'acme/rw', 1, ?1, 1, 1)",
                params![i64::from(close_on_complete)],
            )
            .expect("mirror source");
    }

    pub(super) fn link_remote(&self, n: i64) {
        self.link_remote_with(n, "origin", "unstarted", "open");
    }

    pub(super) fn link_remote_with(
        &self,
        n: i64,
        role: &str,
        remote_lifecycle: &str,
        remote_status_raw: &str,
    ) {
        self.conn
            .execute(
                "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, remote_status_raw, sync_status, created_at, updated_at)
                 VALUES (16, 1, 'github', 'github.com', 'acme/rw', ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'synced', 10, 10)",
                params![
                    format!("GH_{n}"),
                    n,
                    format!("GH #{n}"),
                    format!("https://github.com/acme/rw/issues/{n}"),
                    role,
                    remote_lifecycle,
                    remote_status_raw,
                ],
            )
            .expect("link");
    }

    pub(super) fn seed_retry_flow(&self) {
        let err = r#"{"reason":"offline","detail":"GH #402: offline","failedTargets":["GH #402"]}"#;
        self.conn
            .execute(
                "INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, base_branch, workspace_branch, workspace_path, actual_path, failure_reason, updated_at)
                 VALUES (16, 30, 'prompting_remote_close_retry', 0, 'main', 'issue-16', ?1, ?1, ?2, 1)",
                params![self.wt.to_string_lossy().to_string(), err],
            )
            .expect("retry");
    }

    pub(super) fn run_flow(
        &self,
        input: CompleteIssueFlowInput,
        sink: Option<&CompletionProgressSink<'_>>,
    ) -> Result<CompleteIssueFlowResult, crate::types::errors::CommandError> {
        IssueService::new(
            IssueRepository::new(&self.conn),
            ProjectRepository::new(&self.conn),
        )
        .complete_issue_flow_with_option_and_progress(
            input,
            &self.data,
            &self.pty,
            &self.reg,
            None,
            &InMemorySecretStore::new(),
            sink,
        )
    }

    pub(super) fn advance(
        &self,
        target_status: IssueStatus,
        skip_remote_close: bool,
        sink: Option<&CompletionProgressSink<'_>>,
    ) -> Result<IssueRecord, crate::types::errors::CommandError> {
        IssueService::new(
            IssueRepository::new(&self.conn),
            ProjectRepository::new(&self.conn),
        )
        .advance_issue_status_with_secrets_and_progress(
            AdvanceIssueStatusInput {
                project_id: 1,
                issue_id: 16,
                target_status,
                skip_remote_close,
            },
            &InMemorySecretStore::new(),
            sink,
        )
    }
}

pub(super) fn inp(
    dirty: Option<DirtyWorkspaceOption>,
    cleanup: Option<bool>,
    remote: Option<RemoteCloseDecision>,
) -> CompleteIssueFlowInput {
    CompleteIssueFlowInput {
        project_id: 1,
        issue_id: 16,
        dirty_decision: dirty,
        ignore_dirty: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: cleanup,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
        remote_close_decision: remote,
    }
}

pub(super) fn assert_ascii_details(events: &[CompletionProgressEvent]) {
    for ev in events {
        if let Some(detail) = &ev.detail {
            assert!(detail.is_ascii(), "detail must be pure ASCII: {detail}");
        }
    }
}

pub(super) fn git_out(repo: &PathBuf, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout)
        .expect("utf8")
        .trim()
        .to_string()
}

pub(super) fn git(repo: &PathBuf, args: &[&str]) {
    let _ = git_out(repo, args);
}
