use std::path::Path;

use crate::features::issue::with_captured_forge_invocations;

#[test]
fn github_merge_commands_record_method_without_deleting_local_branch() {
    let repo = Path::new("/absent/redwhisk-merge-args");
    for (method, flag) in [
        ("merge", "--merge"),
        ("squash", "--squash"),
        ("rebase", "--rebase"),
    ] {
        for delete in [false, true] {
            let (_result, calls) = with_captured_forge_invocations(|| {
                super::merge_request("gh", repo, 12, method, delete)
            });

            assert_eq!(calls.len(), 1, "{method} delete={delete}");
            assert_eq!(calls[0].program, "gh");
            assert_eq!(
                calls[0].args,
                vec![
                    "pr".to_string(),
                    "merge".to_string(),
                    "12".to_string(),
                    flag.to_string()
                ]
            );
            assert!(recorded_args_keep_local_branch(&calls));
        }
    }
}

#[test]
fn gitlab_merge_commands_skip_source_branch_removal() {
    let repo = Path::new("/absent/redwhisk-merge-args");
    for method in ["merge", "squash", "rebase"] {
        for delete in [false, true] {
            let (_result, calls) = with_captured_forge_invocations(|| {
                super::merge_request("glab", repo, 12, method, delete)
            });

            assert_eq!(calls.len(), 1, "{method} delete={delete}");
            assert_eq!(calls[0].program, "glab");
            assert_eq!(calls[0].args, gitlab_merge_args(method));
            assert!(recorded_args_keep_local_branch(&calls));
        }
    }
}

#[test]
fn admin_merge_does_not_run_host_merge() {
    let repo = Path::new("/absent/redwhisk-merge-args");
    let (_result, calls) = with_captured_forge_invocations(|| {
        let _ = super::merge_request("gh", repo, 12, "admin", true);
        let _ = super::merge_request("glab", repo, 12, "admin", true);
    });

    assert!(calls.is_empty());
}

#[test]
fn remote_source_delete_does_not_delete_local_branch() {
    let repo = Path::new("/absent/redwhisk-merge-args");
    let (_github, github_calls) = with_captured_forge_invocations(|| {
        let _ = super::delete_remote_source_branch("gh", repo, "feat/window");
    });
    let (_gitlab, gitlab_calls) = with_captured_forge_invocations(|| {
        let _ = super::delete_remote_source_branch("glab", repo, "feat/window");
    });

    assert_eq!(
        github_calls[0].args,
        vec![
            "api".to_string(),
            "--method".to_string(),
            "DELETE".to_string(),
            "repos/{owner}/{repo}/git/refs/heads/feat%2Fwindow".to_string(),
        ]
    );
    assert_eq!(
        gitlab_calls[0].args,
        vec![
            "api".to_string(),
            "--method".to_string(),
            "DELETE".to_string(),
            "projects/:id/repository/branches/feat%2Fwindow".to_string(),
        ]
    );
    assert!(recorded_args_keep_local_branch(&github_calls));
    assert!(recorded_args_keep_local_branch(&gitlab_calls));
}

fn gitlab_merge_args(method: &str) -> Vec<String> {
    let mut args = vec![
        "mr".to_string(),
        "merge".to_string(),
        "12".to_string(),
        "--yes".to_string(),
        "--auto-merge=false".to_string(),
    ];
    match method {
        "squash" => args.push("--squash".to_string()),
        "rebase" => args.push("--rebase".to_string()),
        "merge" => {}
        _ => panic!("method"),
    }
    args
}

fn recorded_args_keep_local_branch(calls: &[crate::features::issue::ForgeInvocation]) -> bool {
    calls.iter().all(|call| {
        call.args.iter().all(|arg| {
            arg != "--delete-branch"
                && arg != "--remove-source-branch"
                && arg != "worktree"
                && arg != "-D"
        })
    })
}
