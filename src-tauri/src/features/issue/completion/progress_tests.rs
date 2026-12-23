//! Issue 完成流程（有/无 Session）多步进度事件测试（AC-09/AC-10/AC-11）。

use std::sync::Mutex;
use std::{fs, path::PathBuf};

use super::progress_test_support::{assert_ascii_details, git, git_out, inp, Fx};
use crate::features::issue::github_issue_mirror::{
    with_scripted_forge_output, with_simulated_forge_failure, ForgeIssueError,
};
use crate::types::completion_progress::*;
use crate::types::issue::IssueStatus;
use crate::types::issue_completion::*;

use CompletionNoMergeReason as R;
use CompletionProgressPhase as P;
use CompletionProgressRoute as Route;
use CompletionProgressScope as S;

fn phases(events: &[CompletionProgressEvent]) -> Vec<P> {
    events.iter().map(|ev| ev.phase).collect()
}

#[test]
fn completion_progress_event_serde_uses_camel_case_and_omits_none() {
    let ev = CompletionProgressEvent {
        scope: S::IssueFlow,
        project_id: 1,
        issue_id: Some(16),
        session_id: None,
        route: Route::NoMerge,
        phase: P::DetectingWorkspace,
        steps: vec![P::DetectingWorkspace, P::ArchivingAndCompleting],
        no_merge_reason: Some(R::NoNewCommits),
        detail: Some("main".into()),
    };
    let value = serde_json::to_value(&ev).expect("serialize");
    assert_eq!(value["scope"], "issue_flow");
    assert_eq!(value["projectId"], 1);
    assert_eq!(value["issueId"], 16);
    assert!(value.get("sessionId").is_none());
    assert_eq!(value["route"], "no_merge");
    assert_eq!(value["phase"], "detecting_workspace");
    assert_eq!(value["noMergeReason"], "no_new_commits");
    assert_eq!(value["detail"], "main");
}

#[test]
fn worktree_merge_skip_and_remote_close_emit_full_six_steps() {
    let fx = Fx::worktree(true, true, true);
    fx.link_remote(101);
    let captured = Mutex::new(Vec::new());
    let sink = |ev| captured.lock().unwrap().push(ev);
    let (res, _) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.run_flow(
            inp(Some(DirtyWorkspaceOption::Skip), None, None),
            Some(&sink),
        )
    });
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let evs = captured.into_inner().unwrap();
    let expected = vec![
        P::DetectingWorkspace,
        P::DiscardingChanges,
        P::MergingWorktree,
        P::CleaningWorktree,
        P::ClosingRemoteIssue,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(phases(&evs), expected);
    assert!(evs.iter().all(|e| e.scope == S::IssueFlow
        && e.route == Route::MergeToBase
        && e.steps == expected
        && e.no_merge_reason.is_none()));
    assert_eq!(evs[0].detail.as_deref(), Some("issue-16 -> main"));
    assert_eq!(
        evs[1].detail.as_deref(),
        Some("git reset --hard && git clean -fd")
    );
    assert_eq!(
        evs[2].detail.as_deref(),
        Some("rebase main && merge --ff-only")
    );
    assert_eq!(evs[3].detail.as_deref(), Some("issue-16"));
    assert_eq!(evs[4].detail.as_deref(), Some("GH #101"));
    assert_ascii_details(&evs);
}

#[test]
fn worktree_merge_clean_without_remote_close_emits_four_steps() {
    let fx = Fx::worktree(false, true, false);
    let captured = Mutex::new(Vec::new());
    let sink = |ev| captured.lock().unwrap().push(ev);
    let res = fx.run_flow(inp(None, None, None), Some(&sink));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let evs = captured.into_inner().unwrap();
    let expected = vec![
        P::DetectingWorkspace,
        P::MergingWorktree,
        P::CleaningWorktree,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(phases(&evs), expected);
    assert!(evs
        .iter()
        .all(|e| e.route == Route::MergeToBase && e.steps == expected));
    assert_ascii_details(&evs);
}

#[test]
fn no_new_commits_direct_cleanup_skips_merging_with_skip_and_remote_close() {
    let fx = Fx::worktree(true, false, true);
    fx.link_remote(202);
    let captured = Mutex::new(Vec::new());
    let sink = |ev| captured.lock().unwrap().push(ev);
    let (res, _) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.run_flow(
            inp(Some(DirtyWorkspaceOption::Skip), None, None),
            Some(&sink),
        )
    });
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let evs = captured.into_inner().unwrap();
    let expected = vec![
        P::DetectingWorkspace,
        P::DiscardingChanges,
        P::CleaningWorktree,
        P::ClosingRemoteIssue,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(phases(&evs), expected);
    assert!(!phases(&evs).contains(&P::MergingWorktree));
    assert_eq!(evs[0].route, Route::NoMerge);
    assert_eq!(evs[0].no_merge_reason, Some(R::NoNewCommits));
    assert_eq!(evs[3].detail.as_deref(), Some("GH #202"));
    assert_ascii_details(&evs);
}

