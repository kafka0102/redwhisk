//! `PromptingRemoteCloseRetry` worktree 对账标记与空快照守卫隔离测试。

use std::{fs, path::*, process::Command};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::state_machine::*;
use crate::agent::{
    pty_session_manager::PtySessionManager, session_registry::AgentSessionRegistry,
};
use crate::db::{
    issue_repository::IssueRepository, migrations::MigrationRunner,
    project_repository::ProjectRepository,
};
use crate::features::issue::github_issue_mirror::{
    with_scripted_forge_output, with_simulated_forge_failure, ForgeIssueError,
};
use crate::features::issue::service::IssueService;
use crate::git::{operation_state::GitOperationState, status::GitSnapshot};
use crate::types::{
    agent_session::*, completion_attempt::*, issue::IssueStatus, issue_completion::*, project::*,
};

#[test]
fn external_worktree_keep_on_disk_retry_does_not_mark_cleaned() {
    let fx = GuardFx::new("external");
    fx.external_first_round(201, false);
    assert!(fx.wt.exists(), "kept external worktree must stay on disk");
    let cleanup: Option<i64> = fx
        .conn
        .query_row(
            "SELECT worktree_cleanup_decision FROM issue_completion_flows WHERE issue_id = 16",
            [],
            |r| r.get(0),
        )
        .expect("cleanup decision");
    assert_eq!(cleanup, Some(0));
    fx.retry_complete();
    assert!(fx.wt.exists(), "kept external worktree must still exist");
    let wt_status = fx.q("SELECT status FROM managed_worktrees WHERE issue_id = 16");
    assert_ne!(wt_status, "cleaned");
    assert_eq!(wt_status, "released");
}

#[test]
fn external_worktree_cleaned_in_first_round_retry_marks_cleaned() {
    let fx = GuardFx::new("external");
    fx.external_first_round(202, true);
    assert!(!fx.wt.exists(), "external worktree should be deleted");
    assert_eq!(
        fx.q("SELECT status FROM managed_worktrees WHERE issue_id = 16"),
        "active"
    );
    fx.retry_complete();
    assert_eq!(
        fx.q("SELECT status FROM managed_worktrees WHERE issue_id = 16"),
        "cleaned"
    );
}

