use tempfile::TempDir;

use super::handle_hook_line_in_data_dir;
use crate::db::connection::{pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig};

#[test]
fn invalid_unknown_and_missing_event_lines_do_not_open_or_create_db() {
    let dir = TempDir::new().expect("temp dir");
    let lines = [
        "{not-json",
        r#"{"source":"unknown","payload":{"hook_event_name":"UserPromptSubmit"}}"#,
        r#"{"source":"codex","payload":{}}"#,
        r#"{"source":"codex","payload":{"hook_event_name":""}}"#,
    ];

    for line in lines {
        handle_hook_line_in_data_dir(dir.path(), line, |_, _, _| {
            panic!("invalid hook line must not emit list changed");
        })
        .expect("invalid line is ignored");
    }

    assert!(
        !DatabaseConfig::new(dir.path()).path().exists(),
        "invalid hook lines must not create database file"
    );
    let stats = pool_stats_for_dir(dir.path());
    assert_eq!(stats.cold_opens, 0);
    assert_eq!(stats.pool_hits, 0);
}

#[test]
fn valid_hook_lines_migrate_once_and_reuse_connection_pool() {
    let dir = TempDir::new().expect("temp dir");
    reset_pool_stats_for_dir(dir.path());
    let valid_line =
        r#"{"source":"codex","payload":{"hook_event_name":"Stop","session_id":"missing-session"}}"#;

    handle_hook_line_in_data_dir(dir.path(), valid_line, |_, _, _| {})
        .expect("first valid line initializes db and handles unmatched event");
    let after_first = pool_stats_for_dir(dir.path());
    assert_eq!(after_first.cold_opens, 1);
    assert_eq!(after_first.returns, 1);

    handle_hook_line_in_data_dir(dir.path(), valid_line, |_, _, _| {})
        .expect("second valid line reuses pooled connection");
    let after_second = pool_stats_for_dir(dir.path());
    assert_eq!(after_second.cold_opens, after_first.cold_opens);
    assert_eq!(after_second.pool_hits, 1);
    assert_eq!(after_second.returns, 2);
}
