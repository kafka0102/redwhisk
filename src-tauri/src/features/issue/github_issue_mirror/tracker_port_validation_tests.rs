use std::path::PathBuf;

use serde_json::json;

use super::super::cli::{GithubCliForge, ProjectIssueForge};
use super::super::forge_process::with_scripted_forge_output;
use super::super::gitlab::GitlabCliForge;
use super::super::port::{ForgeIssueError, RemoteIssue, RemoteIssueState, TrackerPort};
use super::{
    filter_issue_by_token, parse_key_number, parse_timestamp_millis, validate_safe_segment,
};

fn stub_issue(number: i64, body: &str) -> RemoteIssue {
    RemoteIssue {
        external_id: format!("EXT_{number}"),
        number,
        title: format!("Issue {number}"),
        body: body.to_string(),
        state: RemoteIssueState::Open,
        is_pull_request: false,
        url: format!("https://github.com/acme/redwhisk/issues/{number}"),
        author_login: None,
        assignees: Vec::new(),
        remote_assignee: None,
        labels: Vec::new(),
        created_at: 0,
        updated_at: 100,
    }
}

#[test]
fn validate_safe_segment_rejects_empty_whitespace_control_and_uri_delimiters() {
    for bad in [
        "",
        "   ",
        "a b",
        "a\tb",
        "a\nb",
        "a\u{0007}b",
        "a/b",
        ".",
        "..",
        " . ",
        " .. ",
        "a?b",
        "a#b",
        "a&b",
    ] {
        assert_eq!(
            validate_safe_segment(bad).expect_err(bad),
            ForgeIssueError::Unparseable,
            "segment `{bad:?}` should be rejected"
        );
    }
    assert_eq!(
        validate_safe_segment("  comment-1_2.3  ").expect("valid"),
        "comment-1_2.3"
    );
}

#[test]
fn parse_key_number_rejects_zero_and_negative_values() {
    for bad in [
        "0",
        "#0",
        "GH #0",
        "GL #0",
        "-1",
        "#-1",
        "https://github.com/acme/redwhisk/issues/0",
    ] {
        assert_eq!(
            parse_key_number(bad).expect_err(bad),
            ForgeIssueError::Unparseable,
            "key `{bad}` must be rejected"
        );
    }
    assert_eq!(parse_key_number("1").expect("positive"), 1);
}

#[test]
fn parse_timestamp_millis_handles_numbers_and_invalid_rfc3339() {
    assert_eq!(
        parse_timestamp_millis(Some(&json!(1_700_000_000_123i64))),
        1_700_000_000_123
    );
    assert_eq!(parse_timestamp_millis(Some(&json!(0))), 0);
    assert_eq!(parse_timestamp_millis(Some(&json!(-5))), 0);
    assert_eq!(parse_timestamp_millis(Some(&json!(12.5))), 0);
    assert_eq!(parse_timestamp_millis(Some(&json!("not-a-timestamp"))), 0);
    assert_eq!(
        parse_timestamp_millis(Some(&json!("2026-11-05T10:00:00Z"))),
        1_793_872_800_000
    );
    assert_eq!(parse_timestamp_millis(None), 0);
    assert_eq!(parse_timestamp_millis(Some(&json!(true))), 0);
}

#[test]
fn filter_issue_by_token_requires_token_boundary() {
    let prefix_only = stub_issue(10, "<!-- redwhisk:client_token=tok10 -->");
    assert!(filter_issue_by_token(vec![prefix_only.clone()], "tok1").is_none());

    let exact_comment = stub_issue(1, "<!-- redwhisk:client_token=tok1-->");
    let matched = filter_issue_by_token(vec![prefix_only.clone(), exact_comment], "tok1")
        .expect("exact --> match");
    assert_eq!(matched.number, 1);

    let whitespace_after = stub_issue(2, "<!-- redwhisk:client_token=tok1 \n-->");
    let matched_ws = filter_issue_by_token(vec![prefix_only, whitespace_after], "tok1")
        .expect("whitespace boundary match");
    assert_eq!(matched_ws.number, 2);
}

#[test]
fn github_list_comments_rejects_unsafe_since_without_running_cli() {
    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    for bad_since in [
        "2026-11-05T10:00:00Z&page=9",
        "2026-11-05T10:00:00Z extra",
        "2026-11-05\n10:00:00Z",
        "2026/11/05",
        "2026-11-05?a=1",
        "2026-11-05#frag",
        ".",
        "..",
    ] {
        let (res, inv) =
            with_scripted_forge_output(vec![], || gh.list_comments("128", Some(bad_since), 1));
        assert_eq!(
            res.expect_err(bad_since),
            ForgeIssueError::Unparseable,
            "unsafe since `{bad_since}` should fail"
        );
        assert!(inv.is_empty(), "unsafe since must not invoke CLI");
    }

    let (ok_res, ok_inv) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        gh.list_comments("128", Some("2026-11-05T10:00:00Z"), 1)
    });
    assert!(ok_res.expect("valid since").items.is_empty());
    assert!(ok_inv[0]
        .args
        .iter()
        .any(|arg| arg.contains("since=2026-11-05T10:00:00Z")));
}

