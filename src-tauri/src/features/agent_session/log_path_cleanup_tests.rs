use std::fs;

use super::{
    purge_legacy_replay_log_dir, remove_project_storage_dirs, remove_session_attachments_dir,
};

#[test]
fn purge_legacy_replay_log_dir_removes_only_replay_and_keeps_runtime_and_archive() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path();

    let replay_file = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .join("old.jsonl");
    let runtime_file = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .join("active.jsonl");
    let archive_file = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1")
        .join("archive-1.log");

    for path in [&replay_file, &runtime_file, &archive_file] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"payload").expect("write file");
    }

    purge_legacy_replay_log_dir(data_dir);

    assert!(!data_dir.join("session-logs").join("replay").exists());
    assert!(runtime_file.is_file(), "runtime logs must remain intact");
    assert!(archive_file.is_file(), "archive logs must remain intact");

    // 重复调用在目录缺失时安全跳过
    purge_legacy_replay_log_dir(data_dir);
    assert!(runtime_file.is_file());
    assert!(archive_file.is_file());
}

#[test]
fn remove_session_attachments_dir_removes_only_target_session() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path();

    let target_file = data_dir
        .join("agent-attachments")
        .join("42")
        .join("shot.png");
    let sibling_file = data_dir
        .join("agent-attachments")
        .join("43")
        .join("keep.png");

    for path in [&target_file, &sibling_file] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"img").expect("write file");
    }

    remove_session_attachments_dir(data_dir, 42);

    assert!(!data_dir.join("agent-attachments").join("42").exists());
    assert!(sibling_file.is_file());
}

#[test]
fn remove_project_storage_dirs_cleans_all_log_buckets_and_session_attachments() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path();

    let p1_runtime = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-7")
        .join("r.jsonl");
    let p1_archive = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-7")
        .join("a.log");
    let p1_replay = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-7")
        .join("rep.log");
    let p2_runtime = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-8")
        .join("keep.jsonl");
    let s10_att = data_dir
        .join("agent-attachments")
        .join("10")
        .join("one.png");
    let s11_att = data_dir
        .join("agent-attachments")
        .join("11")
        .join("two.png");
    let other_att = data_dir
        .join("agent-attachments")
        .join("99")
        .join("keep.png");

    for path in [
        &p1_runtime,
        &p1_archive,
        &p1_replay,
        &p2_runtime,
        &s10_att,
        &s11_att,
        &other_att,
    ] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"x").expect("write file");
    }

    remove_project_storage_dirs(data_dir, 7, &[10, 11]);

    assert!(!data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-7")
        .exists());
    assert!(!data_dir
        .join("session-logs")
        .join("archive")
        .join("project-7")
        .exists());
    assert!(!data_dir
        .join("session-logs")
        .join("replay")
        .join("project-7")
        .exists());
    assert!(!data_dir.join("agent-attachments").join("10").exists());
    assert!(!data_dir.join("agent-attachments").join("11").exists());
    assert!(p2_runtime.is_file());
    assert!(other_att.is_file());
}
