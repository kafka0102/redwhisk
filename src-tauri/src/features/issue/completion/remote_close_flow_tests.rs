//! 带 Session `complete_issue_flow` 同步关远端与 `PromptingRemoteCloseRetry` 续接测试。

use std::{fs, path::*, process::Command};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::{flow::derive_completion_event, state_machine::*};
use crate::agent::{
    pty_session_manager::PtySessionManager, session_registry::AgentSessionRegistry,
};
use crate::db::{
    issue_outbox_repository::IssueOutboxRepository, issue_repository::IssueRepository,
    migrations::MigrationRunner, project_repository::ProjectRepository,
};
use crate::features::issue::github_issue_mirror::{
    with_captured_forge_invocations, with_scripted_forge_output, with_simulated_forge_failure,
    ForgeIssueError,
};
use crate::features::issue::service::IssueService;
use crate::git::{command::with_interactive_path, operation_state::*, status::GitSnapshot};
use crate::types::{
    agent_session::*, completion_attempt::*, issue::IssueStatus, issue_completion::*, project::*,
};

const PR_URL: &str = "https://github.com/acme/redwhisk/pull/587";

#[test]
fn merge_to_base_remote_failure_prompts_then_retries_to_completion_after_worktree_deleted() {
    let fx = FlowFx::new(true);
    fx.link_remote(101);
    fx.comment("Shipped summary");
    let (first, _) = with_simulated_forge_failure(ForgeIssueError::Offline, || fx.run(inp(None)));
    let first = first.expect("first");
    assert_eq!(
        first.action,
        CompleteIssueFlowAction::PromptRemoteCloseRetry
    );
    assert_eq!(first.issue.status, IssueStatus::Review);
    let err = first.remote_close_error.expect("err");
    assert_eq!(err.reason, "offline");
    assert!(!err.detail.is_empty());
    assert_eq!(err.failed_targets, vec!["GH #101"]);
    assert!(!fx.wt.exists(), "worktree should already be cleaned");
    let merged_head = git_out(&fx.repo, &["rev-parse", "HEAD"]);
    assert!(fs::read_to_string(fx.repo.join("base.txt"))
        .expect("base")
        .contains("issue change"));
    assert_eq!(
        (
            fx.q("SELECT phase FROM issue_completion_flows WHERE issue_id = 16")
                .as_str(),
            fx.summary().1.as_str()
        ),
        ("prompting_remote_close_retry", "active")
    );
    let saved: RemoteCloseErrorInfo = serde_json::from_str(
        &fx.q("SELECT failure_reason FROM issue_completion_flows WHERE issue_id = 16"),
    )
    .expect("json");
    assert_eq!(saved, err);

    let (second, _) = with_simulated_forge_failure(ForgeIssueError::RateLimited, || {
        fx.run(inp(Some(RemoteCloseDecision::Retry)))
    });
    let second = second.expect("second");
    assert_eq!(
        second.action,
        CompleteIssueFlowAction::PromptRemoteCloseRetry
    );
    assert_eq!(
        second.remote_close_error.expect("err").reason,
        "rate_limited"
    );
    assert_eq!(fx.q("SELECT status FROM issues WHERE id = 16"), "review");
    assert_eq!(git_out(&fx.repo, &["rev-parse", "HEAD"]), merged_head);

    let (third, inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.run(inp(Some(RemoteCloseDecision::Retry)))
    });
    let third = third.expect("third");
    assert_eq!(third.action, CompleteIssueFlowAction::Completed);
    assert_eq!(third.issue.status, IssueStatus::Completed);
    assert!(third.remote_close_error.is_none());
    assert_eq!(inv.len(), 1);
    assert_eq!(fx.summary(), ("completed".into(), "cleaned".into(), 0));
    assert_eq!(fx.ops(), vec!["post_comment"]);
    assert_eq!(
        fx.q("SELECT remote_lifecycle FROM issue_links WHERE issue_id = 16"),
        "closed"
    );
    assert_eq!(
        fx.q("SELECT remote_state FROM issue_external_refs WHERE issue_id = 16"),
        "closed"
    );
}

#[test]
fn retry_with_missing_unmerged_worktree_is_not_blocked_and_does_not_merge() {
    let fx = FlowFx::new(true);
    let initial_head = git_out(&fx.repo, &["rev-parse", "HEAD"]);
    fs::remove_dir_all(&fx.wt).expect("rm wt");
    fx.link_remote(102);
    fx.seed_retry_flow();
    let (res, inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.run(inp(Some(RemoteCloseDecision::Retry)))
    });
    assert_eq!(
        res.expect("retry ok").action,
        CompleteIssueFlowAction::Completed
    );
    assert_eq!(inv.len(), 1);
    assert_eq!(git_out(&fx.repo, &["rev-parse", "HEAD"]), initial_head);
    assert_eq!(fx.summary().1, "cleaned");
    assert_eq!(fx.summary().2, 0);
}

