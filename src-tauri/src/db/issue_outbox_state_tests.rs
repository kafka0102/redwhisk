use rusqlite::Connection;

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::db::migrations::MigrationRunner;

use super::super::seed_project_and_issues;

fn insert_link(
    conn: &Connection,
    issue_id: i64,
    tracker_kind: &str,
    scope: &str,
    key: &str,
) -> i64 {
    IssueLinkRepository::new(conn)
        .insert(&NewIssueLink {
            issue_id,
            project_id: 1,
            tracker_kind,
            tracker_instance: if tracker_kind == "github" {
                "github.com"
            } else {
                "gitlab.com"
            },
            scope,
            external_id: key,
            external_number: Some(issue_id),
            external_key: key,
            external_url: "https://example.invalid/1",
            role: "published",
            sync_status: "synced",
            client_token: None,
            now: 10,
        })
        .unwrap()
}

fn enqueue(
    outbox: &IssueOutboxRepository<'_>,
    issue_id: i64,
    link_id: i64,
    key: &str,
    next: i64,
) -> i64 {
    outbox
        .enqueue_idempotent(&NewOutboxItem {
            issue_id,
            link_id,
            op: "post_comment",
            payload_json: "{\"body\":\"x\"}",
            idempotency_key: key,
            coalesce_key: None,
            next_attempt_at: next,
            now: 10,
        })
        .unwrap()
        .expect("inserted outbox id")
}

#[test]
fn list_due_pending_and_list_for_issue_filter_and_order() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);

    let link_a = insert_link(&conn, 10, "github", "acme/a", "GH #10");
    let link_b = insert_link(&conn, 10, "gitlab", "acme/b", "GL #10");
    let link_other = insert_link(&conn, 11, "github", "acme/c", "GH #11");
    let outbox = IssueOutboxRepository::new(&conn);

    let id_due_late = enqueue(&outbox, 10, link_a, "k-1", 100);
    let id_due_early = enqueue(&outbox, 10, link_a, "k-2", 50);
    let id_future = enqueue(&outbox, 10, link_a, "k-3", 101);
    let id_sent = enqueue(&outbox, 10, link_a, "k-4", 10);
    outbox.mark_sent(id_sent, 20).unwrap();
    let id_link_b = enqueue(&outbox, 10, link_b, "k-5", 10);
    let _id_other = enqueue(&outbox, 11, link_other, "k-6", 10);

    let due = outbox.list_due_pending(link_a, 100, 10).unwrap();
    let due_ids: Vec<i64> = due.into_iter().map(|item| item.id).collect();
    assert_eq!(due_ids, vec![id_due_early, id_due_late]);

    let limited = outbox.list_due_pending(link_a, 100, 1).unwrap();
    assert_eq!(limited.len(), 1);
    assert_eq!(limited[0].id, id_due_early);

    let issue_items = outbox.list_for_issue(10).unwrap();
    let issue_ids: Vec<i64> = issue_items.into_iter().map(|item| item.id).collect();
    assert_eq!(
        issue_ids,
        vec![id_due_late, id_due_early, id_future, id_sent, id_link_b]
    );
}

