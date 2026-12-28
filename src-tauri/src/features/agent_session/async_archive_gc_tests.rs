use std::collections::HashSet;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, AgentUsage};
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::async_archive::{
    build_issue_plain_archive_path, enqueue_async_json_archive_compression,
    enqueue_async_json_archives_for_sessions, register_active_archive_for_test,
    wait_for_async_archives_for_test,
};
use super::async_archive_tests::{
    assert_has_chunk_index, env, query_log_path, read_archived_envelopes, timeline_env,
    write_envelopes,
};
use super::log_path::is_archived_issue_log_path;
use super::session_log_gc::{run_session_log_gc_with, SessionLogBudgetConfig};
use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::tui_start_tests::{
    create_git_repo, open_db, seed_project_issue_profile, service, test_pty,
};

#[test]
fn gc_skips_active_async_archive_then_compresses_legacy_plain_with_filter_and_index() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_003_600);
    let old = now - Duration::from_secs(3_600);

    let active_plain =
        PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 9, 1).expect("p"));
    write_envelopes(
        &active_plain,
        &[
            timeline_env(
                200,
                1,
                AgentTimelineItem::Reasoning {
                    text: "legacy-reason".into(),
                    duration_ms: Some(30),
                    subagent_id: None,
                },
            ),
            env(
                200,
                2,
                AgentStreamEvent::UsageUpdated {
                    usage: AgentUsage::default(),
                },
            ),
            timeline_env(
                200,
                3,
                AgentTimelineItem::AssistantMessage {
                    text: "legacy-keep".into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            ),
        ],
    );
    File::options()
        .write(true)
        .open(&active_plain)
        .expect("open")
        .set_modified(old)
        .expect("mtime");

    let active_guard = register_active_archive_for_test(&active_plain).expect("register active");
    assert!(
        register_active_archive_for_test(&active_plain).is_none(),
        "duplicate registration must be deduplicated"
    );

    let orphan_report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig {
            max_total_bytes: 0,
            orphan_grace_period: Duration::from_secs(10),
            ..SessionLogBudgetConfig::default()
        },
        now,
    );
    assert_eq!(orphan_report.deleted_orphans, 0);
    assert_eq!(orphan_report.evicted_archive_files, 0);
    assert!(active_plain.is_file());

    seed_standalone_session(
        &db.connection,
        200,
        1,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        active_plain.to_string_lossy().as_ref(),
        Some(100),
        0,
    );
    let protected_report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        now,
    );
    assert_eq!(protected_report.compressed_archives, 0);
    assert!(active_plain.is_file());

    drop(active_guard);

    let compressed_report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        now,
    );
    assert_eq!(compressed_report.compressed_archives, 1);
    let gz_path = PathBuf::from(format!("{}.gz", active_plain.display()));
    assert!(gz_path.is_file());
    assert!(!active_plain.exists());
    assert_has_chunk_index(&gz_path);
    let parsed = read_archived_envelopes(&gz_path);
    assert_eq!(parsed.len(), 1);
    assert!(matches!(
        &parsed[0].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        } if text == "legacy-keep"
    ));
}

#[test]
fn standalone_complete_json_stages_plain_archive_and_compresses_async() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempfile::tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");

    let rt = data_dir.join("session-logs/runtime/project-1/standalone-300.jsonl");
    write_envelopes(
        &rt,
        &[
            timeline_env(
                300,
                1,
                AgentTimelineItem::Reasoning {
                    text: "drop-sa-reason".into(),
                    duration_ms: Some(15),
                    subagent_id: None,
                },
            ),
            timeline_env(
                300,
                2,
                AgentTimelineItem::AssistantMessage {
                    text: "sa-done".into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            ),
        ],
    );
    seed_standalone_session(
        &db.connection,
        300,
        1,
        None,
        "stopped",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        rt.to_string_lossy().as_ref(),
        Some(100),
        0,
    );

    let res = service(&db.connection)
        .complete_standalone_agent_session(
            &data_dir,
            default_complete_input(300),
            &pty,
            &AgentSessionRegistry::new(),
            None,
        )
        .expect("complete standalone json");
    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    let staged_path = res.archive_log_path.expect("staged log path");
    assert!(
        staged_path.ends_with(".jsonl"),
        "sync stage must persist plain .jsonl path, got {staged_path}"
    );
    assert!(is_archived_issue_log_path(&data_dir, &staged_path));
    assert!(!rt.exists());

    wait_for_async_archives_for_test();
    let expected_gz = PathBuf::from(format!("{staged_path}.gz"));
    assert!(expected_gz.is_file());
    assert!(!Path::new(&staged_path).exists());
    assert_eq!(
        query_log_path(&db.connection, 300),
        expected_gz.to_string_lossy()
    );
    assert_has_chunk_index(&expected_gz);
    let parsed = read_archived_envelopes(&expected_gz);
    assert_eq!(parsed.len(), 1);
}

