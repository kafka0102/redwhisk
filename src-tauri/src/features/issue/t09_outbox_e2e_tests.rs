use rusqlite::Connection;
use serde_json::json;

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::migrations::MigrationRunner;
use crate::features::workflow::engine::{
    apply_human_gate_decision, complete_interactive_node, submit_gate_result,
    CompleteInteractiveNodeInput, GateDecisionInput, HumanGateAction, SubmitGateResultInput,
};
use crate::types::issue_detail::LinkExistingRemoteIssueInput;

use super::github_issue_mirror::{with_scripted_forge_output, ForgeInvocation, ForgeIssueError};
use super::link_commands::link_existing_remote_issue_on;
use super::t09_e2e_fixtures::{
    drain_scripted, gh_caps, gl_caps, insert_source, now_ms, posted_json, start_run_and_sync,
    step_and_sync,
};

fn milestone_outputs(count_per_link: usize, ts: &str) -> Vec<Result<String, ForgeIssueError>> {
    let mut out = Vec::new();
    for (is_gl, cap) in [(false, gh_caps(true)), (true, gl_caps(30))] {
        for i in 0..count_per_link {
            let id = if i == 0 && !is_gl {
                "5001".to_string()
            } else if i == 0 {
                "6001".to_string()
            } else if is_gl {
                format!("60{i}")
            } else {
                format!("50{i}")
            };
            out.push(Ok(cap.clone()));
            out.push(Ok(posted_json(&id, ts)));
        }
    }
    out
}