#[test]
fn current_branch_keep_external_and_already_merged_emit_no_merge_reasons() {
    let cur = Fx::current_branch(true);
    cur.link_remote(301);
    let cur_evs = Mutex::new(Vec::new());
    let cur_sink = |ev| cur_evs.lock().unwrap().push(ev);
    let (res, _) = with_scripted_forge_output(vec![Ok(String::new())], || {
        cur.run_flow(inp(None, None, None), Some(&cur_sink))
    });
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let cur_evs = cur_evs.into_inner().unwrap();
    assert_eq!(
        phases(&cur_evs),
        vec![
            P::DetectingWorkspace,
            P::ClosingRemoteIssue,
            P::ArchivingAndCompleting
        ]
    );
    assert_eq!(cur_evs[0].no_merge_reason, Some(R::CurrentBranch));
    assert_eq!(cur_evs[0].detail.as_deref(), Some("main"));

    let ext = Fx::worktree(false, true, false);
    ext.set_owner("external");
    let ext_evs = Mutex::new(Vec::new());
    let ext_sink = |ev| ext_evs.lock().unwrap().push(ev);
    let res = ext.run_flow(inp(None, Some(false), None), Some(&ext_sink));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let ext_evs = ext_evs.into_inner().unwrap();
    assert_eq!(
        phases(&ext_evs),
        vec![P::DetectingWorkspace, P::ArchivingAndCompleting]
    );
    assert_eq!(ext_evs[0].no_merge_reason, Some(R::KeepExternalWorktree));

    let merged = Fx::worktree(false, false, false);
    git(
        &merged.repo,
        &[
            "worktree",
            "remove",
            "--force",
            &merged.wt.to_string_lossy(),
        ],
    );
    let merged_evs = Mutex::new(Vec::new());
    let merged_sink = |ev| merged_evs.lock().unwrap().push(ev);
    let res = merged.run_flow(inp(None, None, None), Some(&merged_sink));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let merged_evs = merged_evs.into_inner().unwrap();
    assert_eq!(
        phases(&merged_evs),
        vec![P::DetectingWorkspace, P::ArchivingAndCompleting]
    );
    assert_eq!(merged_evs[0].no_merge_reason, Some(R::AlreadyMerged));
}

#[test]
fn remote_close_retry_emits_two_steps_and_skip_emits_zero() {
    let fx = Fx::worktree(false, true, true);
    fx.link_remote(401);
    let first_evs = Mutex::new(Vec::new());
    let first_sink = |ev| first_evs.lock().unwrap().push(ev);
    let (first, _) = with_simulated_forge_failure(ForgeIssueError::Offline, || {
        fx.run_flow(inp(None, None, None), Some(&first_sink))
    });
    assert_eq!(
        first.expect("first").action,
        CompleteIssueFlowAction::PromptRemoteCloseRetry
    );
    let first_evs = first_evs.into_inner().unwrap();
    assert_eq!(
        first_evs.last().map(|e| e.phase),
        Some(P::ClosingRemoteIssue)
    );
    assert!(!phases(&first_evs).contains(&P::ArchivingAndCompleting));

    let retry_evs = Mutex::new(Vec::new());
    let retry_sink = |ev| retry_evs.lock().unwrap().push(ev);
    let (retry_res, _) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.run_flow(
            inp(None, None, Some(RemoteCloseDecision::Retry)),
            Some(&retry_sink),
        )
    });
    assert_eq!(
        retry_res.expect("retry").action,
        CompleteIssueFlowAction::Completed
    );
    let retry_evs = retry_evs.into_inner().unwrap();
    assert_eq!(
        phases(&retry_evs),
        vec![P::ClosingRemoteIssue, P::ArchivingAndCompleting]
    );
    assert!(retry_evs.iter().all(|e| e.route == Route::RemoteCloseOnly
        && e.steps == vec![P::ClosingRemoteIssue, P::ArchivingAndCompleting]));
    assert_eq!(retry_evs[0].detail.as_deref(), Some("GH #401"));

    let skip_fx = Fx::worktree(false, true, true);
    skip_fx.link_remote(402);
    skip_fx.seed_retry_flow();
    let skip_evs = Mutex::new(Vec::new());
    let skip_sink = |ev| skip_evs.lock().unwrap().push(ev);
    let res = skip_fx.run_flow(
        inp(None, None, Some(RemoteCloseDecision::Skip)),
        Some(&skip_sink),
    );
    assert_eq!(
        res.expect("skip").action,
        CompleteIssueFlowAction::Completed
    );
    assert!(skip_evs.into_inner().unwrap().is_empty());
}

