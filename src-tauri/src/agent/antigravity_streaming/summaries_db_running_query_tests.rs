//! `conversation_summaries.db` 索引感知运行态后代查询回归测试。

use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use super::running_query::{
    has_exempt_running_index, has_running_parent_descendant_via_exempt_index,
    has_running_spawned_descendant, DIRECT_SPAWNED_QUERY, EXEMPT_PARENT_CANDIDATES_QUERY,
    EXEMPT_SPAWNED_CANDIDATES_QUERY,
};
use crate::agent::antigravity_streaming::idle_turn_reconcile::has_running_spawned_descendant_on_conn;

const INDEXED_SCHEMA: &str = "
CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    step_count INTEGER NOT NULL DEFAULT 0,
    last_modified_time DATETIME NOT NULL DEFAULT '',
    workspace_uris TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    project_id TEXT NOT NULL DEFAULT '',
    agent_name TEXT NOT NULL DEFAULT '',
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    nesting_depth INTEGER NOT NULL DEFAULT 0,
    not_fully_idle NUMERIC NOT NULL DEFAULT 0,
    killed NUMERIC NOT NULL DEFAULT 0,
    pinned NUMERIC NOT NULL DEFAULT 0,
    coordinator NUMERIC NOT NULL DEFAULT 0,
    has_waiting_steps NUMERIC NOT NULL DEFAULT 0,
    spawner_conversation_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_conversation_summaries_spawner_recency
    ON conversation_summaries (spawner_conversation_id, last_modified_time DESC, conversation_id ASC)
    WHERE spawner_conversation_id != '';
