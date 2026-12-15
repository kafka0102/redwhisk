use rusqlite::params;

use super::completion::merge_writeback::write_back_merged_change_request_from_repo;
use super::completion::writeback_store::after_local_completion;
use super::detail_read::read_issue_detail;
use super::github_issue_mirror::{
    with_scripted_forge_output, with_simulated_forge_failure, ForgeIssueError,
};
use super::link_commands::{
    push_issue_text_to_remote_on, refresh_issue_link_capabilities_on, retry_issue_link_outbox_on,
    unlink_issue_link_on,
};
use super::link_commands_tests::{seed_issue, seed_origin_link, seed_project_and_source, setup_db};
use super::outbox_worker::OutboxWorkerHandle;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::issue_completion::CloseoutAction;
use crate::types::issue_detail::{
    GetIssueDetailInput, PushIssueTextToRemoteInput, RefreshIssueLinkCapabilitiesInput,
    RetryIssueLinkOutboxInput, UnlinkIssueLinkInput,
};

#[test]
fn pr_merge_writeback_reads_close_on_pr_merge_and_enqueues_outbox_without_blocking() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, false);
    let issue_id = seed_issue(&conn, project_id, "completed", "Fix bug", "body");
    seed_origin_link(&conn, project_id, issue_id, 101);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Delivery summary', 'delivery', 30, 30)",
        params![issue_id],
    ).expect("comment");
    conn.execute(
        "INSERT INTO change_requests (project_id, provider, host, repo, external_id, number, url, title, state, source_branch, target_branch, remote_updated_at, synced_at)
         VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 'pr-1', 1, 'https://github.com/acme/redwhisk/pull/1', 'PR', 'merged', 'feat', 'main', 30, 30)",
        params![project_id],
    ).expect("cr");
    let cr_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO change_request_issue_links (change_request_id, issue_id, link_kind, created_at) VALUES (?1, ?2, 'closing', 1)",
        params![cr_id, issue_id],
    ).expect("cr link");

    let (res, inv) = with_simulated_forge_failure(ForgeIssueError::Offline, || {
        write_back_merged_change_request_from_repo(&conn, cr_id)
    });
    res.expect("offline merge writeback must succeed via outbox");
    assert!(inv.is_empty());

    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("outbox");
    assert!(!items.iter().any(|item| item.op == "set_state"));
    assert!(items.iter().any(|item| item.op == "post_comment"));

    conn.execute(
        "UPDATE projects SET issue_writeback_close_on_pr_merge = 1 WHERE id = ?1",
        params![project_id],
    )
    .expect("enable");
    write_back_merged_change_request_from_repo(&conn, cr_id).expect("enqueue close");
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(issue_id)
        .expect("outbox");
    assert!(items.iter().any(|item| item.op == "set_state"));
}

#[test]
fn local_completion_enqueues_outbox_offline_and_populates_detail_links() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(&conn, project_id, "completed", "Ship feature", "details");
    seed_origin_link(&conn, project_id, issue_id, 202);
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, kind, created_at, updated_at) VALUES (?1, 'Progress summary', 'progress', 30, 30)",
        params![issue_id],
    ).expect("progress");

    let (res, inv) = with_simulated_forge_failure(ForgeIssueError::Offline, || {
        after_local_completion(
            &conn,
            issue_id,
            "/tmp/app",
            None,
            Some(CloseoutAction::MergeToBase),
        )
    });
    res.expect("local completion must not fail when offline");
    assert!(inv.is_empty());

    let detail = read_issue_detail(
        &conn,
        &GetIssueDetailInput {
            project_id,
            issue_id,
        },
    )
    .expect("detail");
    assert_eq!(detail.links.len(), 1);
    assert_eq!(detail.links[0].pending_outbox_count, 2);
    assert_eq!(detail.available_sources.len(), 1);
}