#[test]
fn decision_cancel_and_blocked_actions_emit_zero_events() {
    let evs = Mutex::new(Vec::new());
    let sink = |ev| evs.lock().unwrap().push(ev);

    let dirty = Fx::worktree(true, true, false);
    assert_eq!(
        dirty
            .run_flow(inp(None, None, None), Some(&sink))
            .expect("dirty")
            .action,
        CompleteIssueFlowAction::PromptDirtyDecision
    );
    let ext = Fx::worktree(false, true, false);
    ext.set_owner("external");
    assert_eq!(
        ext.run_flow(inp(None, None, None), Some(&sink))
            .expect("ext")
            .action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    let auto = Fx::worktree(true, true, false);
    assert_eq!(
        auto.run_flow(
            inp(Some(DirtyWorkspaceOption::AutoCommit), None, None),
            Some(&sink)
        )
        .expect("auto")
        .action,
        CompleteIssueFlowAction::WaitingAutoCommit
    );
    let cancel = Fx::worktree(true, true, false);
    assert_eq!(
        cancel
            .run_flow(
                inp(Some(DirtyWorkspaceOption::Cancel), None, None),
                Some(&sink)
            )
            .expect("cancel")
            .action,
        CompleteIssueFlowAction::Cancelled
    );
    let blocked = Fx::worktree(false, true, false);
    let git_dir = PathBuf::from(git_out(
        &blocked.wt,
        &["rev-parse", "--path-format=absolute", "--git-dir"],
    ));
    fs::write(git_dir.join("MERGE_HEAD"), "deadbeef\n").expect("merge head");
    assert_eq!(
        blocked
            .run_flow(inp(None, None, None), Some(&sink))
            .expect("blocked")
            .action,
        CompleteIssueFlowAction::Blocked
    );
    assert!(evs.lock().unwrap().is_empty());
}

#[test]
fn prompt_closeout_action_emits_zero_events() {
    let fx = Fx::worktree(false, true, false);
    git(
        &fx.repo,
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/acme/redwhisk.git",
        ],
    );
    fx.conn
        .execute(
            "UPDATE projects SET confirm_completion_action = 1 WHERE id = 1",
            [],
        )
        .expect("confirm_completion_action");
    let evs = Mutex::new(Vec::new());
    let sink = |ev| evs.lock().unwrap().push(ev);
    let res = fx.run_flow(inp(None, None, None), Some(&sink));
    assert_eq!(
        res.expect("prompt closeout").action,
        CompleteIssueFlowAction::PromptCloseoutAction
    );
    assert!(evs.into_inner().unwrap().is_empty());
}

