//! PR/MR 发布路径进度事件测试（AC-16）。

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::params;
use tempfile::tempdir;

use super::progress_test_support::{assert_ascii_details, git, inp, Fx};
use crate::git::change_request::{
    publish_change_request_with_progress, ChangeRequestInput, ChangeRequestProgressPhase,
};
use crate::git::command::with_interactive_path;
use crate::git::forge::{pin_test_forge_cli_search_path, ForgeHost};
use crate::types::completion_progress::*;
use crate::types::issue_completion::*;

use CompletionProgressPhase as P;
use CompletionProgressRoute as Route;
use CompletionProgressScope as S;

const PR_URL: &str = "https://github.com/acme/redwhisk/pull/581";

fn phases(events: &[CompletionProgressEvent]) -> Vec<P> {
    events.iter().map(|ev| ev.phase).collect()
}

fn prepend_path(bin: PathBuf) -> OsString {
    let existing = std::env::var_os("PATH").unwrap_or_default();
    let dirs = std::iter::once(bin).chain(std::env::split_paths(&existing));
    std::env::join_paths(dirs).expect("path")
}

fn write_exec(path: &Path, body: &str) {
    fs::write(path, body).expect("write");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

fn create_fake_pr_bin(root: &Path, push_ok: bool, create_ok: bool) -> PathBuf {
    let bin = root.join("bin");
    fs::create_dir_all(&bin).expect("bin");
    let push_script = if push_ok {
        "#!/bin/sh\n[ \"$1\" = push ] && exit 0\nexec /usr/bin/git \"$@\"\n"
    } else {
        "#!/bin/sh\nif [ \"$1\" = push ]; then echo 'fatal: push rejected' >&2; exit 1; fi\nexec /usr/bin/git \"$@\"\n"
    };
    write_exec(&bin.join("git"), push_script);
    let gh_script = if create_ok {
        format!(
            "#!/bin/sh\n[ \"$1\" = pr ] && [ \"$2\" = create ] && {{ echo {PR_URL}; exit 0; }}\n[ \"$1\" = pr ] && [ \"$2\" = list ] && {{ echo '[]'; exit 0; }}\nexit 1\n"
        )
    } else {
        "#!/bin/sh\nif [ \"$1\" = pr ] && [ \"$2\" = create ]; then echo 'GraphQL error' >&2; exit 1; fi\nif [ \"$1\" = pr ] && [ \"$2\" = list ]; then echo '[]'; exit 0; fi\nexit 1\n".to_string()
    };
    write_exec(&bin.join("gh"), &gh_script);
    let glab_script = if create_ok {
        "#!/bin/sh\n[ \"$1\" = mr ] && [ \"$2\" = create ] && { echo https://gitlab.example.com/acme/redwhisk/-/merge_requests/9; exit 0; }\n[ \"$1\" = mr ] && [ \"$2\" = list ] && { echo ''; exit 0; }\nexit 1\n"
    } else {
        "#!/bin/sh\nif [ \"$1\" = mr ] && [ \"$2\" = create ]; then echo 'API error' >&2; exit 1; fi\nif [ \"$1\" = mr ] && [ \"$2\" = list ]; then echo ''; exit 0; fi\nexit 1\n"
    };
    write_exec(&bin.join("glab"), glab_script);
    bin
}

fn setup_pr_fx(remote_url: &str, auto_confirm_open_pr: bool) -> Fx {
    let fx = Fx::worktree(false, true, false);
    git(&fx.repo, &["remote", "add", "origin", remote_url]);
    if auto_confirm_open_pr {
        fx.conn
            .execute(
                "UPDATE projects SET confirm_completion_action = 0, completion_action = 'open_pull_request', pr_target = 'issue_base', pr_draft = 1 WHERE id = 1",
                [],
            )
            .expect("auto confirm open pr");
    } else {
        fx.conn
            .execute(
                "INSERT INTO issue_completion_flows (issue_id, session_id, phase, ignore_dirty, base_branch, workspace_branch, workspace_path, actual_path, updated_at)
                 VALUES (16, 30, 'prompting_closeout_action', 0, 'main', 'issue-16', ?1, ?1, 1)",
                params![fx.wt.to_string_lossy().to_string()],
            )
            .expect("prompting_closeout_action");
    }
    fx
}

fn with_pr_path<T>(bin: PathBuf, f: impl FnOnce() -> T) -> T {
    let path = prepend_path(bin);
    let _cli_guard = pin_test_forge_cli_search_path(Some(path.clone()));
    with_interactive_path(Some(path), f)
}

fn closeout_open_pr_input() -> CompleteIssueFlowInput {
    let mut input = inp(None, None, None);
    input.closeout_action = Some(CloseoutAction::OpenPullRequest);
    input.closeout_base = Some("main".to_string());
    input.closeout_draft = Some(true);
    input
}

#[test]
fn publish_change_request_with_progress_reports_push_then_publish_for_github_and_gitlab() {
    let tmp = tempdir().expect("tmp");
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");
    let bin = create_fake_pr_bin(tmp.path(), true, true);

    let mut gh_events = Vec::new();
    let gh_url = with_pr_path(bin.clone(), || {
        publish_change_request_with_progress(
            ChangeRequestInput {
                repo_path: &repo,
                host: ForgeHost::Github,
                head: "issue-16",
                base: "main",
                title: "Title",
                body: "Body",
                draft: true,
            },
            |phase, detail| gh_events.push((phase, detail)),
        )
    })
    .expect("gh publish ok");
    assert_eq!(gh_url, PR_URL);
    assert_eq!(
        gh_events,
        vec![
            (
                ChangeRequestProgressPhase::PushingBranch,
                "git push -u origin HEAD".to_string()
            ),
            (
                ChangeRequestProgressPhase::PublishingChangeRequest,
                "gh pr create --base main --draft".to_string()
            ),
        ]
    );

    let mut glab_events = Vec::new();
    let glab_url = with_pr_path(bin, || {
        publish_change_request_with_progress(
            ChangeRequestInput {
                repo_path: &repo,
                host: ForgeHost::Gitlab,
                head: "issue-16",
                base: "main",
                title: "Title",
                body: "Body",
                draft: false,
            },
            |phase, detail| glab_events.push((phase, detail)),
        )
    })
    .expect("glab publish ok");
    assert_eq!(
        glab_url,
        "https://gitlab.example.com/acme/redwhisk/-/merge_requests/9"
    );
    assert_eq!(
        glab_events,
        vec![
            (
                ChangeRequestProgressPhase::PushingBranch,
                "git push -u origin HEAD".to_string()
            ),
            (
                ChangeRequestProgressPhase::PublishingChangeRequest,
                "glab mr create --target-branch main".to_string()
            ),
        ]
    );
    assert!(gh_events
        .iter()
        .chain(&glab_events)
        .all(|(_, d)| d.is_ascii()));
}

#[test]
fn publish_change_request_with_progress_stops_at_push_or_publish_on_failure() {
    let tmp = tempdir().expect("tmp");
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");

    let push_fail_bin = create_fake_pr_bin(&tmp.path().join("push-fail"), false, true);
    let mut push_fail_events = Vec::new();
    let push_err = with_pr_path(push_fail_bin, || {
        publish_change_request_with_progress(
            ChangeRequestInput {
                repo_path: &repo,
                host: ForgeHost::Github,
                head: "issue-16",
                base: "main",
                title: "Title",
                body: "Body",
                draft: false,
            },
            |phase, detail| push_fail_events.push((phase, detail)),
        )
    })
    .expect_err("push must fail");
    assert!(push_err.contains("push rejected"), "{push_err}");
    assert_eq!(
        push_fail_events,
        vec![(
            ChangeRequestProgressPhase::PushingBranch,
            "git push -u origin HEAD".to_string()
        )]
    );

    let create_fail_bin = create_fake_pr_bin(&tmp.path().join("create-fail"), true, false);
    let mut create_fail_events = Vec::new();
    let create_err = with_pr_path(create_fail_bin, || {
        publish_change_request_with_progress(
            ChangeRequestInput {
                repo_path: &repo,
                host: ForgeHost::Github,
                head: "issue-16",
                base: "main",
                title: "Title",
                body: "Body",
                draft: false,
            },
            |phase, detail| create_fail_events.push((phase, detail)),
        )
    })
    .expect_err("create must fail");
    assert!(create_err.contains("GraphQL error"), "{create_err}");
    assert_eq!(
        create_fail_events,
        vec![
            (
                ChangeRequestProgressPhase::PushingBranch,
                "git push -u origin HEAD".to_string()
            ),
            (
                ChangeRequestProgressPhase::PublishingChangeRequest,
                "gh pr create --base main".to_string()
            ),
        ]
    );
}

#[test]
fn closeout_open_pull_request_emits_three_steps() {
    let fx = setup_pr_fx("https://github.com/acme/redwhisk.git", false);
    let bin = create_fake_pr_bin(&fx.wt.with_file_name("pr-bin"), true, true);
    let captured = Mutex::new(Vec::new());
    let sink = |ev| captured.lock().unwrap().push(ev);

    let res = with_pr_path(bin, || fx.run_flow(closeout_open_pr_input(), Some(&sink)));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);

    let evs = captured.into_inner().unwrap();
    let expected = vec![
        P::PushingBranch,
        P::PublishingChangeRequest,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(phases(&evs), expected);
    assert!(evs.iter().all(|ev| ev.scope == S::IssueFlow
        && ev.route == Route::OpenPullRequest
        && ev.steps == expected
        && ev.no_merge_reason.is_none()));
    assert_eq!(evs[0].detail.as_deref(), Some("git push -u origin HEAD"));
    assert_eq!(
        evs[1].detail.as_deref(),
        Some("gh pr create --base main --draft")
    );
    assert_ascii_details(&evs);
}

#[test]
fn begin_auto_open_pull_request_emits_four_steps() {
    let fx = setup_pr_fx("https://github.com/acme/redwhisk.git", true);
    let bin = create_fake_pr_bin(&fx.wt.with_file_name("pr-bin"), true, true);
    let captured = Mutex::new(Vec::new());
    let sink = |ev| captured.lock().unwrap().push(ev);

    let res = with_pr_path(bin, || fx.run_flow(inp(None, None, None), Some(&sink)));
    assert_eq!(res.expect("ok").action, CompleteIssueFlowAction::Completed);

    let evs = captured.into_inner().unwrap();
    let expected = vec![
        P::DetectingWorkspace,
        P::PushingBranch,
        P::PublishingChangeRequest,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(phases(&evs), expected);
    assert!(evs.iter().all(|ev| ev.scope == S::IssueFlow
        && ev.route == Route::OpenPullRequest
        && ev.steps == expected
        && ev.no_merge_reason.is_none()));
    assert_eq!(evs[1].detail.as_deref(), Some("git push -u origin HEAD"));
    assert_eq!(
        evs[2].detail.as_deref(),
        Some("gh pr create --base main --draft")
    );
    assert_ascii_details(&evs);
}

#[test]
fn open_pull_request_push_and_create_failures_block_without_archiving() {
    let push_fx = setup_pr_fx("https://github.com/acme/redwhisk.git", false);
    let push_fail_bin =
        create_fake_pr_bin(&push_fx.wt.with_file_name("push-fail-bin"), false, true);
    let push_captured = Mutex::new(Vec::new());
    let push_sink = |ev| push_captured.lock().unwrap().push(ev);

    let push_res = with_pr_path(push_fail_bin, || {
        push_fx.run_flow(closeout_open_pr_input(), Some(&push_sink))
    });
    assert_eq!(
        push_res.expect("blocked result").action,
        CompleteIssueFlowAction::Blocked
    );
    let push_evs = push_captured.into_inner().unwrap();
    assert_eq!(phases(&push_evs), vec![P::PushingBranch]);
    assert_ascii_details(&push_evs);

    let create_fx = setup_pr_fx("https://github.com/acme/redwhisk.git", false);
    let create_fail_bin =
        create_fake_pr_bin(&create_fx.wt.with_file_name("create-fail-bin"), true, false);
    let create_captured = Mutex::new(Vec::new());
    let create_sink = |ev| create_captured.lock().unwrap().push(ev);

    let create_res = with_pr_path(create_fail_bin, || {
        create_fx.run_flow(closeout_open_pr_input(), Some(&create_sink))
    });
    assert_eq!(
        create_res.expect("blocked result").action,
        CompleteIssueFlowAction::Blocked
    );
    let create_evs = create_captured.into_inner().unwrap();
    assert_eq!(
        phases(&create_evs),
        vec![P::PushingBranch, P::PublishingChangeRequest]
    );
    assert_ascii_details(&create_evs);
}