#[test]
fn skip_decision_completes_without_forge_call_and_keeps_comment_outbox_only() {
    let fx = FlowFx::new(true);
    fs::remove_dir_all(&fx.wt).expect("rm wt");
    fx.link_remote(103);
    fx.comment("Keep summary");
    fx.seed_retry_flow();
    let (res, inv) =
        with_captured_forge_invocations(|| fx.run(inp(Some(RemoteCloseDecision::Skip))));
    assert_eq!(
        res.expect("skip ok").action,
        CompleteIssueFlowAction::Completed
    );
    assert!(inv.is_empty());
    assert_eq!(fx.summary(), ("completed".into(), "cleaned".into(), 0));
    assert_eq!(fx.ops(), vec!["post_comment"]);
}

#[test]
fn resume_retry_flow_with_none_or_cancel_defaults_to_retry() {
    let fx = FlowFx::new(true);
    fs::remove_dir_all(&fx.wt).expect("rm wt");
    fx.link_remote(104);
    fx.seed_retry_flow();
    let mut input = inp(None);
    input.dirty_decision = Some(DirtyWorkspaceOption::Cancel);
    let (res, inv) = with_scripted_forge_output(vec![Ok(String::new())], || fx.run(input));
    assert_eq!(
        res.expect("none ok").action,
        CompleteIssueFlowAction::Completed
    );
    assert_eq!(inv.len(), 1);
    assert_eq!(
        fx.q("SELECT remote_lifecycle FROM issue_links WHERE issue_id = 16"),
        "closed"
    );
    assert_eq!(fx.summary().2, 0);
}

#[test]
fn open_pull_request_and_switch_off_skip_sync_remote_close() {
    let fx = FlowFx::new(true);
    git(
        &fx.repo,
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/acme/redwhisk.git",
        ],
    );
    let bin = create_fake_pr_bin(fx.tmp.path());
    fx.link_remote(105);
    fx.comment("PR summary");
    fx.conn.execute("INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, base_branch, workspace_branch, workspace_path, actual_path, updated_at) VALUES (16, 30, 'prompting_closeout_action', 0, ?1, 'issue-16', ?2, ?2, 1)", params![fx.branch, fx.wt.to_string_lossy().to_string()]).expect("flow");
    let mut pr_in = inp(None);
    pr_in.closeout_action = Some(CloseoutAction::OpenPullRequest);
    pr_in.closeout_base = Some(fx.branch.clone());
    pr_in.closeout_draft = Some(false);
    let (pr_res, pr_inv) = with_interactive_path(Some(prepend_path(bin)), || {
        with_captured_forge_invocations(|| fx.run(pr_in))
    });
    assert_eq!(
        pr_res.expect("pr ok").action,
        CompleteIssueFlowAction::Completed
    );
    assert!(pr_inv.is_empty());
    assert_eq!(fx.ops(), vec!["post_comment"]);

    let off = FlowFx::new(false);
    off.link_remote(106);
    off.comment("Switch off summary");
    let (off_res, off_inv) = with_captured_forge_invocations(|| off.run(inp(None)));
    assert_eq!(
        off_res.expect("off ok").action,
        CompleteIssueFlowAction::Completed
    );
    assert!(off_inv.is_empty());
    assert_eq!(off.ops(), vec!["post_comment"]);
}

