use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use rusqlite::{params, Connection};

use super::remote_close::{
    close_remote_links_before_completion_with_resolver as close_links,
    remote_close_failed_command_error, RemoteCloseOutcome,
};
use super::writeback_store::{after_local_completion, after_local_completion_with_options};
use crate::db::{
    issue_link_repository::IssueLinkRecord, issue_outbox_repository::IssueOutboxRepository,
    issue_repository::IssueRepository, migrations::MigrationRunner,
    project_repository::ProjectRepository,
};
use crate::features::issue::github_issue_mirror::{
    with_captured_forge_invocations, with_scripted_forge_output, with_simulated_forge_failure,
    ForgeIssueDraft, ForgeIssueError as ErrKind, RemoteCommentPage, RemoteEventPage, RemoteIssue,
    RemotePostedComment, RemoteTargetState, TrackerCapabilities, TrackerPort,
};
use crate::features::issue::service::IssueService;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::issue_completion::CloseoutAction;

struct FakePort {
    id: String,
    calls: Rc<RefCell<Vec<String>>>,
    err: Option<ErrKind>,
}

impl TrackerPort for FakePort {
    fn capabilities(&self) -> Result<TrackerCapabilities, ErrKind> {
        Ok(TrackerCapabilities {
            can_write: true,
            can_edit_comment: true,
            can_pin_comment: false,
            supports_custom_status: true,
            supports_parent_child: false,
            max_comment_chars: 10_000,
        })
    }
    fn get_issue(&self, _: &str) -> Result<RemoteIssue, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn find_issue_by_token(&self, _: &str) -> Result<Option<RemoteIssue>, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn create_issue_with_token(&self, _: &ForgeIssueDraft) -> Result<RemoteIssue, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn set_state(&self, issue_ref: &str, state: RemoteTargetState) -> Result<(), ErrKind> {
        let ok = if self.id.starts_with("MUL_") {
            matches!(state, RemoteTargetState::Closed { .. })
        } else {
            matches!(state, RemoteTargetState::Closed { reason: Some(ref r) } if r == "completed")
        };
        assert!(ok, "bad state for {}: {state:?}", self.id);
        self.calls
            .borrow_mut()
            .push(format!("{}:{issue_ref}", self.id));
        self.err.clone().map_or(Ok(()), Err)
    }
    fn update_fields(
        &self,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: Option<&str>,
    ) -> Result<RemoteIssue, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn post_comment(
        &self,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn edit_comment(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
    ) -> Result<RemotePostedComment, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn list_comments(
        &self,
        _: &str,
        _: Option<&str>,
        _: u32,
    ) -> Result<RemoteCommentPage, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn list_events(&self, _: &str, _: u32) -> Result<RemoteEventPage, ErrKind> {
        Err(ErrKind::CommandFailed)
    }
}

struct Fx {
    c: Connection,
    pid: i64,
}

impl Fx {
    fn new() -> Self {
        let c = Connection::open_in_memory().expect("db");
        c.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
        MigrationRunner::default().run(&c).expect("migrate");
        c.execute("INSERT INTO projects (name, repo_path, created_at, last_opened_at, issue_writeback_close_on_complete, issue_writeback_comment) VALUES ('App', '/tmp/app', 1, 1, 1, 1)", []).expect("project");
        let pid = c.last_insert_rowid();
        Self { c, pid }
    }
    fn issue(&self, num: i64, status: &str) -> i64 {
        self.c.execute("INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del) VALUES (?1, ?2, 'Issue', 'body', ?3, 'remote', 10, 20, 20, 0)", params![self.pid, num, status]).expect("issue");
        self.c.last_insert_rowid()
    }
    fn link(
        &self,
        iid: i64,
        kind: &str,
        scope: &str,
        id: &str,
        num: Option<i64>,
        key: &str,
        role: &str,
        life: &str,
        raw: &str,
    ) {
        self.c.execute("INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, remote_status_raw, sync_status, created_at, updated_at) VALUES (?1, ?2, ?3, 'github.com', ?4, ?5, ?6, ?7, 'https://github.com/acme/redwhisk/issues/1', ?8, ?9, ?10, 'synced', 10, 10)", params![iid, self.pid, kind, scope, id, num, key, role, life, raw]).expect("link");
    }
    fn gh(&self, iid: i64, scope: &str, num: i64, key: &str, life: &str) {
        let id = format!("GH_{num}");
        let raw = if life == "closed" { "closed" } else { "open" };
        self.link(
            iid,
            "github",
            scope,
            &id,
            Some(num),
            key,
            "origin",
            life,
            raw,
        );
    }
    fn mul(&self, iid: i64, scope: &str, id: &str, key: &str, life: &str, raw: &str) {
        self.link(iid, "multica", scope, id, None, key, "origin", life, raw);
    }
    fn col(&self, sql: &str, id: i64) -> String {
        self.c.query_row(sql, [id], |r| r.get(0)).expect("col")
    }
    fn exec(&self, sql: &str) {
        self.c.execute(sql, [self.pid]).expect("exec");
    }
    fn close(&self, iid: i64, co: Option<CloseoutAction>, r: Res) -> RemoteCloseOutcome {
        close_links(&self.c, self.pid, iid, co, r).expect("close")
    }
    fn lref(&self, iid: i64, id: &str, num: i64) {
        self.c.execute("INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status) VALUES (?1, ?2, 'github', 'github.com', 'acme/redwhisk', ?3, ?4, 'https://github.com/acme/redwhisk/issues/102', 'open', 10, 10, 'synced')", params![iid, self.pid, id, num]).expect("ref");
    }
    fn comment(&self, iid: i64, body: &str) {
        self.c.execute("INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, ?2, 'delivery', 30, 30)", params![iid, body]).expect("comment");
    }
    fn ops(&self, iid: i64) -> Vec<String> {
        IssueOutboxRepository::new(&self.c)
            .list_for_issue(iid)
            .expect("outbox")
            .into_iter()
            .map(|i| i.op)
            .collect()
    }
    fn adv(&self, iid: i64, skip: bool) -> AdvanceIssueStatusInput {
        AdvanceIssueStatusInput {
            project_id: self.pid,
            issue_id: iid,
            target_status: IssueStatus::Completed,
            skip_remote_close: skip,
        }
    }
    fn link_session(&self, iid: i64) {
        self.c.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (1, 'Codex', 'codex', 'codex', 'project', ?1, 'full-auto', 1, '', '', 0)", [self.pid]).expect("profile");
        self.c.execute("INSERT INTO agent_sessions (project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, worktree_owner, log_path, list_inserted_at, last_active_at, started_at, del) VALUES (?1, ?2, 1, 'running', 'none', '/tmp/app', 'codex', '', 'current_branch', 'external', '/tmp/a.log', 1, 1, 1, 0)", params![self.pid, iid]).expect("session");
    }
}

type Res = Box<dyn FnMut(&IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ErrKind>>;
fn mk_res(
    calls: Rc<RefCell<Vec<String>>>,
    errs: HashMap<String, ErrKind>,
    rerr: Option<(&'static str, ErrKind)>,
) -> Res {
    Box::new(move |l| {
        if let Some((t, ref e)) = rerr {
            if l.external_id == t {
                return Err(e.clone());
            }
        }
        Ok(Box::new(FakePort {
            id: l.external_id.clone(),
            calls: calls.clone(),
            err: errs.get(&l.external_id).cloned(),
        }))
    })
}
fn panic_res(_: &IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ErrKind> {
    panic!("unexpected resolve")
}

#[test]
fn switch_off_closeout_pr_and_closed_or_done_links_skip_resolver() {
    let f = Fx::new();
    let iid = f.issue(1, "backlog");
    f.exec("UPDATE projects SET issue_writeback_close_on_complete = 0 WHERE id = ?1");
    f.gh(iid, "acme/redwhisk", 1, "GH #1", "unstarted");
    let no_call = || Box::new(panic_res) as Res;
    let out = f.close(iid, Some(CloseoutAction::MergeToBase), no_call());
    assert_eq!(out, RemoteCloseOutcome::NoTargets);
    f.exec("UPDATE projects SET issue_writeback_close_on_complete = 1 WHERE id = ?1");
    let skipped = f.close(iid, Some(CloseoutAction::OpenPullRequest), no_call());
    assert_eq!(skipped, RemoteCloseOutcome::Skipped);
    let i2 = f.issue(3, "backlog");
    f.gh(i2, "acme/redwhisk", 3, "GH #3", "closed");
    f.mul(i2, "ws/a", "MUL_3", "MUL-3", "done", "done");
    f.mul(i2, "ws/b", "MUL_3B", "MUL-3B", "unstarted", "done");
    f.mul(i2, "ws/c", "MUL_3C", "MUL-3C", "done", "todo");
    let done = f.close(i2, Some(CloseoutAction::MergeToBase), no_call());
    assert_eq!(done, RemoteCloseOutcome::NoTargets);
}

#[test]
fn partial_failure_closes_remaining_links_and_retry_skips_closed_link() {
    let f = Fx::new();
    let iid = f.issue(102, "backlog");
    f.lref(iid, "GH_102", 102);
    f.gh(iid, "acme/a", 101, "GH #101", "unstarted");
    f.gh(iid, "acme/redwhisk", 102, "", "unstarted");
    f.gh(iid, "acme/c", 103, "", "unstarted");
    f.mul(iid, "ws/p", "MUL_104", "", "unstarted", "todo");
    let calls = Rc::new(RefCell::new(Vec::new()));
    let errs = HashMap::from([
        ("GH_101".into(), ErrKind::Offline),
        ("MUL_104".into(), ErrKind::Unauthenticated),
    ]);
    let res = mk_res(calls.clone(), errs, Some(("GH_103", ErrKind::RateLimited)));
    let RemoteCloseOutcome::Failed(info) = f.close(iid, None, res) else {
        panic!("expected Failed")
    };
    let expected = vec!["GH #101", "#103", "MUL_104"];
    assert_eq!((info.reason.as_str(), calls.borrow().len()), ("offline", 3));
    assert_eq!(info.failed_targets, expected);
    assert_eq!(
        f.col(
            "SELECT remote_state FROM issue_external_refs WHERE issue_id = ?1",
            iid
        ),
        "closed"
    );
    let err = remote_close_failed_command_error(&info);
    assert_eq!(err.code, CommandErrorCode::ForgeUnavailable);
    assert_eq!(err.reason.as_deref(), Some("remoteCloseFailed"));
    let ds = serde_json::to_value(err.details.as_deref().unwrap_or(&[])).expect("json");
    let arr = ds.as_array().expect("arr");
    assert!(arr
        .iter()
        .any(|d| d["@type"] == "RemoteClose" && d["reason"] == "offline"));
    assert!(arr
        .iter()
        .any(|d| d["@type"] == "Cause" && d["message"] == info.detail));
    calls.borrow_mut().clear();
    let retry = f.close(iid, None, mk_res(calls.clone(), HashMap::new(), None));
    assert_eq!(retry, RemoteCloseOutcome::Closed { closed_count: 3 });
    assert!(!calls.borrow().iter().any(|s| s.starts_with("GH_102:")));
}

#[test]
fn canonical_reasons_map_all_forge_error_variants() {
    let cases = [
        (ErrKind::Unauthenticated, "unauthenticated"),
        (ErrKind::Forbidden, "forbidden"),
        (ErrKind::Offline, "offline"),
        (ErrKind::RateLimited, "rate_limited"),
        (ErrKind::CliMissing, "cli_missing"),
        (ErrKind::NotFound, "not_found"),
        (ErrKind::Gone, "gone"),
        (ErrKind::CommandFailed, "unavailable"),
        (ErrKind::Unparseable, "unavailable"),
    ];
    let f = Fx::new();
    for (idx, (err, expected)) in cases.into_iter().enumerate() {
        let num = 200 + idx as i64;
        let iid = f.issue(num, "backlog");
        f.gh(
            iid,
            "acme/redwhisk",
            num,
            &format!("GH #{num}"),
            "unstarted",
        );
        let errs = HashMap::from([(format!("GH_{num}"), err)]);
        let out = f.close(iid, None, mk_res(Rc::new(RefCell::new(vec![])), errs, None));
        assert!(matches!(out, RemoteCloseOutcome::Failed(i) if i.reason == expected));
    }
}

#[test]
fn mirror_link_respects_source_writeback_close_on_complete_switch() {
    let f = Fx::new();
    f.exec("INSERT INTO project_issue_sources (project_id, tracker_kind, tracker_instance, scope, enabled, writeback_close_on_complete, created_at, updated_at) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 1, 0, 1, 1)");
    let iid = f.issue(301, "backlog");
    f.link(
        iid,
        "github",
        "acme/redwhisk",
        "MIR_301",
        Some(301),
        "GH #301",
        "mirror",
        "unstarted",
        "open",
    );
    let calls = Rc::new(RefCell::new(Vec::new()));
    let off = f.close(iid, None, mk_res(calls.clone(), HashMap::new(), None));
    assert_eq!(
        (off, calls.borrow().len()),
        (RemoteCloseOutcome::NoTargets, 0)
    );
    f.exec(
        "UPDATE project_issue_sources SET writeback_close_on_complete = 1 WHERE project_id = ?1",
    );
    let on = f.close(iid, None, mk_res(calls.clone(), HashMap::new(), None));
    assert_eq!(
        (on, calls.borrow().len()),
        (RemoteCloseOutcome::Closed { closed_count: 1 }, 1)
    );
}

#[test]
fn after_local_completion_with_options_false_keeps_only_comment_outbox_and_done_skips_close() {
    let f = Fx::new();
    let iid = f.issue(401, "completed");
    f.gh(iid, "acme/redwhisk", 401, "GH #401", "unstarted");
    f.comment(iid, "Done summary");
    let co = Some(CloseoutAction::MergeToBase);
    after_local_completion_with_options(&f.c, iid, "/tmp/app", None, co, false).expect("ok");
    assert_eq!(f.ops(iid), vec!["post_comment"]);
    let d_id = f.issue(402, "completed");
    f.mul(d_id, "ws/p", "MUL_402", "MUL-402", "done", "done");
    f.comment(d_id, "Multica summary");
    after_local_completion(&f.c, d_id, "/tmp/app", None, co).expect("ok");
    assert_eq!(f.ops(d_id), vec!["post_comment"]);
}

#[test]
fn advance_issue_status_completed_failure_and_skip_remote_close() {
    let f = Fx::new();
    let iid = f.issue(501, "backlog");
    f.lref(iid, "GH_501", 501);
    let svc = IssueService::new(IssueRepository::new(&f.c), ProjectRepository::new(&f.c));
    let (res, _) = with_simulated_forge_failure(ErrKind::Offline, || {
        svc.advance_issue_status(f.adv(iid, false))
    });
    let err = res.expect_err("must fail");
    assert_eq!(err.code, CommandErrorCode::ForgeUnavailable);
    assert_eq!(err.reason.as_deref(), Some("remoteCloseFailed"));
    assert_eq!(
        f.col("SELECT status FROM issues WHERE id = ?1", iid),
        "backlog"
    );
    assert!(f.ops(iid).is_empty());
    let skip_id = f.issue(502, "backlog");
    f.lref(skip_id, "GH_502", 502);
    f.comment(skip_id, "Shipped");
    let (ok, inv) =
        with_captured_forge_invocations(|| svc.advance_issue_status(f.adv(skip_id, true)));
    assert_eq!(ok.expect("ok").status, IssueStatus::Completed);
    assert!(inv.is_empty());
    assert_eq!(f.ops(skip_id), vec!["post_comment"]);
}

#[test]
fn linked_session_with_open_remote_link_rejects_completed_without_forge_call() {
    let f = Fx::new();
    let iid = f.issue(601, "running");
    f.link_session(iid);
    f.gh(iid, "acme/redwhisk", 601, "GH #601", "unstarted");
    let svc = IssueService::new(IssueRepository::new(&f.c), ProjectRepository::new(&f.c));
    let (res, inv) =
        with_captured_forge_invocations(|| svc.advance_issue_status(f.adv(iid, false)));
    let err = res.expect_err("linked session must reject direct completion");
    assert_eq!(err.code, CommandErrorCode::IssueValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("mustUseCompletionFlow"));
    assert!(inv.is_empty());
}

#[test]
fn advance_issue_status_completed_closes_remote_and_enqueues_comment_only() {
    let f = Fx::new();
    let iid = f.issue(701, "backlog");
    f.lref(iid, "GH_701", 701);
    f.gh(iid, "acme/redwhisk", 701, "GH #701", "unstarted");
    f.comment(iid, "Shipped summary");
    let svc = IssueService::new(IssueRepository::new(&f.c), ProjectRepository::new(&f.c));
    let (res, inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        svc.advance_issue_status(f.adv(iid, false))
    });
    assert_eq!(res.expect("ok").status, IssueStatus::Completed);
    assert_eq!(inv.len(), 1);
    assert_eq!(
        f.col(
            "SELECT remote_lifecycle FROM issue_links WHERE issue_id = ?1",
            iid
        ),
        "closed"
    );
    assert_eq!(
        f.col(
            "SELECT remote_state FROM issue_external_refs WHERE issue_id = ?1",
            iid
        ),
        "closed"
    );
    assert_eq!(f.ops(iid), vec!["post_comment"]);
}
