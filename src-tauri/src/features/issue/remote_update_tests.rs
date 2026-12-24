use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::rc::Rc;

use rusqlite::params;
use serde_json::json;

use super::github_issue_mirror::ForgeIssueError as ErrKind;
use super::remote_update::sync_remote_links_before_update_with_resolver as sync_links;
use super::remote_update_test_support::{detail_of, mk_res, panic_res, Fx};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::UpdateIssueInput;

#[test]
fn pure_local_multica_kept_local_unlinked_and_creating_skip_remote() {
    let f = Fx::new();
    let local_id = f.issue(1, "Local", "body");
    f.svc()
        .update_issue_with_remote_resolver(
            f.input(local_id, "Local 2", "b2", vec![], false),
            panic_res,
        )
        .expect("local");
    let iid = f.issue(2, "Filtered", "body");
    f.link(
        iid, "multica", "MUL_2", None, "MUL-2", "origin", "synced", None, None, None,
    );
    f.gh(iid, 2, "kept_local");
    f.gh(iid, 3, "unlinked");
    f.gl(iid, 4, "creating");
    let saved = f
        .svc()
        .update_issue_with_remote_resolver(
            f.input(iid, "Filtered 2", "b2", vec![], false),
            panic_res,
        )
        .expect("filtered");
    assert_eq!(saved.title, "Filtered 2");
}

#[test]
fn github_and_gitlab_single_links_sanitize_append_token_and_refresh_metadata() {
    let f = Fx::new();
    let gh_iid = f.issue(11, "GH old", "old");
    f.lref(gh_iid, "GH_11", 11);
    let gh_lid = f.link(
        gh_iid,
        "github",
        "GH_11",
        Some(11),
        "GH #11",
        "origin",
        "synced",
        Some("rw-tok-gh"),
        Some("prev-gh"),
        Some("stale err"),
    );
    let calls = Rc::new(RefCell::new(Vec::new()));
    let saved = f
        .svc()
        .update_issue_with_remote_resolver(
            f.input(
                gh_iid,
                "GH new",
                "secret api_key=sk-1234567890abcdef",
                vec![],
                false,
            ),
            mk_res(calls.clone(), 9_999, HashMap::new(), HashMap::new()),
        )
        .expect("gh");
    assert_eq!(saved.title, "GH new");
    let rec = &calls.borrow()[0];
    assert_eq!(
        (
            rec.issue_ref.as_str(),
            rec.title.as_deref(),
            rec.expected_rev.as_deref()
        ),
        ("11", Some("GH new"), None)
    );
    let body = rec.body.as_deref().expect("body");
    assert!(
        !body.contains("sk-1234567890abcdef")
            && body.contains("[REDACTED_SECRET]")
            && body.contains("<!-- redwhisk:client_token=rw-tok-gh -->")
    );
    let (rev, rem_upd, synced_at, upd_at, last_err) = f.link_row(gh_lid);
    assert_eq!(
        (rev.as_deref(), rem_upd, upd_at, last_err),
        (Some("9999"), 9_999, synced_at, None)
    );
    assert!(synced_at > 100);
    assert_eq!(f.legacy_updated_at(gh_iid), Some(9_999));

    let gl_iid = f.issue(42, "GL old", "old");
    let gl_lid = f.link(
        gl_iid,
        "gitlab",
        "GL_42",
        Some(42),
        "GL #42",
        "origin",
        "synced",
        None,
        Some("old-rev"),
        Some("prev err"),
    );
    let gl_calls = Rc::new(RefCell::new(Vec::new()));
    f.svc()
        .update_issue_with_remote_resolver(
            f.input(gl_iid, "GL new", "plain body", vec![], false),
            mk_res(gl_calls.clone(), 0, HashMap::new(), HashMap::new()),
        )
        .expect("gl");
    assert_eq!(
        (
            gl_calls.borrow()[0].issue_ref.as_str(),
            gl_calls.borrow()[0].body.as_deref()
        ),
        ("42", Some("plain body"))
    );
    let (gl_rev, gl_rem_upd, gl_synced, gl_upd, gl_err) = f.link_row(gl_lid);
    assert_eq!(
        (gl_rev, gl_rem_upd, gl_upd, gl_err),
        (None, 0, gl_synced, None)
    );
    assert!(gl_synced > 100);
}