#[test]
fn push_text_refresh_capabilities_unlink_and_retry_target_link() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(&conn, project_id, "backlog", "Local", "Local body");
    let link_a = seed_origin_link(&conn, project_id, issue_id, 301);
    conn.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number,
            external_key, external_url, role, text_sync, sync_status, created_at, updated_at
         ) VALUES (?1, ?2, 'gitlab', 'gitlab.com', 'acme/redwhisk', 'GL_302', 302, 'GL #302', 'https://gitlab.com/acme/redwhisk/-/issues/302', 'mirror', 'manual_push', 'read_only', 10, 10)",
        params![issue_id, project_id],
    ).expect("link b");
    let link_b = conn.last_insert_rowid();
    conn.execute("UPDATE issue_links SET sync_status = 'read_only', text_sync = 'manual_push', remote_revision = 'rev-1' WHERE id = ?1", params![link_a]).expect("ro");
    conn.execute(
        "INSERT INTO issue_sync_outbox (issue_id, link_id, op, payload_json, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES (?1, ?2, 'post_comment', '{}', 'k1', 'paused_read_only', 0, 0, 1, 1),
                (?1, ?2, 'post_comment', '{}', 'k_fail', 'failed', 1, 999999, 1, 1),
                (?1, ?3, 'post_comment', '{}', 'k2', 'paused_read_only', 0, 0, 1, 1)",
        params![issue_id, link_a, link_b],
    ).expect("outbox");

    let worker = OutboxWorkerHandle::new();
    let (res, _) = with_scripted_forge_output(
        vec![Ok(r#"{"permissions":{"push":true,"triage":true}}"#.into())],
        || {
            refresh_issue_link_capabilities_on(
                &conn,
                &worker,
                RefreshIssueLinkCapabilitiesInput {
                    project_id,
                    issue_id,
                    link_id: link_a,
                },
            )
        },
    );
    assert_eq!(res.expect("refresh").sync_status, "synced");
    let detail = read_issue_detail(
        &conn,
        &GetIssueDetailInput {
            project_id,
            issue_id,
        },
    )
    .expect("detail");
    assert_eq!(
        detail
            .links
            .iter()
            .find(|l| l.id == link_b)
            .expect("b")
            .sync_status,
        "read_only"
    );

    let remote_301 = r#"{"id":"ID_301","number":301,"url":"https://github.com/acme/redwhisk/issues/301","title":"Remote","body":"B","state":"OPEN","updatedAt":"2026-02-02T00:00:00Z","author":null,"assignees":[],"labels":[]}"#;
    let (conflict, _) = with_scripted_forge_output(vec![Ok(remote_301.into())], || {
        push_issue_text_to_remote_on(
            &conn,
            PushIssueTextToRemoteInput {
                project_id,
                issue_id,
                link_id: link_a,
                expected_rev: Some("rev-old".into()),
                force_overwrite: false,
            },
        )
    });
    assert_eq!(
        conflict.expect_err("conflict").reason.as_deref(),
        Some("issueLinkRevisionConflict")
    );

    let (forced, _) = with_scripted_forge_output(
        vec![
            Ok(remote_301.into()),
            Ok(String::new()),
            Ok(remote_301.into()),
        ],
        || {
            push_issue_text_to_remote_on(
                &conn,
                PushIssueTextToRemoteInput {
                    project_id,
                    issue_id,
                    link_id: link_a,
                    expected_rev: Some("rev-old".into()),
                    force_overwrite: true,
                },
            )
        },
    );
    assert!(forced.expect("forced").remote_revision.is_some());

    retry_issue_link_outbox_on(
        &conn,
        &worker,
        RetryIssueLinkOutboxInput {
            project_id,
            issue_id,
            link_id: Some(link_a),
        },
    )
    .expect("retry");
    unlink_issue_link_on(
        &conn,
        UnlinkIssueLinkInput {
            project_id,
            issue_id,
            link_id: link_a,
        },
    )
    .expect("unlink");
    let remaining = read_issue_detail(
        &conn,
        &GetIssueDetailInput {
            project_id,
            issue_id,
        },
    )
    .expect("detail");
    assert_eq!(remaining.links.len(), 1);
    assert_eq!(remaining.links[0].id, link_b);
}

#[test]
fn link_management_commands_reject_missing_link_ids() {
    let conn = setup_db();
    let (project_id, _) = seed_project_and_source(&conn, true, true);
    let issue_id = seed_issue(&conn, project_id, "backlog", "Local", "Local body");
    let worker = OutboxWorkerHandle::new();

    assert_eq!(
        refresh_issue_link_capabilities_on(
            &conn,
            &worker,
            RefreshIssueLinkCapabilitiesInput {
                project_id,
                issue_id,
                link_id: 999_999,
            },
        )
        .expect_err("missing link refresh")
        .reason
        .as_deref(),
        Some("issueLinkNotFound")
    );
    assert_eq!(
        retry_issue_link_outbox_on(
            &conn,
            &worker,
            RetryIssueLinkOutboxInput {
                project_id,
                issue_id,
                link_id: Some(999_999),
            },
        )
        .expect_err("missing link retry")
        .reason
        .as_deref(),
        Some("issueLinkNotFound")
    );
    assert_eq!(
        unlink_issue_link_on(
            &conn,
            UnlinkIssueLinkInput {
                project_id,
                issue_id,
                link_id: 999_999,
            },
        )
        .expect_err("missing link unlink")
        .reason
        .as_deref(),
        Some("issueLinkNotFound")
    );
}