#[test]
fn state_machine_sets_remote_close_mode_and_reconciled_flag() {
    let world = CompletionWorld {
        issue_status: IssueStatus::Review,
        workspace_mode: WorkspaceMode::Worktree,
        workspace_missing: true,
        owner: WorktreeOwner::Redwhisk,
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
            head: "abc".into(),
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
    let (mut pr_state, mut pr_world) = (CompletionState::detecting(), world.clone());
    pr_state.phase = IssueCompletionPhase::PromptingCloseoutAction;
    pr_world.workspace_missing = false;
    let pr_t = advance(
        &pr_state,
        &pr_world,
        CompletionEvent::CloseoutDecided {
            action: CloseoutAction::OpenPullRequest,
            base: "main".into(),
            draft: false,
        },
    )
    .expect("pr");
    let q_mode = pr_t.effects.get(1);
    assert!(matches!(
        q_mode,
        Some(Effect::CommitCompletion {
            remote_close_mode: RemoteCloseMode::Skip,
            worktree_already_reconciled: false,
            ..
        })
    ));

    let mut retry_state = CompletionState::detecting();
    retry_state.phase = IssueCompletionPhase::PromptingRemoteCloseRetry;
    assert_eq!(
        derive_completion_event(&inp(Some(RemoteCloseDecision::Skip)), &retry_state),
        CompletionEvent::RemoteCloseDecided { retry: false }
    );
    assert_eq!(
        derive_completion_event(&inp(None), &retry_state),
        CompletionEvent::RemoteCloseDecided { retry: true }
    );
    let r_t = advance(
        &retry_state,
        &world,
        CompletionEvent::RemoteCloseDecided { retry: true },
    )
    .expect("retry");
    assert!(matches!(
        r_t.effects.as_slice(),
        [Effect::CommitCompletion {
            remote_close_mode: RemoteCloseMode::Attempt,
            worktree_already_reconciled: true,
            ..
        }]
    ));
}

struct FlowFx {
    tmp: TempDir,
    repo: PathBuf,
    wt: PathBuf,
    data: PathBuf,
    branch: String,
    conn: Connection,
    pty: PtySessionManager,
    reg: AgentSessionRegistry,
}

impl FlowFx {
    fn new(close_on_complete: bool) -> Self {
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
        conn.execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_writeback_close_on_complete, issue_writeback_comment) VALUES (1, 'RedWhisk', ?1, 1, 1, ?2, 1)", params![repo.to_string_lossy().to_string(), i64::from(close_on_complete)]).expect("project");
        conn.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)", []).expect("profile");
        conn.execute("INSERT INTO issues (id, project_id, number, title, description, status, label_ids, source, created_at, updated_at, del) VALUES (16, 1, 4, 'Issue 16', 'body', 'review', '[]', 'remote', 1, 1, 0)", []).expect("issue");
        conn.execute("INSERT INTO agent_sessions (id, project_id, number, issue_id, title, agent_profile_id, provider_session_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch, worktree_owner, log_path, list_inserted_at, last_active_at, started_at, closed_at, del) VALUES (30, 1, 7, 16, NULL, 101, 'thread-16', 'running', 'none', ?1, 'codex', '', 'worktree', ?2, 'issue-16', ?1, ?2, 'redwhisk', '', 1, 2, 1, NULL, 0)", params![wt_s, branch]).expect("session");
        conn.execute("INSERT INTO managed_worktrees (id, project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at) VALUES (1, 1, 16, ?1, 'issue-16', ?2, 'redwhisk', 1, 'active', 1, 1)", params![wt_s, branch]).expect("wt");
        conn.execute("INSERT INTO worktree_session_refs (worktree_id, session_id, created_at) VALUES (1, 30, 1)", []).expect("ref");
        Self {
            tmp,
            repo,
            wt,
            data,
            branch,
            conn,
            pty: PtySessionManager::new(),
            reg: AgentSessionRegistry::new(),
        }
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
    fn comment(&self, body: &str) {
        self.conn.execute("INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (16, ?1, 'delivery', 30, 30)", params![body]).expect("comment");
    }
    fn seed_retry_flow(&self) {
        let err = serde_json::json!({"reason":"offline","detail":"GH #102: offline","failedTargets":["GH #102"]}).to_string();
        self.conn.execute("INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, base_branch, workspace_branch, workspace_path, actual_path, failure_reason, updated_at) VALUES (16, 30, 'prompting_remote_close_retry', 0, ?1, 'issue-16', ?2, ?2, ?3, 1)", params![self.branch, self.wt.to_string_lossy().to_string(), err]).expect("retry flow");
    }
    fn q(&self, sql: &str) -> String {
        self.conn.query_row(sql, [], |r| r.get(0)).expect("q")
    }
    fn summary(&self) -> (String, String, i64) {
        let flows = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM issue_completion_flows WHERE issue_id = 16",
                [],
                |r| r.get(0),
            )
            .expect("flows");
        (
            self.q("SELECT status FROM issues WHERE id = 16"),
            self.q("SELECT status FROM managed_worktrees WHERE issue_id = 16"),
            flows,
        )
    }
    fn ops(&self) -> Vec<String> {
        IssueOutboxRepository::new(&self.conn)
            .list_for_issue(16)
            .expect("outbox")
            .into_iter()
            .map(|i| i.op)
            .collect()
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

fn create_fake_pr_bin(root: &Path) -> PathBuf {
    let bin = root.join("bin");
    fs::create_dir_all(&bin).expect("bin");
    write_exec(
        &bin.join("git"),
        "#!/bin/sh\n[ \"$1\" = push ] && exit 0\nexec /usr/bin/git \"$@\"\n",
    );
    write_exec(
        &bin.join("gh"),
        &format!("#!/bin/sh\n[ \"$1\" = pr ] && [ \"$2\" = create ] && {{ echo {PR_URL}; exit 0; }}\n[ \"$1\" = pr ] && [ \"$2\" = list ] && {{ echo '[]'; exit 0; }}\nexit 1\n"),
    );
    bin
}

fn prepend_path(bin: PathBuf) -> std::ffi::OsString {
    let existing = std::env::var_os("PATH").unwrap_or_default();
    let dirs = std::iter::once(bin).chain(std::env::split_paths(&existing));
    std::env::join_paths(dirs).expect("path")
}

fn write_exec(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, body).expect("write");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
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