#[test]
fn legacy_external_ref_only_backfills_and_syncs_and_multi_links_all_succeed() {
    let f = Fx::new();
    let leg_iid = f.issue(102, "Legacy", "body");
    f.lref(leg_iid, "GH_102", 102);
    let leg_calls = Rc::new(RefCell::new(Vec::new()));
    f.svc()
        .update_issue_with_remote_resolver(
            f.input(leg_iid, "Legacy 2", "body 2", vec![], false),
            mk_res(leg_calls.clone(), 7_777, HashMap::new(), HashMap::new()),
        )
        .expect("legacy");
    assert_eq!(
        (
            leg_calls.borrow().len(),
            leg_calls.borrow()[0].issue_ref.as_str(),
            f.legacy_updated_at(leg_iid)
        ),
        (1, "102", Some(7_777))
    );

    let multi_iid = f.issue(103, "Multi", "body");
    let gh_lid = f.gh(multi_iid, 103, "synced");
    let gl_lid = f.gl(multi_iid, 203, "synced");
    let multi_calls = Rc::new(RefCell::new(Vec::new()));
    f.svc()
        .update_issue_with_remote_resolver(
            f.input(multi_iid, "Multi 2", "body 2", vec![], false),
            mk_res(multi_calls.clone(), 8_888, HashMap::new(), HashMap::new()),
        )
        .expect("multi");
    assert_eq!(
        (
            multi_calls.borrow().len(),
            f.link_row(gh_lid).1,
            f.link_row(gl_lid).1
        ),
        (2, 8_888, 8_888)
    );
}

