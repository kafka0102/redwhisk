use std::fs;
use std::io::Write;
use std::path::Path;

use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::{params, Connection};

use super::commands::build_agent_session_service;
use super::log_path::{
    build_issue_archive_path, build_issue_session_archive, build_standalone_session_archive,
};
use super::session_log_archive::build_lossless_json_archive;
use super::session_log_gzip::{
    compress_plain_archive_to_gzip_keep_source, has_gzip_extension, is_gzip_log_path,
    open_session_log_reader, read_session_log_to_bytes, write_gzip_atomic,
};
use super::TuiSessionLogSource;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::*;

pub(super) fn gz_bytes(plain: &[u8]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(plain).expect("gz write");
    enc.finish().expect("gz finish")
}

pub(super) fn write_gz(path: &Path, plain: &[u8]) {
    fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
    fs::write(path, gz_bytes(plain)).expect("write gz");
}

pub(super) fn sample_session(log_path: &Path, status: AgentSessionStatus) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 7,
        number: 1,
        project_id: 1,
        issue_id: Some(16),
        title: Some("gzip-test".into()),
        agent_profile_id: 1,
        workflow_skill_name: None,
        provider_session_id: Some("thr-parent".into()),
        status,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/rw".into(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: "json".into(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: log_path.to_string_lossy().into(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

pub(super) fn ev_line(seq: u64, ev_json: &str) -> String {
    format!(r#"{{"projectId":1,"sessionId":7,"seq":{seq},"epoch":"e","event":{ev_json}}}"#)
}

pub(super) fn assistant_line(seq: u64, turn_id: &str, msg_id: &str, text: &str) -> String {
    ev_line(
        seq,
        &format!(
            r#"{{"type":"timeline","turnId":"{turn_id}","seq":{seq},"timestamp":{seq},"item":{{"type":"assistant_message","text":"{text}","messageId":"{msg_id}"}}}}"#
        ),
    )
}

fn has_tmp_files(dir: &Path) -> bool {
    fs::read_dir(dir).expect("read dir").any(|entry| {
        entry
            .expect("entry")
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")
    })
}

pub(super) fn seed_reopen_db(log_path: &Path) -> Connection {
    let conn = Connection::open_in_memory().expect("open mem db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/rw', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (16, 1, 16, 'Issue', 'd', 'completed', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del
         ) VALUES (1, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, issue_id, number, agent_profile_id, provider_session_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at,
           started_at, del, display_mode
         ) VALUES (7, 1, 16, 1, 1, 'thr-parent', 'closed', 'none', '/tmp/rw', '', '', ?1, 1, 1, 0, 'json')",
        params![log_path.to_string_lossy()],
    )
    .expect("session");
    conn
}

#[test]
fn gzip_detection_matches_extension_and_magic_bytes_only() {
    let dir = tempfile::tempdir().expect("tempdir");
    assert!(has_gzip_extension(Path::new("archive.jsonl.gz")));
    assert!(has_gzip_extension(Path::new("archive.JSONL.GZ")));
    assert!(!has_gzip_extension(Path::new("archive.jsonl")));
    assert!(is_gzip_log_path(&dir.path().join("missing.jsonl.gz")));
    assert!(!is_gzip_log_path(&dir.path().join("missing.jsonl")));

    let magic_only = dir.path().join("no-ext.jsonl");
    write_gz(&magic_only, b"hello\n");
    assert!(is_gzip_log_path(&magic_only));

    let plain = dir.path().join("plain.jsonl");
    fs::write(&plain, b"{}\n").expect("write plain");
    assert!(!is_gzip_log_path(&plain));

    let short = dir.path().join("short.jsonl");
    fs::write(&short, [0x1f]).expect("write short");
    assert!(!is_gzip_log_path(&short));

    let plain_dir = dir.path().join("plain-dir");
    fs::create_dir(&plain_dir).expect("mkdir");
    assert!(!is_gzip_log_path(&plain_dir));
}

#[test]
fn write_gzip_atomic_and_compress_keep_source_handle_success_and_errors() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("out.jsonl.gz");
    write_gzip_atomic(&target, b"line1\nline2\n").expect("write gzip");
    assert!(fs::read(&target).expect("raw").starts_with(&[0x1f, 0x8b]));
    assert_eq!(
        read_session_log_to_bytes(&target).expect("dec"),
        b"line1\nline2\n"
    );
    assert!(!has_tmp_files(dir.path()));

    let mut reader = open_session_log_reader(&target).expect("reader");
    let mut first = String::new();
    std::io::BufRead::read_line(&mut reader, &mut first).expect("read line");
    assert_eq!(first, "line1\n");

    let dir_target = dir.path().join("dir-target.gz");
    fs::create_dir(&dir_target).expect("mkdir");
    assert!(write_gzip_atomic(&dir_target, b"fail").is_err());
    assert!(!has_tmp_files(dir.path()));

    let plain_src = dir.path().join("legacy.jsonl");
    fs::write(&plain_src, b"{\"seq\":1}\n{\"seq\":2}\n").expect("write src");
    let gz_dst = dir.path().join("legacy.jsonl.gz");
    let written =
        compress_plain_archive_to_gzip_keep_source(&plain_src, &gz_dst).expect("compress");
    assert!(written > 0 && plain_src.is_file());
    assert_eq!(
        read_session_log_to_bytes(&gz_dst).expect("dec"),
        fs::read(&plain_src).expect("src")
    );
    assert!(!has_tmp_files(dir.path()));

    assert!(
        compress_plain_archive_to_gzip_keep_source(&gz_dst, &dir.path().join("dbl.gz")).is_err()
    );
    let magic_src = dir.path().join("magic-src.jsonl");
    write_gz(&magic_src, b"already\n");
    assert!(compress_plain_archive_to_gzip_keep_source(
        &magic_src,
        &dir.path().join("dbl-magic.gz")
    )
    .is_err());
    let missing_dst = dir.path().join("missing-out.gz");
    assert!(compress_plain_archive_to_gzip_keep_source(
        &dir.path().join("nope.jsonl"),
        &missing_dst
    )
    .is_err());
    assert!(!missing_dst.exists() && !has_tmp_files(dir.path()));
}