#[test]
fn github_and_gitlab_update_fields_cover_four_state_matrix() {
    let gh_view = r#"{"id":"I_1","number":128,"title":"T","body":"B","state":"OPEN","updatedAt":"2026-11-05T10:00:00Z","url":"https://github.com/acme/redwhisk/issues/128","labels":[],"assignees":[]}"#;
    let gh = ProjectIssueForge::Github(GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    });

    let (res_none, inv_none) = with_scripted_forge_output(vec![Ok(gh_view.to_string())], || {
        gh.update_fields("128", None, None, None)
    });
    assert_eq!(res_none.expect("gh none/none").number, 128);
    assert_eq!(inv_none.len(), 1);
    assert_eq!(inv_none[0].args[1], "view");

    let (res_title, inv_title) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gh_view.to_string())], || {
            gh.update_fields("128", Some("Only Title"), None, None)
        });
    assert_eq!(res_title.expect("gh title only").number, 128);
    assert_eq!(inv_title.len(), 2);
    assert_eq!(
        inv_title[0].args,
        vec!["issue", "edit", "128", "--title", "Only Title"]
    );

    let (res_body, inv_body) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gh_view.to_string())], || {
            gh.update_fields("128", None, Some("Only Body"), None)
        });
    assert_eq!(res_body.expect("gh body only").number, 128);
    assert_eq!(inv_body.len(), 2);
    assert_eq!(
        inv_body[0].args,
        vec!["issue", "edit", "128", "--body", "Only Body"]
    );

    let (res_both, inv_both) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gh_view.to_string())], || {
            gh.update_fields("128", Some("Both T"), Some("Both B"), None)
        });
    assert_eq!(res_both.expect("gh both").number, 128);
    assert_eq!(inv_both.len(), 2);
    assert_eq!(
        inv_both[0].args,
        vec!["issue", "edit", "128", "--title", "Both T", "--body", "Both B"]
    );

    let gl_view = r#"{"id":81,"iid":31,"title":"GL","description":"D","state":"opened","web_url":"https://gitlab.example/acme/r/-/issues/31","updated_at":"2026-11-05T10:00:00Z"}"#;
    let gl = ProjectIssueForge::Gitlab(GitlabCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    });

    let (gl_none, gl_inv_none) = with_scripted_forge_output(vec![Ok(gl_view.to_string())], || {
        gl.update_fields("31", None, None, None)
    });
    assert_eq!(gl_none.expect("gl none/none").number, 31);
    assert_eq!(gl_inv_none.len(), 1);
    assert_eq!(gl_inv_none[0].args[1], "view");

    let (gl_title, gl_inv_title) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gl_view.to_string())], || {
            gl.update_fields("31", Some("GL Title"), None, None)
        });
    assert_eq!(gl_title.expect("gl title only").number, 31);
    assert_eq!(gl_inv_title.len(), 2);
    assert_eq!(
        gl_inv_title[0].args,
        vec!["issue", "update", "31", "--title", "GL Title"]
    );

    let (gl_body, gl_inv_body) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gl_view.to_string())], || {
            gl.update_fields("31", None, Some("GL Body"), None)
        });
    assert_eq!(gl_body.expect("gl body only").number, 31);
    assert_eq!(gl_inv_body.len(), 2);
    assert_eq!(
        gl_inv_body[0].args,
        vec!["issue", "update", "31", "--description", "GL Body"]
    );

    let (gl_both, gl_inv_both) =
        with_scripted_forge_output(vec![Ok(String::new()), Ok(gl_view.to_string())], || {
            gl.update_fields("31", Some("GL T"), Some("GL B"), None)
        });
    assert_eq!(gl_both.expect("gl both").number, 31);
    assert_eq!(gl_inv_both.len(), 2);
    assert_eq!(
        gl_inv_both[0].args,
        vec![
            "issue",
            "update",
            "31",
            "--title",
            "GL T",
            "--description",
            "GL B",
        ]
    );
}

#[test]
fn github_and_gitlab_tracker_port_parse_numeric_issue_ref_and_reject_non_numeric() {
    use super::super::cli::GithubCliForge;
    use super::super::gitlab::GitlabCliForge;
    use super::super::port::RemoteTargetState;

    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let gl = GitlabCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };

    let (gh_ok, gh_ok_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gh.set_state("42", RemoteTargetState::Open)
    });
    gh_ok.expect("numeric issue ref succeeds for github");
    assert_eq!(gh_ok_inv[0].args, vec!["issue", "reopen", "42"]);

    let (gh_err, gh_err_inv) =
        with_scripted_forge_output(vec![], || gh.set_state("MUL-42", RemoteTargetState::Open));
    assert_eq!(
        gh_err.expect_err("MUL-42 rejected"),
        ForgeIssueError::Unparseable
    );
    assert!(gh_err_inv.is_empty());

    let (gl_ok, gl_ok_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gl.set_state("42", RemoteTargetState::Open)
    });
    gl_ok.expect("numeric issue ref succeeds for gitlab");
    assert_eq!(gl_ok_inv[0].args, vec!["issue", "reopen", "42"]);

    let (gl_err, gl_err_inv) =
        with_scripted_forge_output(vec![], || gl.list_comments("MUL-42", None, 1));
    assert_eq!(
        gl_err.expect_err("MUL-42 rejected"),
        ForgeIssueError::Unparseable
    );
    assert!(gl_err_inv.is_empty());
}