#[test]
fn partial_failure_attempts_all_targets_and_leaves_local_issue_and_attachments_untouched() {
    let temp = tempfile::tempdir().expect("temp");
    let att_path = temp.path().join("keep.txt");
    fs::write(&att_path, b"keep-me").expect("write");
    let f = Fx::new();
    let (old_label, new_label) = (f.label("old"), f.label("new"));
    let iid = f.issue(301, "Old title", "Old body");
    f.c.execute(
        "UPDATE issues SET label_ids = ?1 WHERE id = ?2",
        params![format!("[{old_label}]"), iid],
    )
    .expect("lbl");
    f.c.execute("INSERT INTO issue_attachments (issue_id, display_name, stored_name, relative_path, absolute_path, mime_type, file_size, kind, is_previewable, created_at) VALUES (?1, 'keep.txt', 'keep.txt', 'keep.txt', ?2, 'text/plain', 7, 'file', 0, 10)", params![iid, att_path.to_string_lossy().to_string()]).expect("att");
    let gh_lid = f.gh(iid, 301, "synced");
    let gl_lid = f.gl(iid, 302, "synced");
    let calls = Rc::new(RefCell::new(Vec::new()));
    let errs = HashMap::from([("GL_302".into(), ErrKind::Offline)]);
    let err = f
        .svc()
        .update_issue_with_remote_resolver(
            f.input(iid, "New title", "New body", vec![new_label], false),
            mk_res(calls.clone(), 5_555, errs, HashMap::new()),
        )
        .expect_err("partial");
    assert_eq!(
        (calls.borrow().len(), &err.code, err.reason.as_deref()),
        (
            2,
            &CommandErrorCode::ForgeUnavailable,
            Some("remoteUpdateFailed")
        )
    );
    let ru = detail_of(&err, "RemoteUpdate");
    assert_eq!(
        (
            ru["reason"].as_str(),
            ru["detail"].as_str(),
            &ru["failedTargets"]
        ),
        (
            Some("offline"),
            Some("GL #302: offline"),
            &json!(["GL #302"])
        )
    );
    assert_eq!(detail_of(&err, "Cause")["message"], "GL #302: offline");
    assert_eq!((f.link_row(gh_lid).1, f.link_row(gl_lid).1), (5_555, 100));
    let row: (String, String, String) =
        f.c.query_row(
            "SELECT title, description, label_ids FROM issues WHERE id = ?1",
            [iid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .expect("issue");
    assert_eq!(
        row,
        (
            "Old title".into(),
            "Old body".into(),
            format!("[{old_label}]")
        )
    );
    assert_eq!(
        f.c.query_row(
            "SELECT COUNT(*) FROM issue_attachments WHERE issue_id = ?1",
            [iid],
            |r| r.get::<_, i64>(0)
        )
        .expect("cnt"),
        1
    );
    assert!(att_path.exists());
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
    for (idx, (kind, expected)) in cases.into_iter().enumerate() {
        let num = 400 + idx as i64;
        let iid = f.issue(num, "Title", "body");
        f.gh(iid, num, "synced");
        let errs = HashMap::from([(format!("GH_{num}"), kind)]);
        let err = sync_links(
            &f.c,
            f.pid,
            iid,
            "Next",
            "Next body",
            mk_res(Rc::new(RefCell::new(vec![])), 1, errs, HashMap::new()),
        )
        .expect_err("fail");
        assert_eq!(detail_of(&err, "RemoteUpdate")["reason"], expected);
    }
}

#[test]
fn missing_ref_resolve_error_and_target_label_fallback_order() {
    let f = Fx::new();
    let iid = f.issue(500, "Title", "body");
    f.link(
        iid,
        "github",
        "  ",
        None,
        "  GH-KEY  ",
        "origin",
        "synced",
        None,
        None,
        None,
    );
    f.link(
        iid,
        "github",
        "EXT_20",
        Some(20),
        "   ",
        "published",
        "synced",
        None,
        None,
        None,
    );
    f.link(
        iid,
        "gitlab",
        "  EXT_30  ",
        None,
        "",
        "published",
        "synced",
        None,
        None,
        None,
    );
    f.link(
        iid,
        "gitlab",
        "  EXT_0  ",
        Some(0),
        "",
        "published",
        "synced",
        None,
        None,
        None,
    );
    let calls = Rc::new(RefCell::new(Vec::new()));
    let resolve_errs = HashMap::from([("EXT_20".into(), ErrKind::RateLimited)]);
    let errs = HashMap::from([
        ("  EXT_30  ".into(), ErrKind::Forbidden),
        ("  EXT_0  ".into(), ErrKind::NotFound),
    ]);
    let err = sync_links(
        &f.c,
        f.pid,
        iid,
        "Next",
        "Next body",
        mk_res(calls.clone(), 1, errs, resolve_errs),
    )
    .expect_err("agg");
    assert_eq!(calls.borrow().len(), 2);
    let ru = detail_of(&err, "RemoteUpdate");
    assert_eq!(ru["reason"], "unavailable");
    assert_eq!(
        ru["failedTargets"],
        json!(["GH-KEY", "#20", "EXT_30", "EXT_0"])
    );
    assert_eq!(
        ru["detail"],
        "GH-KEY: unavailable; #20: rate_limited; EXT_30: forbidden; EXT_0: not_found"
    );
}

#[test]
fn skip_remote_sync_true_skips_remote_and_json_defaults_false() {
    let f = Fx::new();
    let iid = f.issue(600, "Old", "old");
    f.gh(iid, 600, "synced");
    assert_eq!(
        f.svc()
            .update_issue_with_remote_resolver(f.input(iid, "New", "new", vec![], true), panic_res)
            .expect("skip")
            .title,
        "New"
    );
    let omitted: UpdateIssueInput = serde_json::from_value(
        json!({"projectId": 1, "issueId": 2, "title": "t", "description": "d"}),
    )
    .expect("omitted");
    assert!(!omitted.skip_remote_sync);
    let explicit: UpdateIssueInput = serde_json::from_value(json!({"projectId": 1, "issueId": 2, "title": "t", "description": "d", "skipRemoteSync": true})).expect("explicit");
    assert!(explicit.skip_remote_sync);
}

#[test]
fn invalid_title_missing_and_cross_project_reject_without_calling_remote() {
    let f = Fx::new();
    let iid = f.issue(700, "Old", "old");
    f.gh(iid, 700, "synced");
    assert_eq!(
        f.svc()
            .update_issue(f.input(iid, "   ", "body", vec![], false))
            .expect_err("blank")
            .code,
        CommandErrorCode::IssueValidationFailed
    );
    assert_eq!(
        f.svc()
            .update_issue_with_remote_resolver(
                f.input(999_999, "Valid", "body", vec![], false),
                panic_res
            )
            .expect_err("missing")
            .code,
        CommandErrorCode::IssueNotFound
    );
    let mut cross = f.input(iid, "Valid", "body", vec![], false);
    cross.project_id = f.other_pid;
    assert_eq!(
        f.svc()
            .update_issue_with_remote_resolver(cross, panic_res)
            .expect_err("cross")
            .code,
        CommandErrorCode::IssueNotFound
    );
}
