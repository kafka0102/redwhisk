use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::params;

use crate::db::agent_session_log_queries::update_archive_log_path_if_matches;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    AgentUsage, PermissionKind,
};

use super::async_archive::{
    build_issue_plain_archive_path, enqueue_async_json_archive_compression,
    move_file_with_rename_fn, run_async_json_archive_compression_now,
    stage_json_session_archive_sync, wait_for_async_archives_for_test,
};
use super::session_log_chunked_gzip::read_chunk_index;
use super::session_log_gzip::read_session_log_to_bytes;
use super::standalone_complete_test_support::seed_standalone_session;
use super::tui_start_tests::{create_git_repo, open_db, seed_project_issue_profile};

pub(super) fn env(session_id: i64, seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id,
        seq,
        epoch: "e".to_string(),
        event,
        log_offset: None,
    }
}

pub(super) fn timeline_env(
    session_id: i64,
    seq: u64,
    item: AgentTimelineItem,
) -> AgentStreamEventEnvelope {
    env(
        session_id,
        seq,
        AgentStreamEvent::Timeline {
            item,
            turn_id: Some("t1".to_string()),
            seq,
            timestamp: seq as i64 * 10,
        },
    )
}

pub(super) fn write_envelopes(path: &Path, events: &[AgentStreamEventEnvelope]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    let body = events
        .iter()
        .map(|item| serde_json::to_string(item).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(path, format!("{body}\n")).expect("write envelopes");
}

pub(super) fn read_archived_envelopes(path: &Path) -> Vec<AgentStreamEventEnvelope> {
    let text = String::from_utf8(read_session_log_to_bytes(path).expect("read archive"))
        .expect("utf8 archive");
    text.lines()
        .map(|line| serde_json::from_str(line).expect("parse envelope"))
        .collect()
}

pub(super) fn assert_has_chunk_index(path: &Path) {
    let mut file = File::open(path).expect("open chunked gzip");
    let index = read_chunk_index(&mut file).expect("read chunk index");
    assert!(
        index.is_some(),
        "expected RWIDX001 chunk index in {}",
        path.display()
    );
}

pub(super) fn query_log_path(conn: &rusqlite::Connection, session_id: i64) -> String {
    conn.query_row(
        "SELECT log_path FROM agent_sessions WHERE id = ?1",
        params![session_id],
        |row| row.get(0),
    )
    .expect("query log_path")
}

#[test]
fn stage_json_session_archive_sync_handles_rename_missing_empty_and_exdev_fallback() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime = dir.path().join("runtime/session.jsonl");
    write_envelopes(
        &runtime,
        &[timeline_env(
            1,
            1,
            AgentTimelineItem::AssistantMessage {
                text: "staged-tail".into(),
                message_id: Some("a1".to_string()),
                subagent_id: None,
            },
        )],
    );
    let plain_dst = dir.path().join("archive/project-1/staged.jsonl");
    let staged = stage_json_session_archive_sync(
        plain_dst.to_string_lossy().to_string(),
        runtime.to_string_lossy().as_ref(),
        1,
        "json",
    )
    .expect("stage rename");
    assert_eq!(staged.archive_path, plain_dst.to_string_lossy());
    assert_eq!(staged.runtime_path, staged.archive_path);
    assert_eq!(staged.latest_output.as_deref(), Some("staged-tail"));
    assert!(!runtime.exists());
    assert!(plain_dst.is_file());

    let missing_dst = dir.path().join("archive/project-1/missing.jsonl");
    let missing = stage_json_session_archive_sync(
        missing_dst.to_string_lossy().to_string(),
        dir.path().join("absent.jsonl").to_string_lossy().as_ref(),
        2,
        "json",
    )
    .expect("stage missing");
    assert_eq!(missing.archive_path, missing.runtime_path);
    assert_eq!(missing.latest_output, None);
    assert_eq!(fs::read(&missing_dst).expect("read empty"), b"");

    let exdev_src = dir.path().join("exdev-src.jsonl");
    let exdev_dst = dir.path().join("exdev-dst.jsonl");
    fs::write(&exdev_src, b"cross-device-payload\n").expect("write exdev src");
    #[cfg(unix)]
    let exdev_err = || io::Error::from_raw_os_error(18);
    #[cfg(not(unix))]
    let exdev_err = || io::Error::from_raw_os_error(17);
    move_file_with_rename_fn(&exdev_src, &exdev_dst, |_, _| Err(exdev_err()))
        .expect("exdev fallback");
    assert!(!exdev_src.exists());
    assert_eq!(
        fs::read(&exdev_dst).expect("read exdev dst"),
        b"cross-device-payload\n"
    );

    let non_exdev_src = dir.path().join("perm-src.jsonl");
    let non_exdev_dst = dir.path().join("perm-dst.jsonl");
    fs::write(&non_exdev_src, b"keep\n").expect("write perm src");
    assert!(
        move_file_with_rename_fn(&non_exdev_src, &non_exdev_dst, |_, _| {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "denied"))
        })
        .is_err()
    );
    assert!(non_exdev_src.is_file());
    assert!(!non_exdev_dst.exists());
}