#[test]
fn mark_sending_sent_and_failed_transition_status_and_counters() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let link_id = insert_link(&conn, 10, "github", "acme/a", "GH #10");
    let outbox = IssueOutboxRepository::new(&conn);

    let id_retry = enqueue(&outbox, 10, link_id, "k-retry", 10);
    let id_dead = enqueue(&outbox, 10, link_id, "k-dead", 10);

    outbox.mark_sending(id_retry, 20).unwrap();
    let sending = outbox.list_for_issue(10).unwrap();
    assert_eq!(sending[0].status, "sending");
    assert_eq!(sending[0].updated_at, 20);

    outbox
        .mark_failed(id_retry, "timeout", 80, false, 30)
        .unwrap();
    let failed = outbox.list_for_issue(10).unwrap();
    assert_eq!(failed[0].status, "failed");
    assert_eq!(failed[0].attempts, 1);
    assert_eq!(failed[0].next_attempt_at, 80);
    assert_eq!(failed[0].last_error.as_deref(), Some("timeout"));
    assert_eq!(failed[0].updated_at, 30);

    outbox.mark_sent(id_retry, 40).unwrap();
    let sent = outbox.list_for_issue(10).unwrap();
    assert_eq!(sent[0].status, "sent");
    assert_eq!(sent[0].last_error, None);
    assert_eq!(sent[0].updated_at, 40);

    outbox.mark_failed(id_dead, "404", 90, true, 50).unwrap();
    let dead = outbox.list_for_issue(10).unwrap();
    assert_eq!(dead[1].status, "dead");
    assert_eq!(dead[1].attempts, 1);
    assert_eq!(dead[1].next_attempt_at, 90);
    assert_eq!(dead[1].last_error.as_deref(), Some("404"));
    assert_eq!(dead[1].updated_at, 50);
}

#[test]
fn pause_read_only_and_resume_only_affect_pending_and_failed() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let link_a = insert_link(&conn, 10, "github", "acme/a", "GH #10");
    let link_b = insert_link(&conn, 10, "gitlab", "acme/b", "GL #10");
    let outbox = IssueOutboxRepository::new(&conn);

    let p_pending = enqueue(&outbox, 10, link_a, "p-1", 10);
    let p_failed = enqueue(&outbox, 10, link_a, "p-2", 10);
    outbox.mark_failed(p_failed, "err", 25, false, 20).unwrap();
    let p_sent = enqueue(&outbox, 10, link_a, "p-3", 10);
    outbox.mark_sent(p_sent, 20).unwrap();
    let p_dead = enqueue(&outbox, 10, link_a, "p-4", 10);
    outbox.mark_failed(p_dead, "dead", 25, true, 20).unwrap();
    let b_pending = enqueue(&outbox, 10, link_b, "p-5", 10);

    assert_eq!(outbox.pause_read_only_for_link(link_a, 50).unwrap(), 2);
    let after_pause = outbox.list_for_issue(10).unwrap();
    assert_eq!(after_pause[0].id, p_pending);
    assert_eq!(after_pause[0].status, "paused_read_only");
    assert_eq!(after_pause[0].updated_at, 50);
    assert_eq!(after_pause[1].status, "paused_read_only");
    assert_eq!(after_pause[1].updated_at, 50);
    assert_eq!(after_pause[2].status, "sent");
    assert_eq!(after_pause[3].status, "dead");
    assert_eq!(after_pause[4].id, b_pending);
    assert_eq!(after_pause[4].status, "pending");

    assert_eq!(outbox.resume_paused_for_link(link_a, 60).unwrap(), 2);
    let after_resume = outbox.list_for_issue(10).unwrap();
    assert_eq!(after_resume[0].status, "pending");
    assert_eq!(after_resume[0].next_attempt_at, 60);
    assert_eq!(after_resume[0].updated_at, 60);
    assert_eq!(after_resume[1].status, "pending");
    assert_eq!(after_resume[1].next_attempt_at, 60);
    assert_eq!(after_resume[2].status, "sent");
    assert_eq!(after_resume[3].status, "dead");
}