#[test]
fn archive_extension_and_lossless_writer_support_gzip_and_plain_jsonl() {
    let dir = tempfile::tempdir().expect("tempdir");
    let rt = dir.path().join("runtime.jsonl");
    let body = format!("{}\n", assistant_line(1, "t1", "m1", "archive-hello"));
    fs::write(&rt, &body).expect("write rt");
    let src = TuiSessionLogSource::new(Some(&AgentType::Codex), None, None::<&Path>);

    let json_arch = build_issue_session_archive(
        dir.path(),
        1,
        16,
        1,
        7,
        rt.to_str().expect("u"),
        "json",
        src,
    )
    .expect("json arch");
    assert!(json_arch.archive_path.ends_with(".jsonl.gz"));
    let raw = fs::read(&json_arch.archive_path).expect("raw gz");
    assert!(raw.starts_with(&[0x1f, 0x8b]));
    let dec = String::from_utf8(
        read_session_log_to_bytes(Path::new(&json_arch.archive_path)).expect("dec"),
    )
    .expect("utf8");
    assert!(dec.contains("archive-hello"));

    let sa =
        build_standalone_session_archive(dir.path(), 1, 2, 8, rt.to_str().expect("u"), "json", src)
            .expect("standalone");
    assert!(sa.archive_path.ends_with(".jsonl.gz"));

    let empty_arch = build_issue_session_archive(
        dir.path(),
        1,
        16,
        3,
        9,
        dir.path().join("missing.jsonl").to_str().expect("u"),
        "json",
        src,
    )
    .expect("empty arch");
    assert!(empty_arch.archive_path.ends_with(".jsonl.gz"));
    assert!(fs::read(&empty_arch.archive_path)
        .expect("raw")
        .starts_with(&[0x1f, 0x8b]));
    assert_eq!(
        read_session_log_to_bytes(Path::new(&empty_arch.archive_path)).expect("dec"),
        b""
    );

    let plain_target = dir.path().join("compat.jsonl");
    let plain_arch = build_lossless_json_archive(
        plain_target.to_string_lossy().into(),
        1,
        7,
        "json",
        rt.to_str().expect("u"),
        None,
    )
    .expect("plain arch");
    let plain_raw = fs::read(&plain_arch.archive_path).expect("plain raw");
    assert!(!plain_raw.starts_with(&[0x1f, 0x8b]));
    assert!(String::from_utf8(plain_raw)
        .expect("u")
        .contains("archive-hello"));

    let tui_rt = dir.path().join("tui.log");
    fs::write(&tui_rt, "Done.\n").expect("write tui");
    let tui_arch = build_issue_session_archive(
        dir.path(),
        1,
        16,
        4,
        10,
        tui_rt.to_str().expect("u"),
        "tui",
        src,
    )
    .expect("tui arch");
    assert!(tui_arch.archive_path.ends_with(".log"));
    assert!(!fs::read(&tui_arch.archive_path)
        .expect("raw")
        .starts_with(&[0x1f, 0x8b]));
}

#[test]
fn prepare_reopened_runtime_log_decompresses_gzip_and_propagates_corrupt_error() {
    let dir = tempfile::tempdir().expect("tempdir");
    let archive_path =
        Path::new(&build_issue_archive_path(dir.path(), 1, 16, 1, "json").expect("archive path"))
            .to_path_buf();
    let plain = format!("{}\n", assistant_line(1, "t1", "m1", "reopened-正文"));
    write_gz(&archive_path, plain.as_bytes());
    let conn = seed_reopen_db(&archive_path);
    let svc = build_agent_session_service(&conn);
    let session = sample_session(&archive_path, AgentSessionStatus::Closed);

    let rt_path = svc
        .prepare_reopened_runtime_log(dir.path(), &session, true)
        .expect("reopen plain runtime");
    assert!(rt_path.ends_with(".jsonl"));
    let rt_bytes = fs::read(&rt_path).expect("read runtime");
    assert!(!rt_bytes.starts_with(&[0x1f, 0x8b]));
    assert_eq!(rt_bytes, plain.as_bytes());

    let missing_archive = dir
        .path()
        .join("session-logs/archive/project-1/missing.jsonl.gz");
    let missing_rt = svc
        .prepare_reopened_runtime_log(
            dir.path(),
            &sample_session(&missing_archive, AgentSessionStatus::Closed),
            true,
        )
        .expect("missing archive yields empty runtime");
    assert_eq!(fs::read(&missing_rt).expect("read empty"), b"");

    fs::write(&archive_path, b"\x1f\x8b\x08\x00corrupt").expect("write corrupt");
    assert!(svc
        .prepare_reopened_runtime_log(dir.path(), &session, true)
        .is_err());
}
