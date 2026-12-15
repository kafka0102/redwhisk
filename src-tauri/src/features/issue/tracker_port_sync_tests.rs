use std::path::PathBuf;

use rusqlite::params;

use crate::types::issue_mirror::IssueSyncOutcome;

use super::github_issue_mirror::{
    classify_host_stderr, open_issue, ready_github_project, sync_project_issues,
    with_scripted_forge_output, FixedForge, ForgeIssueDraft, ForgeIssueError, GithubCliForge,
    GitlabCliForge, RemoteCommentPage, RemoteEventPage, RemoteTargetState, RemoteTimelineComment,
    RemoteTimelineEvent, TrackerPort,
};
use super::remote_timeline::{upsert_remote_comments_on_connection, RemoteCommentWrite};
use super::remote_timeline_sync::sync_remote_issue_timeline_with_port;

#[test]
fn sync_project_issues_fetches_timeline_only_for_new_or_updated_issues_and_surfaces_errors() {
    let harness = ready_github_project("all_open", None);

    let mut issue_a = open_issue(17, "New issue");
    issue_a.updated_at = 1_000;
    let forge = FixedForge::new(vec![issue_a.clone()])
        .with_comment_pages(vec![RemoteCommentPage {
            items: vec![RemoteTimelineComment {
                remote_comment_id: "c-17".to_string(),
                author_login: "maya".to_string(),
                author_avatar_url: None,
                body: "first comment".to_string(),
                remote_created_at: 1_000,
                remote_updated_at: 1_000,
            }],
            inline_events: Vec::new(),
            has_next: false,
        }])
        .with_event_pages(vec![RemoteEventPage {
            items: vec![RemoteTimelineEvent {
                remote_event_id: "ev-17".to_string(),
                event_type: "labeled".to_string(),
                actor_login: Some("lin".to_string()),
                actor_avatar_url: None,
                payload_json: "{}".to_string(),
                remote_created_at: 1_100,
            }],
            has_next: false,
        }]);
    let res = sync_project_issues(&harness.connection, harness.project_id, &forge, 10_000)
        .expect("initial sync");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(forge.comment_list_calls().len(), 1);
    assert_eq!(forge.event_list_calls().len(), 1);

    // Same remote_updated_at -> must NOT re-fetch timeline.
    let unchanged_forge = FixedForge::new(vec![issue_a.clone()]);
    let unchanged_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &unchanged_forge,
        20_000,
    )
    .expect("unchanged sync");
    assert_eq!(unchanged_res.outcome, IssueSyncOutcome::Synced);
    assert!(unchanged_forge.comment_list_calls().is_empty());
    assert!(unchanged_forge.event_list_calls().is_empty());

    // remote_updated_at changed -> MUST re-fetch timeline.
    let mut updated_issue_a = issue_a;
    updated_issue_a.updated_at = 2_000;
    let updated_forge = FixedForge::new(vec![updated_issue_a.clone()]);
    let updated_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &updated_forge,
        30_000,
    )
    .expect("updated sync");
    assert_eq!(updated_res.outcome, IssueSyncOutcome::Synced);
    assert_eq!(updated_forge.comment_list_calls().len(), 1);
    assert_eq!(updated_forge.event_list_calls().len(), 1);

    // Timeline fetch failure must NOT be swallowed.
    let mut broken_issue = updated_issue_a;
    broken_issue.updated_at = 3_000;
    let failing_forge =
        FixedForge::new(vec![broken_issue]).with_timeline_error(ForgeIssueError::Offline);
    let fail_res = sync_project_issues(
        &harness.connection,
        harness.project_id,
        &failing_forge,
        40_000,
    )
    .expect("sync returns outcome");
    assert_eq!(fail_res.outcome, IssueSyncOutcome::CacheFailed);
    let sync_err: Option<String> = harness
        .connection
        .query_row(
            "SELECT last_issue_sync_error FROM projects WHERE id = ?1",
            params![harness.project_id],
            |row| row.get(0),
        )
        .expect("sync err");
    assert_eq!(sync_err.as_deref(), Some("offline"));
}