#[test]
fn no_session_advance_emits_two_steps_stops_on_failure_and_skips_when_local_or_skipped() {
    let fx = Fx::current_branch(true);
    fx.conn
        .execute("DELETE FROM agent_sessions WHERE id = 30", [])
        .expect("unlink");
    fx.link_remote(501);
    let evs = Mutex::new(Vec::new());
    let sink = |ev| evs.lock().unwrap().push(ev);

    let (fail, _) = with_simulated_forge_failure(ForgeIssueError::Offline, || {
        fx.advance(IssueStatus::Completed, false, Some(&sink))
    });
    assert_eq!(
        fail.expect_err("fail").reason.as_deref(),
        Some("remoteCloseFailed")
    );
    let fail_evs = evs.lock().unwrap().clone();
    assert_eq!(phases(&fail_evs), vec![P::ClosingRemoteIssue]);
    assert_eq!(fail_evs[0].scope, S::IssueNoSession);
    assert_eq!(fail_evs[0].route, Route::RemoteCloseOnly);
    assert_eq!(fail_evs[0].detail.as_deref(), Some("GH #501"));
    evs.lock().unwrap().clear();

    let (ok, _) = with_scripted_forge_output(vec![Ok(String::new())], || {
        fx.advance(IssueStatus::Completed, false, Some(&sink))
    });
    assert_eq!(ok.expect("ok").status, IssueStatus::Completed);
    let ok_evs = evs.lock().unwrap().clone();
    assert_eq!(
        phases(&ok_evs),
        vec![P::ClosingRemoteIssue, P::CommittingCompletion]
    );
    assert_ascii_details(&ok_evs);
    evs.lock().unwrap().clear();

    let local = Fx::current_branch(true);
    local
        .conn
        .execute("DELETE FROM agent_sessions WHERE id = 30", [])
        .expect("unlink");
    local.link_remote(502);
    assert_eq!(
        local
            .advance(IssueStatus::Completed, true, Some(&sink))
            .expect("skip")
            .status,
        IssueStatus::Completed
    );
    assert!(evs.lock().unwrap().is_empty());

    let no_link = Fx::current_branch(true);
    no_link
        .conn
        .execute("DELETE FROM agent_sessions WHERE id = 30", [])
        .expect("unlink");
    assert_eq!(
        no_link
            .advance(IssueStatus::Completed, false, Some(&sink))
            .expect("local")
            .status,
        IssueStatus::Completed
    );
    assert!(evs.lock().unwrap().is_empty());

    let rev = Fx::current_branch(true);
    rev.conn
        .execute("DELETE FROM agent_sessions WHERE id = 30", [])
        .expect("unlink");
    rev.link_remote(503);
    assert_eq!(
        rev.advance(IssueStatus::Blocked, false, Some(&sink))
            .expect("blocked")
            .status,
        IssueStatus::Blocked
    );
    assert!(evs.lock().unwrap().is_empty());
}

#[test]
fn no_session_close_on_complete_disabled_emits_zero_events() {
    let fx = Fx::current_branch(false);
    fx.conn
        .execute("DELETE FROM agent_sessions WHERE id = 30", [])
        .expect("unlink");
    fx.link_remote(504);
    let evs = Mutex::new(Vec::new());
    let sink = |ev| evs.lock().unwrap().push(ev);
    let res = fx.advance(IssueStatus::Completed, false, Some(&sink));
    assert_eq!(res.expect("completed").status, IssueStatus::Completed);
    assert!(evs.into_inner().unwrap().is_empty());
}

#[test]
fn current_branch_detached_head_omits_empty_detail() {
    let fx = Fx::current_branch(false);
    git(&fx.repo, &["checkout", "--detach", "HEAD"]);
    let evs = Mutex::new(Vec::new());
    let sink = |ev| evs.lock().unwrap().push(ev);
    let res = fx.run_flow(inp(None, None, None), Some(&sink));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);
    let evs = evs.into_inner().unwrap();
    assert_eq!(
        phases(&evs),
        vec![P::DetectingWorkspace, P::ArchivingAndCompleting]
    );
    assert_eq!(evs[0].no_merge_reason, Some(R::CurrentBranch));
    assert_eq!(evs[0].detail, None);
}

#[test]
fn remote_close_gate_omits_closing_step_when_link_disallows_close_or_already_closed() {
    let cases = [
        (601, "mirror", "unstarted", "open", true),
        (602, "origin", "closed", "closed", false),
    ];
    for (n, role, lifecycle, raw, add_mirror_off) in cases {
        let flow_fx = Fx::current_branch(true);
        if add_mirror_off {
            flow_fx.add_mirror_source(false);
        }
        flow_fx.link_remote_with(n, role, lifecycle, raw);
        let flow_evs = Mutex::new(Vec::new());
        let flow_sink = |ev| flow_evs.lock().unwrap().push(ev);
        let res = flow_fx.run_flow(inp(None, None, None), Some(&flow_sink));
        assert_eq!(
            res.expect("flow").action,
            CompleteIssueFlowAction::Completed
        );
        let flow_evs = flow_evs.into_inner().unwrap();
        assert_eq!(
            phases(&flow_evs),
            vec![P::DetectingWorkspace, P::ArchivingAndCompleting]
        );
        assert!(!flow_evs[0].steps.contains(&P::ClosingRemoteIssue));

        let no_sess = Fx::current_branch(true);
        no_sess.unlink_session();
        if add_mirror_off {
            no_sess.add_mirror_source(false);
        }
        no_sess.link_remote_with(n, role, lifecycle, raw);
        let no_sess_evs = Mutex::new(Vec::new());
        let no_sess_sink = |ev| no_sess_evs.lock().unwrap().push(ev);
        let adv = no_sess.advance(IssueStatus::Completed, false, Some(&no_sess_sink));
        assert_eq!(adv.expect("advance").status, IssueStatus::Completed);
        assert!(no_sess_evs.into_inner().unwrap().is_empty());
    }
}