#[test]
fn issue_enqueue_async_json_archives_for_sessions_compresses_staged_plain_archive() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let plain = build_issue_plain_archive_path(&data_dir, 1, 7, 1).expect("plain");
    write_envelopes(
        Path::new(&plain),
        &[
            env(
                400,
                1,
                AgentStreamEvent::UsageUpdated {
                    usage: AgentUsage::default(),
                },
            ),
            timeline_env(
                400,
                2,
                AgentTimelineItem::AssistantMessage {
                    text: "issue-kept".into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            ),
        ],
    );
    let seeded_issue_id: i64 = db
        .connection
        .query_row("SELECT id FROM issues LIMIT 1", [], |row| row.get(0))
        .expect("seeded issue id");
    seed_standalone_session(
        &db.connection,
        400,
        1,
        Some(seeded_issue_id),
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &plain,
        Some(100),
        0,
    );

    enqueue_async_json_archives_for_sessions(&data_dir, &[400]);
    wait_for_async_archives_for_test();

    let expected_gz = PathBuf::from(format!("{plain}.gz"));
    assert!(expected_gz.is_file());
    assert!(!Path::new(&plain).exists());
    assert_eq!(
        query_log_path(&db.connection, 400),
        expected_gz.to_string_lossy()
    );
    assert_has_chunk_index(&expected_gz);
    let parsed = read_archived_envelopes(&expected_gz);
    assert_eq!(parsed.len(), 1);
}

#[test]
fn gc_and_enqueue_skip_non_regular_gzip_magic_and_tui_entries() {
    let temp = tempfile::tempdir().expect("temp dir");
    let empty_data_dir = temp.path().join("no-db");
    fs::create_dir_all(&empty_data_dir).expect("create empty data dir");
    enqueue_async_json_archives_for_sessions(&empty_data_dir, &[]);
    enqueue_async_json_archives_for_sessions(&empty_data_dir, &[1]);
    assert!(
        !empty_data_dir
            .join(crate::db::connection::DATABASE_FILE_NAME)
            .exists(),
        "must not create db when missing"
    );

    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_003_600);

    let dir_jsonl = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 20, 1).expect("d"));
    fs::create_dir_all(&dir_jsonl).expect("create dir named .jsonl");
    assert!(!enqueue_async_json_archive_compression(
        &data_dir,
        500,
        1,
        dir_jsonl.to_string_lossy().as_ref(),
        None,
    ));

    #[cfg(unix)]
    let symlink_jsonl = {
        let target = data_dir.join("session-logs/archive/project-1/symlink-target.jsonl");
        write_envelopes(
            &target,
            &[timeline_env(
                503,
                1,
                AgentTimelineItem::AssistantMessage {
                    text: "symlink-skip".into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            )],
        );
        let link = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 23, 1).expect("s"));
        std::os::unix::fs::symlink(&target, &link).expect("create symlink");
        assert!(!enqueue_async_json_archive_compression(
            &data_dir,
            503,
            1,
            link.to_string_lossy().as_ref(),
            None,
        ));
        seed_standalone_session(
            &db.connection,
            503,
            4,
            None,
            "closed",
            "json",
            WorkspaceMode::CurrentBranch,
            "/tmp/repo",
            None,
            None,
            None,
            None,
            WorktreeOwner::External,
            link.to_string_lossy().as_ref(),
            Some(100),
            0,
        );
        link
    };

    let fake_gz = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 21, 1).expect("g"));
    fs::write(&fake_gz, [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00]).expect("write gz magic");
    assert!(!enqueue_async_json_archive_compression(
        &data_dir,
        501,
        1,
        fake_gz.to_string_lossy().as_ref(),
        None,
    ));

    let tui_plain = PathBuf::from(build_issue_plain_archive_path(&data_dir, 1, 22, 1).expect("t"));
    write_envelopes(
        &tui_plain,
        &[timeline_env(
            502,
            1,
            AgentTimelineItem::AssistantMessage {
                text: "tui-skip".into(),
                message_id: Some("a1".to_string()),
                subagent_id: None,
            },
        )],
    );
    seed_standalone_session(
        &db.connection,
        500,
        1,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        dir_jsonl.to_string_lossy().as_ref(),
        Some(100),
        0,
    );
    seed_standalone_session(
        &db.connection,
        501,
        2,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        fake_gz.to_string_lossy().as_ref(),
        Some(100),
        0,
    );
    seed_standalone_session(
        &db.connection,
        502,
        3,
        None,
        "closed",
        "tui",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        tui_plain.to_string_lossy().as_ref(),
        Some(100),
        0,
    );

    enqueue_async_json_archives_for_sessions(&data_dir, &[500, 501, 502]);
    wait_for_async_archives_for_test();
    assert!(!PathBuf::from(format!("{}.gz", dir_jsonl.display())).exists());
    assert!(!PathBuf::from(format!("{}.gz", fake_gz.display())).exists());
    assert!(!PathBuf::from(format!("{}.gz", tui_plain.display())).exists());

    let report = run_session_log_gc_with(
        &data_dir,
        &db.connection,
        &HashSet::new(),
        SessionLogBudgetConfig::default(),
        now,
    );
    assert_eq!(report.compressed_archives, 1);
    assert!(PathBuf::from(format!("{}.gz", tui_plain.display())).is_file());
    assert!(dir_jsonl.is_dir());
    assert!(!PathBuf::from(format!("{}.gz", dir_jsonl.display())).exists());
    assert!(fake_gz.is_file());
    assert!(!PathBuf::from(format!("{}.gz", fake_gz.display())).exists());
    #[cfg(unix)]
    assert!(
        !PathBuf::from(format!("{}.gz", symlink_jsonl.display())).exists(),
        "GC must skip symlink .jsonl entries"
    );
}