#[test]
fn retry_failed_for_issue_supports_single_link_and_all_links() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let link_a = insert_link(&conn, 10, "github", "acme/a", "GH #10");
    let link_b = insert_link(&conn, 10, "gitlab", "acme/b", "GL #10");
    let link_other = insert_link(&conn, 11, "github", "acme/c", "GH #11");
    let outbox = IssueOutboxRepository::new(&conn);

    let a_failed = enqueue(&outbox, 10, link_a, "r-1", 10);
    outbox.mark_failed(a_failed, "e1", 50, false, 20).unwrap();
    let a_dead = enqueue(&outbox, 10, link_a, "r-2", 10);
    outbox.mark_failed(a_dead, "e2", 50, true, 20).unwrap();
    let b_failed = enqueue(&outbox, 10, link_b, "r-3", 10);
    outbox.mark_failed(b_failed, "e3", 50, false, 20).unwrap();
    let other_failed = enqueue(&outbox, 11, link_other, "r-4", 10);
    outbox
        .mark_failed(other_failed, "e4", 50, false, 20)
        .unwrap();

    assert_eq!(
        outbox
            .retry_failed_for_issue(10, Some(link_a), 100)
            .unwrap(),
        1
    );
    let after_single = outbox.list_for_issue(10).unwrap();
    assert_eq!(after_single[0].status, "pending");
    assert_eq!(after_single[0].next_attempt_at, 100);
    assert_eq!(after_single[0].updated_at, 100);
    assert_eq!(after_single[1].status, "dead");
    assert_eq!(after_single[2].status, "failed");

    outbox.mark_failed(a_failed, "e5", 200, false, 110).unwrap();
    assert_eq!(outbox.retry_failed_for_issue(10, None, 300).unwrap(), 2);
    let after_all = outbox.list_for_issue(10).unwrap();
    assert_eq!(after_all[0].status, "pending");
    assert_eq!(after_all[0].next_attempt_at, 300);
    assert_eq!(after_all[1].status, "dead");
    assert_eq!(after_all[2].status, "pending");
    assert_eq!(after_all[2].next_attempt_at, 300);

    let other = outbox.list_for_issue(11).unwrap();
    assert_eq!(other[0].status, "failed");
}

#[test]
fn pause_read_only_pauses_sending_pending_and_failed_without_touching_sent_or_dead() {
    let conn = Connection::open_in_memory().unwrap();
    MigrationRunner::default().run(&conn).unwrap();
    seed_project_and_issues(&conn);
    let link_a = insert_link(&conn, 10, "github", "acme/a", "GH #10");
    let link_b = insert_link(&conn, 10, "gitlab", "acme/b", "GL #10");
    let outbox = IssueOutboxRepository::new(&conn);

    let p_sending = enqueue(&outbox, 10, link_a, "s-1", 10);
    outbox.mark_sending(p_sending, 15).unwrap();
    let _p_pending = enqueue(&outbox, 10, link_a, "s-2", 10);
    let p_failed = enqueue(&outbox, 10, link_a, "s-3", 10);
    outbox.mark_failed(p_failed, "err", 25, false, 20).unwrap();
    let p_sent = enqueue(&outbox, 10, link_a, "s-4", 10);
    outbox.mark_sent(p_sent, 20).unwrap();
    let p_dead = enqueue(&outbox, 10, link_a, "s-5", 10);
    outbox.mark_failed(p_dead, "dead", 25, true, 20).unwrap();
    let b_sending = enqueue(&outbox, 10, link_b, "s-6", 10);
    outbox.mark_sending(b_sending, 15).unwrap();

    assert_eq!(outbox.pause_read_only_for_link(link_a, 50).unwrap(), 3);
    let rows = outbox.list_for_issue(10).unwrap();
    assert_eq!(rows[0].status, "paused_read_only");
    assert_eq!(rows[1].status, "paused_read_only");
    assert_eq!(rows[2].status, "paused_read_only");
    assert_eq!(rows[3].status, "sent");
    assert_eq!(rows[4].status, "dead");
    assert_eq!(rows[5].status, "sending");

    assert_eq!(outbox.resume_paused_for_link(link_a, 60).unwrap(), 3);
    let resumed = outbox.list_for_issue(10).unwrap();
    assert_eq!(resumed[0].status, "pending");
    assert_eq!(resumed[0].next_attempt_at, 60);
    assert_eq!(resumed[1].status, "pending");
    assert_eq!(resumed[2].status, "pending");
    assert_eq!(resumed[3].status, "sent");
    assert_eq!(resumed[4].status, "dead");
    assert_eq!(resumed[5].status, "sending");
}