#[test]
fn scenario_1_multi_link_backfill_and_workflow_progress_card_with_milestones() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    MigrationRunner::runner_skipping(&["0079_unified_issue_links_sources_and_outbox"])
        .run(&conn)
        .unwrap();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_source_mode)
         VALUES (1, 'RedWhisk', '/tmp', 1, 1, 'mixed')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, login, cli_installed, cli_authenticated, auth_status, checked_at
         ) VALUES (1, 'github', 'https://github.com', 'acme/redwhisk', 'octocat', 1, 1, 'ready', 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del)
         VALUES (10, 1, 128, 'Multi-link flow', 'desc', 'running', 'remote', 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_updated_at, synced_at, sync_status
         ) VALUES (10, 1, 'github', 'github.com', 'acme/redwhisk', 'GH_128', 128,
          'https://github.com/acme/redwhisk/issues/128', 'open', 50, 60, 'synced')",
        [],
    )
    .unwrap();
    MigrationRunner::default().run(&conn).unwrap();

    let gl_source = insert_source(
        &conn,
        1,
        "gitlab",
        "gitlab.example.com",
        "team/mirror",
        "card_plus_milestones",
    );
    let gl_view = json!({
        "id": 700, "iid": 7, "title": "Mirror", "description": "m",
        "state": "opened", "web_url": "https://gitlab.example.com/team/mirror/-/issues/7",
        "updated_at": "2026-01-01T00:00:00Z"
    })
    .to_string();
    let (mirror, _) =
        with_scripted_forge_output(vec![Ok(gl_view), Ok(gl_caps(30)), Ok("[]".into())], || {
            link_existing_remote_issue_on(
                &conn,
                LinkExistingRemoteIssueInput {
                    project_id: 1,
                    issue_id: 10,
                    source_id: gl_source,
                    remote_ref_or_url: "#7".into(),
                    conflict_strategy: "manual_push".into(),
                },
            )
        });
    assert_eq!(mirror.unwrap().role, "mirror");
    let links = IssueLinkRepository::new(&conn).list_for_issue(10).unwrap();
    assert_eq!(
        (links[0].role.as_str(), links[1].role.as_str()),
        ("origin", "mirror")
    );

    let base_now = now_ms();
    let run_id = start_run_and_sync(&conn, 1, 10, base_now);
    let (s0, c0) = drain_scripted(
        &conn,
        base_now + 1_000,
        milestone_outputs(1, "2026-01-01T00:01:00Z"),
    );
    assert_eq!(s0.sent, 2);

    step_and_sync(&conn, run_id, |s| {
        complete_interactive_node(
            s,
            CompleteInteractiveNodeInput {
                node_id: "n0".into(),
                summary: Some("Plan /Users/alice/secret/file.rs ghp_secret123456".into()),
                now_ms: base_now + 2_000,
            },
        )
        .unwrap()
    });
    let (s1, c1) = drain_scripted(
        &conn,
        base_now + 3_000,
        milestone_outputs(1, "2026-01-01T00:02:00Z"),
    );
    assert_eq!(s1.sent, 2);

    step_and_sync(&conn, run_id, |s| {
        submit_gate_result(
            s,
            SubmitGateResultInput {
                node_id: "n1".into(),
                attempt: 1,
                decision: GateDecisionInput::Pass,
                summary: "Built /Users/alice/build.log".into(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
                now_ms: base_now + 4_000,
            },
        )
        .unwrap()
    });
    let (s2, c2) = drain_scripted(
        &conn,
        base_now + 5_000,
        milestone_outputs(3, "2026-01-01T00:03:00Z"),
    );
    assert_eq!(s2.sent, 6);

    step_and_sync(&conn, run_id, |s| {
        apply_human_gate_decision(
            s,
            HumanGateAction::RejectTo {
                target_node_id: "n0".into(),
                reason: Some("Fix /Users/alice/x token sk-1234567890abcdef".into()),
            },
            base_now + 6_000,
        )
        .unwrap()
    });
    let (s3, c3) = drain_scripted(
        &conn,
        base_now + 7_000,
        milestone_outputs(3, "2026-01-01T00:04:00Z"),
    );
    assert_eq!(s3.sent, 6);

    step_and_sync(&conn, run_id, |s| {
        complete_interactive_node(
            s,
            CompleteInteractiveNodeInput {
                node_id: "n0".into(),
                summary: Some("Replanned".into()),
                now_ms: base_now + 8_000,
            },
        )
        .unwrap()
    });
    step_and_sync(&conn, run_id, |s| {
        submit_gate_result(
            s,
            SubmitGateResultInput {
                node_id: "n1".into(),
                attempt: 2,
                decision: GateDecisionInput::Pass,
                summary: "Rebuilt".into(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
                now_ms: base_now + 9_000,
            },
        )
        .unwrap()
    });
    step_and_sync(&conn, run_id, |s| {
        apply_human_gate_decision(
            s,
            HumanGateAction::Approve {
                node_id: "n2".into(),
                reason: Some("LGTM".into()),
            },
            base_now + 10_000,
        )
        .unwrap()
    });
    let (s4, c4) = drain_scripted(
        &conn,
        base_now + 11_000,
        milestone_outputs(5, "2026-01-01T00:07:00Z"),
    );
    assert_eq!(s4.sent, 10);

    let card_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_comments WHERE issue_id = 10 AND kind = 'progress'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(card_count, 1);

    let all_calls: Vec<ForgeInvocation> = [c0, c1, c2, c3, c4].concat();
    let gh_edits = all_calls
        .iter()
        .filter(|c| {
            c.program == "gh"
                && c.args.iter().any(|a| a == "PATCH")
                && c.args.iter().any(|a| a.contains("comments/5001"))
        })
        .count();
    let gl_edits = all_calls
        .iter()
        .filter(|c| {
            c.program == "glab"
                && c.args.iter().any(|a| a == "PUT")
                && c.args.iter().any(|a| a.contains("notes/6001"))
        })
        .count();
    assert_eq!((gh_edits, gl_edits), (4, 4));
    for call in &all_calls {
        let joined = call.args.join(" ");
        assert!(
            !joined.contains("/Users/alice")
                && !joined.contains("ghp_secret123456")
                && !joined.contains("sk-1234567890abcdef"),
            "secret leaked: {joined}"
        );
    }
    assert!(all_calls
        .iter()
        .any(|c| c.args.iter().any(|a| a.contains("[gate_waiting]"))));
    assert!(all_calls
        .iter()
        .any(|c| c.args.iter().any(|a| a.contains("[rework]"))));
    assert!(all_calls
        .iter()
        .any(|c| c.args.iter().any(|a| a.contains("[run_finished]"))));
}
