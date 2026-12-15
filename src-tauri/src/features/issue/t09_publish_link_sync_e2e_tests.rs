use std::path::Path;

use rusqlite::params;
use serde_json::{json, Value};

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::issue_detail::{
    GetIssueDetailInput, PreviewPublishIssueInput, PublishIssueToRemoteInput,
};

use super::detail_read::read_issue_detail;
use super::github_issue_mirror::with_scripted_forge_output;
use super::link_commands::{preview_publish_issue_to_remote_on, publish_issue_to_remote_on};
use super::link_commands_tests::{seed_issue, seed_origin_link, seed_project_and_source, setup_db};
use super::outbox_tracker::resolve_tracker_port_for_link;
use super::outbox_worker::{drain_outbox_with_startup_recovery, OutboxWorkerHandle};
use super::remote_timeline::load_issue_timeline;
use super::remote_timeline_sync::sync_remote_issue_timeline;
use super::t09_e2e_fixtures::{
    gh_caps, gh_comment_json, gl_note_json, insert_source, now_ms, posted_json, start_run_and_sync,
};

#[test]
fn scenario_5_publish_crash_recovery_claims_by_token_and_backfills_progress() {
    let conn = setup_db();
    let (project_id, source_id) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(
        &conn,
        project_id,
        "running",
        "Publish local issue",
        "Check /Users/alice/secret.rs token ghp_secret123456",
    );
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, run_id, created_at, updated_at)
         VALUES (?1, '> card\n<!-- redwhisk:progress run=1 v=1 -->', 'progress', NULL, 40, 40)",
        params![issue_id],
    )
    .unwrap();
    let comment_id = conn.last_insert_rowid();

    let preview = preview_publish_issue_to_remote_on(
        &conn,
        PreviewPublishIssueInput {
            project_id,
            issue_id,
            source_id,
        },
    )
    .expect("preview");
    assert_eq!(preview.assignees, vec!["octocat".to_string()]);
    assert!(!preview.body.contains("/Users/alice") && !preview.body.contains("ghp_secret123456"));

    let worker = OutboxWorkerHandle::new();
    let link = publish_issue_to_remote_on(
        &conn,
        &worker,
        PublishIssueToRemoteInput {
            project_id,
            issue_id,
            source_id,
            title: preview.title,
            body: preview.body,
            assignees: vec!["octocat".into(), "reviewer".into()],
            labels: vec!["bug".into()],
            backfill_progress_card: true,
        },
    )
    .expect("publish");
    assert_eq!(
        (link.role.as_str(), link.sync_status.as_str()),
        ("published", "creating")
    );

    let client_token: String = conn
        .query_row(
            "SELECT client_token FROM issue_links WHERE id = ?1",
            params![link.id],
            |r| r.get(0),
        )
        .unwrap();
    let outbox = IssueOutboxRepository::new(&conn);
    let create_id = outbox
        .list_for_issue(issue_id)
        .unwrap()
        .into_iter()
        .find(|i| i.op == "create_issue")
        .unwrap()
        .id;
    outbox.mark_sending(create_id, 5_000).unwrap();

    let found_json = json!([{
        "id": "I_456", "number": 456, "title": "Publish local issue",
        "body": format!("Check [REDACTED_PATH]\n\n<!-- redwhisk:client_token={client_token} -->"),
        "state": "OPEN", "url": "https://github.com/acme/redwhisk/issues/456",
        "author": { "login": "octocat" }, "assignees": [{ "login": "octocat" }, { "login": "reviewer" }],
        "labels": [{ "name": "bug" }], "updatedAt": "2026-01-02T00:00:00Z"
    }])
    .to_string();
    let now = now_ms() + 1_000;
    let (res, calls) = with_scripted_forge_output(
        vec![
            Ok(gh_caps(true)),
            Ok(found_json),
            Ok(gh_caps(true)),
            Ok(posted_json("8801", "2026-01-02T00:00:05Z")),
        ],
        || {
            drain_outbox_with_startup_recovery(&conn, now, |l| {
                resolve_tracker_port_for_link(&conn, l)
            })
        },
    );
    let summary = res.expect("recovery drain");
    assert_eq!((summary.sent, summary.failed), (2, 0));
    assert!(!calls
        .iter()
        .any(|c| c.args.starts_with(&["issue".into(), "create".into()])));
    assert!(calls.iter().any(|c| {
        c.args.starts_with(&["issue".into(), "list".into()])
            && c.args
                .iter()
                .any(|a| a.contains(&format!("redwhisk:client_token={client_token}")))
    }));
    assert!(calls.iter().any(|c| {
        c.args
            .iter()
            .any(|a| a == "repos/acme/redwhisk/issues/456/comments")
            && c.args
                .iter()
                .any(|a| a.contains("<!-- redwhisk:progress run=1 v=1 -->"))
    }));

    let updated = IssueLinkRepository::new(&conn)
        .find_by_id(link.id)
        .unwrap()
        .unwrap();
    assert_eq!(
        (updated.sync_status.as_str(), updated.external_number),
        ("synced", Some(456))
    );
    let legacy_num: i64 = conn
        .query_row(
            "SELECT external_number FROM issue_external_refs WHERE issue_id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(legacy_num, 456);
    assert_eq!(
        outbox
            .find_comment_remote_post(comment_id, link.id)
            .unwrap()
            .as_deref(),
        Some("8801")
    );
    let detail = read_issue_detail(
        &conn,
        &GetIssueDetailInput {
            project_id,
            issue_id,
        },
    )
    .unwrap();
    assert_eq!(detail.links[0].pending_outbox_count, 0);
}

