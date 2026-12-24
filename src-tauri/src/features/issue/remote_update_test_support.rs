use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError as ErrKind, RemoteCommentPage, RemoteEventPage, RemoteIssue,
    RemoteIssueState, RemotePostedComment, RemoteTargetState, TrackerCapabilities, TrackerPort,
};
use super::service::IssueService;
use crate::db::{
    issue_link_repository::IssueLinkRecord, issue_repository::IssueRepository,
    migrations::MigrationRunner, project_repository::ProjectRepository,
};
use crate::types::errors::CommandError;
use crate::types::issue::UpdateIssueInput;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct UpdateCall {
    pub(super) issue_ref: String,
    pub(super) title: Option<String>,
    pub(super) body: Option<String>,
    pub(super) expected_rev: Option<String>,
}

struct FakePort {
    id: String,
    calls: Rc<RefCell<Vec<UpdateCall>>>,
    updated_at: i64,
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
    fn set_state(&self, _: &str, _: RemoteTargetState) -> Result<(), ErrKind> {
        Err(ErrKind::CommandFailed)
    }
    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ErrKind> {
        self.calls.borrow_mut().push(UpdateCall {
            issue_ref: issue_ref.into(),
            title: title.map(Into::into),
            body: body.map(Into::into),
            expected_rev: expected_rev.map(Into::into),
        });
        if let Some(err) = self.err.clone() {
            return Err(err);
        }
        Ok(RemoteIssue {
            external_id: self.id.clone(),
            number: 1,
            url: "https://github.com/acme/redwhisk/issues/1".into(),
            title: title.expect("title").into(),
            body: body.expect("body").into(),
            state: RemoteIssueState::Open,
            is_pull_request: false,
            author_login: None,
            assignees: Vec::new(),
            remote_assignee: None,
            labels: Vec::new(),
            created_at: 10,
            updated_at: self.updated_at,
        })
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

pub(super) struct Fx {
    pub(super) c: Connection,
    pub(super) pid: i64,
    pub(super) other_pid: i64,
}

impl Fx {
    pub(super) fn new() -> Self {
        let c = Connection::open_in_memory().expect("db");
        c.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
        MigrationRunner::default().run(&c).expect("migrate");
        c.execute("INSERT INTO projects (name, repo_path, created_at, last_opened_at) VALUES ('App', '/tmp/app', 1, 1)", []).expect("p1");
        let pid = c.last_insert_rowid();
        c.execute("INSERT INTO projects (name, repo_path, created_at, last_opened_at) VALUES ('Other', '/tmp/other', 1, 1)", []).expect("p2");
        let other_pid = c.last_insert_rowid();
        Self { c, pid, other_pid }
    }
    pub(super) fn svc(&self) -> IssueService<'_> {
        IssueService::new(
            IssueRepository::new(&self.c),
            ProjectRepository::new(&self.c),
        )
    }
    pub(super) fn issue(&self, num: i64, title: &str, desc: &str) -> i64 {
        self.c.execute("INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del) VALUES (?1, ?2, ?3, ?4, 'backlog', 'remote', 10, 20, 20, 0)", params![self.pid, num, title, desc]).expect("issue");
        self.c.last_insert_rowid()
    }
    pub(super) fn label(&self, name: &str) -> i64 {
        self.c.execute("INSERT INTO project_labels (name, scope, project_id, color) VALUES (?1, 'project', ?2, '#22c55e')", params![name, self.pid]).expect("label");
        self.c.last_insert_rowid()
    }
    #[allow(clippy::too_many_arguments)]
    pub(super) fn link(
        &self,
        iid: i64,
        kind: &str,
        id: &str,
        num: Option<i64>,
        key: &str,
        role: &str,
        status: &str,
        token: Option<&str>,
        rev: Option<&str>,
        err: Option<&str>,
    ) -> i64 {
        let host = if kind == "gitlab" {
            "gitlab.com"
        } else {
            "github.com"
        };
        let scope = format!("acme/r{}", id.trim());
        let url = format!("https://{host}/{scope}/issues/1");
        self.c.execute("INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, remote_status_raw, sync_status, client_token, remote_revision, remote_updated_at, synced_at, last_error, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'unstarted', 'open', ?11, ?12, ?13, 100, 100, ?14, 10, 10)", params![iid, self.pid, kind, host, scope, id, num, key, url, role, status, token, rev, err]).expect("link");
        self.c.last_insert_rowid()
    }
    pub(super) fn gh(&self, iid: i64, num: i64, status: &str) -> i64 {
        self.link(
            iid,
            "github",
            &format!("GH_{num}"),
            Some(num),
            &format!("GH #{num}"),
            "origin",
            status,
            None,
            None,
            None,
        )
    }
    pub(super) fn gl(&self, iid: i64, num: i64, status: &str) -> i64 {
        self.link(
            iid,
            "gitlab",
            &format!("GL_{num}"),
            Some(num),
            &format!("GL #{num}"),
            "published",
            status,
            None,
            None,
            None,
        )
    }
    pub(super) fn lref(&self, iid: i64, id: &str, num: i64) {
        self.c.execute("INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status) VALUES (?1, ?2, 'github', 'github.com', 'acme/repo', ?3, ?4, 'https://github.com/acme/repo/issues/102', 'open', 100, 100, 'synced')", params![iid, self.pid, id, num]).expect("ref");
    }
    pub(super) fn input(
        &self,
        iid: i64,
        title: &str,
        desc: &str,
        label_ids: Vec<i64>,
        skip: bool,
    ) -> UpdateIssueInput {
        UpdateIssueInput {
            project_id: self.pid,
            issue_id: iid,
            title: title.into(),
            description: desc.into(),
            attachments: vec![],
            label_ids,
            skip_remote_sync: skip,
        }
    }
    pub(super) fn link_row(&self, lid: i64) -> (Option<String>, i64, i64, i64, Option<String>) {
        self.c.query_row("SELECT remote_revision, remote_updated_at, synced_at, updated_at, last_error FROM issue_links WHERE id = ?1", [lid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).expect("row")
    }
    pub(super) fn legacy_updated_at(&self, iid: i64) -> Option<i64> {
        self.c
            .query_row(
                "SELECT remote_updated_at FROM issue_external_refs WHERE issue_id = ?1",
                [iid],
                |r| r.get(0),
            )
            .optional()
            .expect("legacy")
    }
}

pub(super) type Res = Box<dyn FnMut(&IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ErrKind>>;
pub(super) fn mk_res(
    calls: Rc<RefCell<Vec<UpdateCall>>>,
    updated_at: i64,
    errs: HashMap<String, ErrKind>,
    resolve_errs: HashMap<String, ErrKind>,
) -> Res {
    Box::new(move |l| {
        if let Some(e) = resolve_errs.get(&l.external_id) {
            return Err(e.clone());
        }
        Ok(Box::new(FakePort {
            id: l.external_id.clone(),
            calls: calls.clone(),
            updated_at,
            err: errs.get(&l.external_id).cloned(),
        }))
    })
}
pub(super) fn panic_res(_: &IssueLinkRecord) -> Result<Box<dyn TrackerPort>, ErrKind> {
    panic!("unexpected remote resolve")
}
pub(super) fn detail_of(err: &CommandError, kind: &str) -> Value {
    let arr: Value = serde_json::to_value(err.details.as_deref().expect("details")).expect("json");
    arr.as_array()
        .expect("arr")
        .iter()
        .find(|d| d["@type"] == kind)
        .cloned()
        .expect("detail")
}