CREATE INDEX idx_conversation_summaries_exempt_recency
    ON conversation_summaries (last_modified_time DESC, conversation_id ASC)
    WHERE (pinned = 1 OR coordinator = 1 OR (has_waiting_steps = 1 OR (killed = 0 AND (not_fully_idle = 1 OR status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING')))));
";

fn create_indexed_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory sqlite");
    conn.execute_batch(INDEXED_SCHEMA)
        .expect("create indexed schema");
    conn
}

fn insert_row(
    conn: &Connection,
    id: &str,
    parent_id: &str,
    spawner_id: &str,
    status: &str,
    not_fully_idle: i64,
    killed: i64,
) {
    conn.execute(
        "INSERT INTO conversation_summaries (
            conversation_id, parent_conversation_id, spawner_conversation_id, status, not_fully_idle, killed
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, parent_id, spawner_id, status, not_fully_idle, killed],
    )
    .expect("insert summary row");
}

fn explain_plan(conn: &Connection, sql: &str, with_root_param: bool) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare explain");
    let mapper = |row: &rusqlite::Row<'_>| row.get::<_, String>(3);
    let rows = if with_root_param {
        stmt.query_map(params!["root-hot"], mapper)
    } else {
        stmt.query_map([], mapper)
    };
    rows.expect("query explain")
        .map(|entry| entry.expect("detail"))
        .collect()
}

#[test]
fn query_plans_hit_partial_indexes_without_full_table_scan() {
    let conn = create_indexed_db();
    assert!(has_exempt_running_index(&conn));

    let direct_plan = explain_plan(&conn, DIRECT_SPAWNED_QUERY, true);
    assert!(
        direct_plan
            .iter()
            .any(|line| line.contains("idx_conversation_summaries_spawner_recency")),
        "expected spawner partial index, got {direct_plan:?}"
    );
    assert!(
        !direct_plan
            .iter()
            .any(|line| line.starts_with("SCAN conversation_summaries")
                && !line.contains("USING INDEX")),
        "unexpected full table scan in {direct_plan:?}"
    );

    for (name, sql) in [
        ("exempt_spawned", EXEMPT_SPAWNED_CANDIDATES_QUERY),
        ("exempt_parent", EXEMPT_PARENT_CANDIDATES_QUERY),
    ] {
        let plan = explain_plan(&conn, sql, false);
        assert!(
            plan.iter()
                .any(|line| line.contains("idx_conversation_summaries_exempt_recency")),
            "expected exempt partial index for {name}, got {plan:?}"
        );
        assert!(
            !plan
                .iter()
                .any(|line| line.contains("SCAN conversation_summaries")
                    && !line.contains("USING INDEX")),
            "unexpected full table scan for {name}: {plan:?}"
        );
    }
}

#[test]
fn spawned_descendant_query_avoids_quadratic_scan_on_indexed_db() {
    let conn = create_indexed_db();
    insert_row(&conn, "root-hot", "", "", "CASCADE_RUN_STATUS_IDLE", 1, 0);
    conn.execute_batch("BEGIN").expect("begin seed");
    for i in 0..150 {
        insert_row(
            &conn,
            &format!("spawn-{i}"),
            "",
            "root-hot",
            "CASCADE_RUN_STATUS_IDLE",
            0,
            0,
        );
    }
    for i in 0..3_000 {
        insert_row(
            &conn,
            &format!("noise-{i}"),
            "",
            "",
            "CASCADE_RUN_STATUS_IDLE",
            0,
            0,
        );
    }
    conn.execute_batch("COMMIT").expect("commit seed");

    let start = Instant::now();
    let running = has_running_spawned_descendant_on_conn(&conn, "root-hot");
    let elapsed = start.elapsed();

    assert!(!running);
    assert!(
        elapsed < Duration::from_millis(50),
        "expected indexed spawned query < 50ms, got {elapsed:?}"
    );
}

#[test]
fn spawned_descendant_query_handles_direct_nested_depth_cycles_killed_and_self_ref() {
    let conn = create_indexed_db();
    insert_row(
        &conn,
        "root-self",
        "root-self",
        "root-self",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    assert!(!has_running_spawned_descendant(&conn, "root-self", 16));

    // Direct running child and killed child.
    insert_row(
        &conn,
        "direct-killed",
        "",
        "root-k",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        1,
    );
    assert!(!has_running_spawned_descendant(&conn, "root-k", 16));
    insert_row(
        &conn,
        "direct-run",
        "",
        "root-d",
        "CASCADE_RUN_STATUS_IDLE",
        1,
        0,
    );
    assert!(has_running_spawned_descendant(&conn, "root-d", 16));

    // Nested chain via spawner and parent: depth 16 matches, depth 17 is truncated.
    insert_row(
        &conn,
        "c-1",
        "",
        "root-chain",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    for depth in 2..=17 {
        let prev = format!("c-{}", depth - 1);
        let id = format!("c-{depth}");
        let (parent, spawner) = if depth % 2 == 0 {
            (prev.as_str(), "")
        } else {
            ("", prev.as_str())
        };
        insert_row(&conn, &id, parent, spawner, "CASCADE_RUN_STATUS_IDLE", 0, 0);
    }
    assert!(!has_running_spawned_descendant(&conn, "root-chain", 16));

    conn.execute(
        "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING', not_fully_idle = 1 WHERE conversation_id = 'c-17'",
        [],
    )
    .expect("mark c-17 running");
    assert!(!has_running_spawned_descendant(&conn, "root-chain", 16));

    conn.execute(
        "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING', not_fully_idle = 1 WHERE conversation_id = 'c-16'",
        [],
    )
    .expect("mark c-16 running");
    assert!(has_running_spawned_descendant(&conn, "root-chain", 16));

    // Cycle among idle nodes with a running unrelated cycle terminates cleanly.
    insert_row(&conn, "cyc-1", "cyc-2", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    insert_row(
        &conn,
        "cyc-2",
        "cyc-1",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    assert!(!has_running_spawned_descendant(&conn, "root-k", 16));
}

#[test]
fn parent_descendant_exempt_helper_handles_missing_index_depth_and_cycles() {
    let no_idx = Connection::open_in_memory().expect("open no-idx");
    no_idx
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                parent_conversation_id TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT '',
                not_fully_idle INTEGER NOT NULL DEFAULT 0,
                killed INTEGER NOT NULL DEFAULT 0
            );",
        )
        .expect("create table");
    assert!(!has_exempt_running_index(&no_idx));
    assert_eq!(
        has_running_parent_descendant_via_exempt_index(&no_idx, "root", 16),
        None
    );

    // Without exempt index, spawned helper falls back to single scan and still finds nested runner.
    let no_idx_spawner = Connection::open_in_memory().expect("open no-idx spawner");
    no_idx_spawner
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                parent_conversation_id TEXT NOT NULL DEFAULT '',
                spawner_conversation_id TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT '',
                not_fully_idle INTEGER NOT NULL DEFAULT 0,
                killed INTEGER NOT NULL DEFAULT 0
            );",
        )
        .expect("create spawner table");
    insert_row(
        &no_idx_spawner,
        "s1",
        "",
        "root-fb",
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
    );
    insert_row(
        &no_idx_spawner,
        "s2",
        "s1",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    assert!(has_running_spawned_descendant(
        &no_idx_spawner,
        "root-fb",
        16
    ));

    let conn = create_indexed_db();
    insert_row(&conn, "p-root", "", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    for depth in 1..=17 {
        let parent = if depth == 1 {
            "p-root".to_string()
        } else {
            format!("p-{}", depth - 1)
        };
        insert_row(
            &conn,
            &format!("p-{depth}"),
            &parent,
            "",
            "CASCADE_RUN_STATUS_IDLE",
            0,
            0,
        );
    }
    assert_eq!(
        has_running_parent_descendant_via_exempt_index(&conn, "p-root", 16),
        Some(false)
    );
    conn.execute(
        "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING', not_fully_idle = 1 WHERE conversation_id = 'p-17'",
        [],
    )
    .expect("mark p-17 running");
    assert_eq!(
        has_running_parent_descendant_via_exempt_index(&conn, "p-root", 16),
        Some(false)
    );
    conn.execute(
        "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING', not_fully_idle = 1 WHERE conversation_id = 'p-16'",
        [],
    )
    .expect("mark p-16 running");
    assert_eq!(
        has_running_parent_descendant_via_exempt_index(&conn, "p-root", 16),
        Some(true)
    );

    insert_row(
        &conn,
        "pc-1",
        "pc-2",
        "",
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
    );
    insert_row(&conn, "pc-2", "pc-1", "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    assert_eq!(
        has_running_parent_descendant_via_exempt_index(&conn, "other-root", 16),
        Some(false)
    );
}