#[test]
fn delivery_marker_claims_local_comment_idempotently_and_gitlab_ops_work() {
    let harness = ready_github_project("all_open", None);
    let forge = FixedForge::new(vec![open_issue(31, "Delivery test")]);
    sync_project_issues(&harness.connection, harness.project_id, &forge, 1_000).expect("seed");
    let issue_id: i64 = harness
        .connection
        .query_row(
            "SELECT issue_id FROM issue_external_refs WHERE external_number = 31",
            [],
            |row| row.get(0),
        )
        .expect("issue_id");
    harness
        .connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
             VALUES (1, 'Codex', 'codex', 'codex', 'project', ?1, 'full-auto', 1, '', '', 0)",
            params![harness.project_id],
        )
        .expect("profile");
    harness
        .connection
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del)
             VALUES (7, ?1, ?2, 1, 'closed', 'none', '/tmp', 'codex', '', '/tmp/l', 1, 1, 0)",
            params![harness.project_id, issue_id],
        )
        .expect("session");
    harness
        .connection
        .execute(
            "INSERT INTO issue_comments (id, issue_id, body, kind, linked_session_id, linked_turn_id, created_at, updated_at)
             VALUES (88, ?1, 'delivery summary', 'delivery', 7, 't-9', 100, 100)",
            params![issue_id],
        )
        .expect("delivery comment");

    let page = RemoteCommentPage {
        items: vec![RemoteTimelineComment {
            remote_comment_id: "rc-88".to_string(),
            author_login: "bot".to_string(),
            author_avatar_url: None,
            body: "> 🤖 RedWhisk\n<!-- redwhisk:delivery session=7 turn=t-9 -->\ndone".to_string(),
            remote_created_at: 200,
            remote_updated_at: 200,
        }],
        inline_events: Vec::new(),
        has_next: false,
    };
    let claim_forge = FixedForge::new(vec![]).with_comment_pages(vec![page.clone()]);
    let first = sync_remote_issue_timeline_with_port(
        &harness.connection,
        issue_id,
        "github",
        None,
        31,
        &claim_forge,
    )
    .expect("first claim");
    assert_eq!(first.claimed_posts, 1);
    assert_eq!(first.comments_changed, 0);

    // Repeat sync must be idempotent (0 new claims).
    let repeat_forge = FixedForge::new(vec![]).with_comment_pages(vec![page]);
    let second = sync_remote_issue_timeline_with_port(
        &harness.connection,
        issue_id,
        "github",
        None,
        31,
        &repeat_forge,
    )
    .expect("repeat claim");
    assert_eq!(second.claimed_posts, 0);

    // GitLab find_issue_by_token, set_state, update_fields, get_issue.
    let gl = GitlabCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (gl_found, gl_find_inv) = with_scripted_forge_output(
        vec![Ok(r#"[{"id":81,"iid":31,"title":"GL","description":"<!-- redwhisk:client_token=gltok -->","state":"opened","web_url":"https://gitlab.example/acme/r/-/issues/31","updated_at":"2026-11-05T10:00:00Z"}]"#.to_string())],
        || gl.find_issue_by_token("gltok"),
    );
    assert_eq!(gl_found.expect("gl find").expect("hit").number, 31);
    assert!(gl_find_inv[0].args.contains(&"--all".to_string()));

    let (gl_state, gl_state_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gl.set_state("31", RemoteTargetState::Closed { reason: None })
    });
    gl_state.expect("gl close");
    assert_eq!(gl_state_inv[0].args, vec!["issue", "close", "31"]);

    let (gl_reopen, gl_reopen_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gl.set_state("31", RemoteTargetState::Open)
    });
    gl_reopen.expect("gl reopen");
    assert_eq!(gl_reopen_inv[0].args, vec!["issue", "reopen", "31"]);

    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (gh_reopen, gh_reopen_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gh.set_state("31", RemoteTargetState::Open)
    });
    gh_reopen.expect("gh reopen");
    assert_eq!(gh_reopen_inv[0].args, vec!["issue", "reopen", "31"]);

    let (gh_created, _) = with_scripted_forge_output(
        vec![
            Ok("https://github.com/acme/redwhisk/issues/99\n".to_string()),
            Ok(r#"{"id":"I_99","number":99,"title":"Tok","body":"<!-- redwhisk:client_token=t99 -->","state":"OPEN","url":"https://github.com/acme/redwhisk/issues/99","labels":[],"assignees":[],"updatedAt":"2026-11-05T10:00:00Z"}"#.to_string()),
        ],
        || {
            gh.create_issue_with_token(&ForgeIssueDraft {
                title: "Tok".to_string(),
                body: "<!-- redwhisk:client_token=t99 -->".to_string(),
                labels: Vec::new(),
                assignees: Vec::new(),
                ..Default::default()
            })
        },
    );
    assert_eq!(gh_created.expect("gh create_issue_with_token").number, 99);

    let (gl_updated, gl_up_inv) = with_scripted_forge_output(
        vec![
            Ok(String::new()),
            Ok(r#"{"id":81,"iid":31,"title":"Updated GL","description":"Desc","state":"opened","web_url":"https://gitlab.example/acme/r/-/issues/31","updated_at":"2026-11-05T11:00:00Z"}"#.to_string()),
        ],
        || gl.update_fields("31", Some("Updated GL"), Some("Desc"), None),
    );
    assert_eq!(gl_updated.expect("gl update").title, "Updated GL");
    assert!(gl_up_inv[0].args.contains(&"update".to_string()));

    // Unknown provider is rejected by remote_timeline.
    assert!(upsert_remote_comments_on_connection(
        &harness.connection,
        issue_id,
        &[RemoteCommentWrite {
            provider: "jira".to_string(),
            remote_comment_id: "j-1".to_string(),
            author_login: "alex".to_string(),
            author_avatar_url: None,
            body: "x".to_string(),
            remote_created_at: 100,
            remote_updated_at: 100,
        }],
    )
    .is_err());
}

#[test]
fn github_ops_key_formats_and_safe_segment_guards_work() {
    let gh = GithubCliForge {
        repo_dir: PathBuf::from("/tmp/redwhisk"),
    };
    let (found, find_inv) = with_scripted_forge_output(
        vec![Ok(r#"[{"id":"I_1","number":128,"title":"T","body":"<!-- redwhisk:client_token=tok1 -->","state":"OPEN","updatedAt":"2026-11-05T10:00:00Z","url":"https://github.com/acme/redwhisk/issues/128","labels":[],"assignees":[]}]"#.to_string())],
        || gh.find_issue_by_token("tok1"),
    );
    assert_eq!(found.expect("find").expect("hit").number, 128);
    assert!(find_inv[0]
        .args
        .iter()
        .any(|a| a.contains("redwhisk:client_token=tok1")));

    let (missing, _) = with_scripted_forge_output(vec![Ok("[]".to_string())], || {
        gh.find_issue_by_token("none")
    });
    assert!(missing.expect("empty").is_none());

    let (state_res, state_inv) = with_scripted_forge_output(vec![Ok(String::new())], || {
        gh.set_state(
            "128",
            RemoteTargetState::Closed {
                reason: Some("not_planned".to_string()),
            },
        )
    });
    state_res.expect("set_state");
    assert!(state_inv[0]
        .args
        .windows(2)
        .any(|w| w == ["--reason", "not_planned"]));

    for key in [
        "128",
        "#128",
        "GH #128",
        "GL #128",
        "https://github.com/a/b/issues/128",
    ] {
        let (fetched, _) = with_scripted_forge_output(
            vec![Ok(r#"{"id":"I_1","number":128,"title":"T","body":"B","state":"OPEN","updatedAt":"2026-11-05T10:00:00Z","url":"https://github.com/acme/redwhisk/issues/128","labels":[],"assignees":[]}"#.to_string())],
            || gh.get_issue(key),
        );
        assert_eq!(fetched.expect("get_issue").number, 128);
    }
    assert_eq!(
        gh.get_issue("").expect_err("empty key"),
        ForgeIssueError::Unparseable
    );
    assert_eq!(
        gh.edit_comment("128", "bad/id", "body", None)
            .expect_err("unsafe id"),
        ForgeIssueError::Unparseable
    );
    assert_eq!(
        classify_host_stderr("comment not found"),
        ForgeIssueError::NotFound
    );

    let (noop_update, noop_inv) = with_scripted_forge_output(
        vec![Ok(r#"{"id":"I_1","number":128,"title":"T","body":"B","state":"OPEN","updatedAt":"2026-11-05T10:00:00Z","url":"https://github.com/acme/redwhisk/issues/128","labels":[],"assignees":[]}"#.to_string())],
        || gh.update_fields("128", None, None, None),
    );
    assert_eq!(noop_update.expect("noop update").number, 128);
    assert_eq!(noop_inv[0].args[1], "view");

    let (updated, update_inv) = with_scripted_forge_output(
        vec![
            Ok(String::new()),
            Ok(r#"{"id":"I_1","number":128,"title":"New T","body":"New B","state":"OPEN","updatedAt":"2026-11-05T11:00:00Z","url":"https://github.com/acme/redwhisk/issues/128","labels":[],"assignees":[]}"#.to_string()),
        ],
        || gh.update_fields("128", Some("New T"), Some("New B"), None),
    );
    assert_eq!(updated.expect("update_fields").title, "New T");
    assert!(update_inv[0].args.contains(&"edit".to_string()));
}
