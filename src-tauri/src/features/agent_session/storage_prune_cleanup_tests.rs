use std::path::PathBuf;

use rusqlite::params;
use tempfile::tempdir;

use super::super::tui_start_tests::{open_db, seed_project_issue_profile, service};
use super::tests::{
    att_file, create_freelist_pages, freelist_count, insert_session_row, log_file, write_file,
};
use super::*;
use crate::db::agent_session_repository::{AgentSessionRepository, PrunedSessionDiskTarget};
use crate::types::agent_session::DeleteAgentSessionInput;

#[test]
fn list_agent_sessions_prunes_over_limit_disk_files_attachments_and_reclaims_pages() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let mut session_paths: Vec<(i64, PathBuf, PathBuf, PathBuf)> = Vec::new();
    for i in 1..=52_i64 {
        let log_path = if i % 2 == 1 {
            log_file(&data_dir, "archive", &format!("a-{i}.log"))
        } else {
            log_file(&data_dir, "runtime", &format!("r-{i}.jsonl"))
        };
        let rt_path = log_file(&data_dir, "replay", &format!("rt-{i}.jsonl"));
        let att = att_file(&data_dir, i, "shot.png");
        write_file(&log_path, b"log");
        write_file(&rt_path, b"rt");
        write_file(&att, b"png");
        insert_session_row(
            &db.connection,
            i,
            i,
            "closed",
            "json",
            Some("t-ok"),
            &log_path,
            Some(&rt_path),
            1000 + i,
        );
        session_paths.push((i, log_path, rt_path, att));
    }

    let run_log = log_file(&data_dir, "runtime", "running.log");
    let run_att = att_file(&data_dir, 999, "keep.png");
    write_file(&run_log, b"run");
    write_file(&run_att, b"png");
    insert_session_row(
        &db.connection,
        999,
        999,
        "running",
        "tui",
        Some("t-run"),
        &run_log,
        None,
        100,
    );

    let freelist_before = create_freelist_pages(&db.connection);
    let repo = AgentSessionRepository::new(&db.connection);
    assert_eq!(
        service(&db.connection)
            .list_agent_sessions_with_order(Some(&data_dir), 1)
            .expect("read-only list must not prune")
            .len(),
        53
    );
    let pruned_count =
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 1, 50, 1_500)
            .expect("prune over limit");
    assert_eq!(pruned_count, 2);
    let listed = service(&db.connection)
        .list_agent_sessions_with_order(Some(&data_dir), 1)
        .expect("list sessions after prune");
    assert_eq!(listed.len(), 51, "1 running + 50 completed must remain");

    for (id, log_path, rt_path, att) in &session_paths[..2] {
        let del: i64 = db
            .connection
            .query_row(
                "SELECT del FROM agent_sessions WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .expect("del");
        assert_eq!(del, 1);
        assert!(!log_path.exists() && !rt_path.exists() && !att.parent().expect("att").exists());
    }
    for (_, log_path, rt_path, att) in &session_paths[2..] {
        assert!(log_path.is_file() && rt_path.is_file() && att.is_file());
    }
    assert!(run_log.is_file() && run_att.is_file());
    assert!(freelist_count(&db.connection) < freelist_before);

    let noop_freelist = create_freelist_pages(&db.connection);
    let repo = AgentSessionRepository::new(&db.connection);
    let pruned_again =
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 1, 50, 2_000)
            .expect("noop");
    assert_eq!(pruned_again, 0);
    assert_eq!(freelist_count(&db.connection), noop_freelist);

    let outside = temp.path().join("outside-prune.log");
    write_file(&outside, b"keep");
    cleanup_pruned_sessions_disk_storage(
        &data_dir,
        &[PrunedSessionDiskTarget {
            session_id: 777,
            log_path: outside.to_string_lossy().to_string(),
            runtime_log_path: None,
        }],
    );
    assert!(outside.is_file());
}

#[test]
fn list_agent_sessions_prunes_broken_structured_standalone_sessions_and_attachments() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let broken_log = log_file(&data_dir, "runtime", "structured-project-1-broken.jsonl");
    let broken_rt = log_file(&data_dir, "replay", "broken-rt.jsonl");
    let broken_att = att_file(&data_dir, 201, "shot.png");
    let healthy_log = log_file(&data_dir, "runtime", "structured-project-1-ok.jsonl");
    let healthy_att = att_file(&data_dir, 202, "shot.png");
    let outside_broken_log = temp.path().join("structured-project-outside.jsonl");
    let running_broken_log = log_file(&data_dir, "runtime", "structured-project-1-running.jsonl");

    for path in [
        &broken_log,
        &broken_rt,
        &broken_att,
        &healthy_log,
        &healthy_att,
        &outside_broken_log,
        &running_broken_log,
    ] {
        write_file(path, b"data");
    }

    insert_session_row(
        &db.connection,
        201,
        1,
        "stopped",
        "json",
        Some(""),
        &broken_log,
        Some(&broken_rt),
        10,
    );
    insert_session_row(
        &db.connection,
        202,
        2,
        "stopped",
        "json",
        Some("thread-ok"),
        &healthy_log,
        None,
        20,
    );
    insert_session_row(
        &db.connection,
        203,
        3,
        "closed",
        "json",
        None,
        &outside_broken_log,
        None,
        30,
    );
    insert_session_row(
        &db.connection,
        204,
        4,
        "running",
        "json",
        None,
        &running_broken_log,
        None,
        40,
    );

    let repo = AgentSessionRepository::new(&db.connection);
    assert_eq!(
        service(&db.connection)
            .list_agent_sessions_with_order(Some(&data_dir), 1)
            .expect("read-only list must not prune broken standalone")
            .len(),
        4
    );
    let pruned_broken =
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 1, 50, 2_000)
            .expect("prune broken standalone");
    assert_eq!(pruned_broken, 2);
    let listed = service(&db.connection)
        .list_agent_sessions_with_order(Some(&data_dir), 1)
        .expect("list sessions after prune");
    assert_eq!(listed.len(), 2);
    assert!(
        !broken_log.exists() && !broken_rt.exists() && !broken_att.parent().expect("att").exists()
    );
    assert!(
        healthy_log.is_file()
            && healthy_att.is_file()
            && running_broken_log.is_file()
            && outside_broken_log.is_file()
    );

    let freelist_before = create_freelist_pages(&db.connection);
    let extra_broken = log_file(&data_dir, "runtime", "structured-project-1-nodir.jsonl");
    write_file(&extra_broken, b"keep-when-nodir");
    insert_session_row(
        &db.connection,
        205,
        5,
        "closed",
        "json",
        Some(""),
        &extra_broken,
        None,
        50,
    );
    let pruned = prune_and_cleanup_project_sessions(&repo, &db.connection, None, 1, 50, 3_000)
        .expect("prune no dir");
    assert_eq!(pruned, 1);
    assert!(extra_broken.is_file());
    assert!(freelist_count(&db.connection) < freelist_before);
}

#[test]
fn delete_standalone_session_reclaims_incremental_pages() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    let log = log_file(&data_dir, "runtime", "s-301.jsonl");
    write_file(&log, b"data");
    insert_session_row(
        &db.connection,
        301,
        1,
        "closed",
        "json",
        Some("p-301"),
        &log,
        None,
        10,
    );

    let freelist_before = create_freelist_pages(&db.connection);
    service(&db.connection)
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: 301,
                delete_worktree: false,
            },
            None,
            None,
        )
        .expect("delete standalone session");

    assert!(!log.exists());
    assert!(freelist_count(&db.connection) < freelist_before);
}