#[test]
fn retry_with_missing_worktree_records_empty_snapshot_not_dirty_main_repo() {
    let fx = GuardFx::new("redwhisk");
    fs::remove_dir_all(&fx.wt).expect("rm wt");
    fs::write(fx.repo.join("base.txt"), "dirty main repo\n").expect("dirty tracked");
    fs::write(fx.repo.join("untracked.txt"), "dirty untracked\n").expect("untracked");
    fx.link_remote(203);
    fx.seed_retry_flow();
    fx.retry_complete();
    let (head_after, changed_files_json): (String, String) = fx
        .conn
        .query_row(
            "SELECT head_after, changed_files_json FROM completion_attempts WHERE issue_id = 16 ORDER BY id DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("attempt");
    assert_eq!(head_after, "");
    assert_eq!(changed_files_json, "[]");
}

#[test]
fn retry_reconciled_flag_requires_missing_workspace_and_not_keep_decision() {
    let base_world = CompletionWorld {
        issue_status: IssueStatus::Review,
        workspace_mode: WorkspaceMode::Worktree,
        workspace_missing: true,
        owner: WorktreeOwner::External,
        target_branch: Some("main".into()),
        current_branch: Some("issue-16".into()),
        branch_mismatch: true,
        forge_known: true,
        worktree_has_no_new_commits: false,
        actual_path: "/wt".into(),
        drifted: false,
        session_closed_out: false,
        missing_worktree_error: None,
        snapshot: GitSnapshot {
            head: String::new(),
            status_porcelain: String::new(),
            changed_files: vec![],
            operation_state: GitOperationState::None,
            is_clean: true,
        },
        attempt_option: CompletionAttemptOption::CompleteManual,
        confirm_completion_action: false,
        saved_closeout_action: CloseoutAction::MergeToBase,
        saved_pr_target: ProjectPrTarget::IssueBase,
        repo_default_branch: Some("main".into()),
        saved_closeout_draft: false,
    };
    let mut state = CompletionState::detecting();
    state.phase = IssueCompletionPhase::PromptingRemoteCloseRetry;

    let cases = [
        (false, None, false),
        (false, Some(true), false),
        (false, Some(false), false),
        (true, Some(false), false),
        (true, None, true),
        (true, Some(true), true),
    ];
    for (workspace_missing, cleanup_decision, expected) in cases {
        let mut world = base_world.clone();
        world.workspace_missing = workspace_missing;
        state.worktree_cleanup_decision = cleanup_decision;
        let t = advance(
            &state,
            &world,
            CompletionEvent::RemoteCloseDecided { retry: true },
        )
        .expect("advance");
        assert!(
            matches!(
                t.effects.as_slice(),
                [Effect::CommitCompletion {
                    worktree_already_reconciled,
                    ..
                }] if *worktree_already_reconciled == expected
            ),
            "missing={workspace_missing}, cleanup={cleanup_decision:?}, expected={expected}"
        );
    }
}

struct GuardFx {
    _tmp: TempDir,
    repo: PathBuf,
    wt: PathBuf,
    data: PathBuf,
    branch: String,
    conn: Connection,
    pty: PtySessionManager,
    reg: AgentSessionRegistry,
}

impl GuardFx {
    fn new(owner: &str) -> Self {
        let tmp = tempdir().expect("tmp");
        let (repo, wt, data) = (
            tmp.path().join("repo"),
            tmp.path().join("worktrees/issue-16"),
            tmp.path().join("data"),
        );
        fs::create_dir_all(&repo).expect("repo");
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.email", "redwhisk@example.test"]);
        git(&repo, &["config", "user.name", "RedWhisk Test"]);
        fs::write(repo.join("base.txt"), "base\n").expect("base");
        git(&repo, &["add", "base.txt"]);
        git(&repo, &["commit", "-m", "initial"]);
        let branch = git_out(&repo, &["branch", "--show-current"]);
        let wt_s = wt.to_string_lossy().to_string();
        git(
            &repo,
            &["worktree", "add", "-b", "issue-16", &wt_s, &branch],
        );
        fs::write(wt.join("base.txt"), "issue change\n").expect("change");
        git(&wt, &["add", "base.txt"]);
        git(&wt, &["commit", "-m", "issue change"]);
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
        MigrationRunner::default().run(&conn).expect("migrate");
        conn.execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_writeback_close_on_complete, issue_writeback_comment) VALUES (1, 'RedWhisk', ?1, 1, 1, 1, 1)", params![repo.to_string_lossy().to_string()]).expect("project");
        conn.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)", []).expect("profile");
        conn.execute("INSERT INTO issues (id, project_id, number, title, description, status, label_ids, source, created_at, updated_at, del) VALUES (16, 1, 4, 'Issue 16', 'body', 'review', '[]', 'remote', 1, 1, 0)", []).expect("issue");
        conn.execute("INSERT INTO agent_sessions (id, project_id, number, issue_id, title, agent_profile_id, provider_session_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch, worktree_owner, log_path, list_inserted_at, last_active_at, started_at, closed_at, del) VALUES (30, 1, 7, 16, NULL, 101, 'thread-16', 'running', 'none', ?1, 'codex', '', 'worktree', ?2, 'issue-16', ?1, ?2, ?3, '', 1, 2, 1, NULL, 0)", params![wt_s, branch, owner]).expect("session");
        conn.execute("INSERT INTO managed_worktrees (id, project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at) VALUES (1, 1, 16, ?1, 'issue-16', ?2, ?3, 1, 'active', 1, 1)", params![wt_s, branch, owner]).expect("wt");
        conn.execute("INSERT INTO worktree_session_refs (worktree_id, session_id, created_at) VALUES (1, 30, 1)", []).expect("ref");
        Self {
            _tmp: tmp,
            repo,
            wt,
            data,
            branch,
            conn,
            pty: PtySessionManager::new(),
            reg: AgentSessionRegistry::new(),
        }
    }
    fn external_first_round(&self, n: i64, cleanup: bool) {
        self.link_remote(n);
        let mut first_in = inp(None);
        first_in.worktree_cleanup_decision = Some(cleanup);
        let (first, _) =
            with_simulated_forge_failure(ForgeIssueError::Offline, || self.run(first_in));
        assert_eq!(
            first.expect("first").action,
            CompleteIssueFlowAction::PromptRemoteCloseRetry
        );
    }
    fn retry_complete(&self) {
        let (res, inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
            self.run(inp(Some(RemoteCloseDecision::Retry)))
        });
        assert_eq!(
            res.expect("retry ok").action,
            CompleteIssueFlowAction::Completed
        );
        assert_eq!(inv.len(), 1);
    }
    fn run(
        &self,
        input: CompleteIssueFlowInput,
    ) -> Result<CompleteIssueFlowResult, crate::types::errors::CommandError> {
        IssueService::new(
            IssueRepository::new(&self.conn),
            ProjectRepository::new(&self.conn),
        )
        .complete_issue_flow(input, &self.data, &self.pty, &self.reg)
    }
    fn link_remote(&self, n: i64) {
        let (id, key, url) = (
            format!("GH_{n}"),
            format!("GH #{n}"),
            format!("https://github.com/acme/redwhisk/issues/{n}"),
        );
        self.conn.execute("INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, remote_status_raw, sync_status, created_at, updated_at) VALUES (16, 1, 'github', 'github.com', 'acme/redwhisk', ?1, ?2, ?3, ?4, 'origin', 'unstarted', 'open', 'synced', 10, 10)", params![id, n, key, url]).expect("link");
        self.conn.execute("INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status) VALUES (16, 1, 'github', 'github.com', 'acme/redwhisk', ?1, ?2, ?3, 'open', 10, 10, 'synced')", params![id, n, url]).expect("extref");
    }
    fn seed_retry_flow(&self) {
        let err = serde_json::json!({"reason":"offline","detail":"GH #203: offline","failedTargets":["GH #203"]}).to_string();
        self.conn.execute("INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, base_branch, workspace_branch, workspace_path, actual_path, failure_reason, updated_at) VALUES (16, 30, 'prompting_remote_close_retry', 0, ?1, 'issue-16', ?2, ?2, ?3, 1)", params![self.branch, self.wt.to_string_lossy().to_string(), err]).expect("retry flow");
    }
    fn q(&self, sql: &str) -> String {
        self.conn.query_row(sql, [], |r| r.get(0)).expect("q")
    }
}

fn inp(remote_close_decision: Option<RemoteCloseDecision>) -> CompleteIssueFlowInput {
    CompleteIssueFlowInput {
        project_id: 1,
        issue_id: 16,
        dirty_decision: None,
        ignore_dirty: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
        remote_close_decision,
    }
}

fn git(repo: &Path, args: &[&str]) {
    let _ = git_out(repo, args);
}
fn git_out(repo: &Path, args: &[&str]) -> String {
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