#[test]
fn stage_json_session_archive_sync_reads_only_tail_64k_for_latest_output() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime = dir.path().join("runtime/tail-cap.jsonl");
    let head_msg = timeline_env(
        9,
        1,
        AgentTimelineItem::AssistantMessage {
            text: "beyond-64k".into(),
            message_id: Some("a1".to_string()),
            subagent_id: None,
        },
    );
    let mut events = vec![head_msg];
    let pad = "p".repeat(16 * 1024);
    for seq in 2..=7 {
        events.push(env(
            9,
            seq,
            AgentStreamEvent::PermissionRequested {
                request: AgentPermissionRequest {
                    id: format!("perm-{seq}"),
                    turn_id: Some("t1".to_string()),
                    kind: PermissionKind::Tool,
                    title: None,
                    description: Some(pad.clone()),
                    actions: Vec::new(),
                },
            },
        ));
    }
    write_envelopes(&runtime, &events);
    assert!(fs::metadata(&runtime).expect("meta").len() > 64 * 1024);

    let dst = dir.path().join("archive/project-1/tail-cap.jsonl");
    let staged = stage_json_session_archive_sync(
        dst.to_string_lossy().to_string(),
        runtime.to_string_lossy().as_ref(),
        9,
        "json",
    )
    .expect("stage tail cap");
    assert_eq!(
        staged.latest_output, None,
        "stage must not scan past the trailing 64 KiB window"
    );
}

#[test]
fn async_json_archive_compression_cas_success_and_mismatch_rollback() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");

    let plain_ok = build_issue_plain_archive_path(&data_dir, 1, 1, 1).expect("plain ok");
    write_envelopes(
        Path::new(&plain_ok),
        &[
            timeline_env(
                100,
                1,
                AgentTimelineItem::Reasoning {
                    text: "strip-reason".into(),
                    duration_ms: Some(20),
                    subagent_id: None,
                },
            ),
            env(
                100,
                2,
                AgentStreamEvent::UsageUpdated {
                    usage: AgentUsage::default(),
                },
            ),
            timeline_env(
                100,
                3,
                AgentTimelineItem::AssistantMessage {
                    text: "kept-async".into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
            ),
        ],
    );
    seed_standalone_session(
        &db.connection,
        100,
        1,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &plain_ok,
        Some(100),
        0,
    );

    assert!(enqueue_async_json_archive_compression(
        &data_dir, 100, 1, &plain_ok, None
    ));
    wait_for_async_archives_for_test();

    let expected_gz = PathBuf::from(format!("{plain_ok}.gz"));
    assert!(expected_gz.is_file());
    assert!(!Path::new(&plain_ok).exists());
    assert_eq!(
        query_log_path(&db.connection, 100),
        expected_gz.to_string_lossy()
    );
    assert_has_chunk_index(&expected_gz);
    let parsed = read_archived_envelopes(&expected_gz);
    assert_eq!(parsed.len(), 1);
    assert!(matches!(
        &parsed[0].event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        } if text == "kept-async"
    ));

    let plain_race = build_issue_plain_archive_path(&data_dir, 1, 2, 1).expect("plain race");
    write_envelopes(
        Path::new(&plain_race),
        &[timeline_env(
            101,
            1,
            AgentTimelineItem::AssistantMessage {
                text: "race-body".into(),
                message_id: Some("a2".to_string()),
                subagent_id: None,
            },
        )],
    );
    seed_standalone_session(
        &db.connection,
        101,
        2,
        None,
        "closed",
        "json",
        WorkspaceMode::CurrentBranch,
        &repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &plain_race,
        Some(100),
        0,
    );
    let raced_path = format!("{plain_race}.other.gz");
    assert!(
        update_archive_log_path_if_matches(&db.connection, 101, &plain_race, &raced_path,)
            .expect("simulate concurrent update")
    );

    let updated = run_async_json_archive_compression_now(&data_dir, 101, 1, &plain_race, None)
        .expect("cas mismatch returns Ok(false)");
    assert!(!updated);
    assert!(
        Path::new(&plain_race).is_file(),
        "source must remain on CAS mismatch"
    );
    assert!(
        !PathBuf::from(format!("{plain_race}.gz")).exists(),
        "new gzip must be deleted on CAS mismatch"
    );
}