#[test]
fn scenario_6_github_and_gitlab_paginated_comments_edits_echoback_and_avatars() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, true);
    insert_source(
        &conn,
        project_id,
        "gitlab",
        "gitlab.internal",
        "team/mirror",
        "card_plus_milestones",
    );
    let issue_id = seed_issue(&conn, project_id, "running", "Timeline", "body");
    let gh_link_id = seed_origin_link(&conn, project_id, issue_id, 128);
    conn.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number,
            external_key, external_url, role, sync_status, created_at, updated_at
         ) VALUES (?1, ?2, 'gitlab', 'gitlab.internal', 'team/mirror', 'GL_7', 7, 'GL #7',
          'http://gitlab.internal:8080/team/mirror/-/issues/7', 'mirror', 'synced', 10, 10)",
        params![issue_id, project_id],
    )
    .unwrap();
    let gl_link_id = conn.last_insert_rowid();
    conn.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (1, 'Codex', 'codex', 'codex', 'project', ?1, 'full-auto', 1, '', '', 0)", params![project_id]).unwrap();
    conn.execute("INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, number, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del) VALUES (20, ?1, ?2, 1, 1, 'closed', 'none', '/tmp', 'codex', '', '/tmp/20.log', 1, 1, 0)", params![project_id, issue_id]).unwrap();
    let run_id = start_run_and_sync(&conn, project_id, issue_id, 10);
    let progress_cid: i64 = conn.query_row("SELECT id FROM issue_comments WHERE issue_id = ?1 AND run_id = ?2 AND kind = 'progress'", params![issue_id, run_id], |r| r.get(0)).unwrap();
    conn.execute("INSERT INTO issue_comments (id, issue_id, body, kind, linked_session_id, linked_turn_id, created_at, updated_at) VALUES (302, ?1, 'done\n\n<!-- redwhisk:delivery session=20 turn=t-20 -->', 'delivery', 20, 't-20', 20, 20)", params![issue_id]).unwrap();

    let gh_p1: Vec<Value> = (1..=100)
        .map(|i| {
            gh_comment_json(
                i,
                &format!("gh-{i}"),
                &format!("u{i}"),
                "2026-01-01T00:00:00Z",
            )
        })
        .collect();
    let gh_p2 = json!([
        gh_comment_json(101, "gh-101", "maya", "2026-01-01T00:01:00Z"),
        gh_comment_json(102, "gh-102", "lin", "2026-01-01T00:02:00Z"),
        gh_comment_json(103, "gh-103-initial", "alex", "2026-01-01T00:03:00Z"),
        gh_comment_json(
            104,
            &format!("> bot\n<!-- redwhisk:progress run={run_id} v=1 -->"),
            "bot",
            "2026-01-01T00:04:00Z"
        ),
        gh_comment_json(
            105,
            "summary\n<!-- redwhisk:delivery session=20 turn=t-20 -->",
            "bot",
            "2026-01-01T00:05:00Z"
        ),
    ]);
    let (gh_stats, gh_inv) = with_scripted_forge_output(
        vec![
            Ok(Value::Array(gh_p1).to_string()),
            Ok(gh_p2.to_string()),
            Ok("[]".into()),
        ],
        || {
            sync_remote_issue_timeline(
                &conn,
                project_id,
                issue_id,
                "github",
                Path::new("/tmp"),
                128,
            )
        },
    );
    let gh_stats = gh_stats.expect("gh sync");
    assert_eq!(
        (gh_stats.comments_changed, gh_stats.claimed_posts),
        (103, 2)
    );
    assert!(gh_inv[1].args.iter().any(|a| a.contains("&page=2")));
    let outbox = IssueOutboxRepository::new(&conn);
    assert_eq!(
        outbox
            .find_comment_remote_post(progress_cid, gh_link_id)
            .unwrap()
            .as_deref(),
        Some("104")
    );
    assert_eq!(
        outbox
            .find_comment_remote_post(302, gh_link_id)
            .unwrap()
            .as_deref(),
        Some("105")
    );

    let gh_edited = json!([gh_comment_json(
        103,
        "gh-103-edited",
        "alex",
        "2026-01-01T00:10:00Z"
    )]);
    let (gh_inc, gh_inc_inv) =
        with_scripted_forge_output(vec![Ok(gh_edited.to_string()), Ok("[]".into())], || {
            sync_remote_issue_timeline(
                &conn,
                project_id,
                issue_id,
                "github",
                Path::new("/tmp"),
                128,
            )
        });
    assert_eq!(gh_inc.unwrap().comments_changed, 1);
    assert!(gh_inc_inv[0].args.iter().any(|a| a.contains("&since=")));

    let gl_p1: Vec<Value> = (1001..=1100)
        .map(|i| gl_note_json(i, false, &format!("gl-{i}"), "gluser", "/uploads/u.png"))
        .collect();
    let gl_p2 = json!([
        gl_note_json(1101, false, "gl-1101", "gl2", "/uploads/gl2.png"),
        gl_note_json(1102, false, "gl-1102", "gl3", "/uploads/gl3.png"),
        gl_note_json(
            1103,
            false,
            &format!("<!-- redwhisk:progress run={run_id} v=1 -->"),
            "bot",
            "/uploads/b.png"
        ),
        gl_note_json(1104, true, "assigned to @gl2", "gl2", "/uploads/gl2.png"),
        gl_note_json(1105, false, "gl-1105", "gl5", "/uploads/gl5.png"),
    ]);
    let (gl_stats, gl_inv) = with_scripted_forge_output(
        vec![Ok(Value::Array(gl_p1).to_string()), Ok(gl_p2.to_string())],
        || sync_remote_issue_timeline(&conn, project_id, issue_id, "gitlab", Path::new("/tmp"), 7),
    );
    let gl_stats = gl_stats.expect("gl sync");
    assert_eq!(
        (
            gl_stats.comments_changed,
            gl_stats.events_changed,
            gl_stats.claimed_posts
        ),
        (103, 1, 1)
    );
    assert!(gl_inv[1].args.iter().any(|a| a.contains("&page=2")));
    assert_eq!(
        outbox
            .find_comment_remote_post(progress_cid, gl_link_id)
            .unwrap()
            .as_deref(),
        Some("1103")
    );

    let (edited_body, edited_ts): (String, i64) = conn.query_row("SELECT body, remote_updated_at FROM issue_remote_comments WHERE issue_id = ?1 AND remote_comment_id = '103'", params![issue_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(edited_body, "gh-103-edited");
    assert!(edited_ts > 1_767_225_780_000);
    let remote_total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_remote_comments WHERE issue_id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(remote_total, 206);
    let timeline = load_issue_timeline(&conn, issue_id).unwrap();
    let gl_entry = timeline
        .entries
        .iter()
        .find(|e| e.comment_body.as_deref() == Some("gl-1105"))
        .unwrap();
    assert_eq!(
        gl_entry.actor.avatar_url.as_deref(),
        Some("http://gitlab.internal:8080/uploads/gl5.png")
    );
}
