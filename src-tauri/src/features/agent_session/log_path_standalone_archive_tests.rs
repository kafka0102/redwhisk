use std::fs;

use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentSessionStatus;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

use super::{
    build_standalone_archive_log_path, build_standalone_session_archive,
    is_archived_issue_log_path, is_completed_standalone_session,
};

const CODEX_AGENT_TYPE: AgentType = AgentType::Codex;

#[test]
fn build_standalone_archive_log_path_matches_archive_contract() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let path = build_standalone_archive_log_path(temp_dir.path(), 7, 12)
        .expect("build standalone archive path");
    let expected = temp_dir
        .path()
        .join("session-logs/archive/project-7/archive-project-7-standalone-session-12.log");
    assert_eq!(path, expected.to_string_lossy());
    assert!(is_archived_issue_log_path(temp_dir.path(), &path));
}

#[test]
fn build_standalone_session_archive_supports_json_and_tui_modes() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let json_runtime = temp_dir.path().join("standalone-runtime.jsonl");
    let events = [
        AgentStreamEventEnvelope {
            project_id: 3,
            session_id: 41,
            seq: 1,
            epoch: "e1".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage {
                    text: "check the log".to_string(),
                    message_id: Some("u1".to_string()),
                    attachments: Vec::new(),
                },
                turn_id: None,
                seq: 1,
                timestamp: 1,
            },
            log_offset: None,
        },
        AgentStreamEventEnvelope {
            project_id: 3,
            session_id: 41,
            seq: 2,
            epoch: "e1".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::ToolCall {
                    call_id: "call-1".to_string(),
                    name: "shell".to_string(),
                    detail: ToolCallDetail::Unknown {
                        raw_input: Some("pwd".to_string()),
                        raw_output: Some("/tmp".to_string()),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
                turn_id: None,
                seq: 2,
                timestamp: 2,
            },
            log_offset: None,
        },
        AgentStreamEventEnvelope {
            project_id: 3,
            session_id: 41,
            seq: 3,
            epoch: "e1".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: "check finished".to_string().into(),
                    message_id: Some("a1".to_string()),
                    subagent_id: None,
                },
                turn_id: None,
                seq: 3,
                timestamp: 3,
            },
            log_offset: None,
        },
    ];
    let jsonl = events
        .iter()
        .map(|ev| serde_json::to_string(ev).expect("serialize"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&json_runtime, format!("{jsonl}\n")).expect("write jsonl");

    let json_archive = build_standalone_session_archive(
        temp_dir.path(),
        3,
        5,
        41,
        json_runtime.to_string_lossy().as_ref(),
        "json",
        TuiSessionLogSource::new(None, None, None),
    )
    .expect("json standalone archive");
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &json_archive.archive_path
    ));
    assert!(json_archive.archive_path.ends_with(".jsonl.gz"));
    let json_body = String::from_utf8(
        super::super::session_log_gzip::read_session_log_to_bytes(std::path::Path::new(
            &json_archive.archive_path,
        ))
        .expect("read json archive"),
    )
    .expect("utf8 json archive");
    assert!(json_body.contains("check the log"));
    assert!(json_body.contains("check finished"));
    assert!(json_body.contains("call-1"));
    assert_eq!(
        json_archive.latest_output.as_deref(),
        Some("check finished")
    );

    let tui_runtime = temp_dir.path().join("standalone-runtime.log");
    fs::write(
        &tui_runtime,
        "$ cargo test\r\n\u{280b} Running...\r\nStandalone done.\r\n",
    )
    .expect("write tui log");
    let tui_archive = build_standalone_session_archive(
        temp_dir.path(),
        3,
        6,
        42,
        tui_runtime.to_string_lossy().as_ref(),
        "tui",
        TuiSessionLogSource::new(Some(&CODEX_AGENT_TYPE), None, None),
    )
    .expect("tui standalone archive");
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &tui_archive.archive_path
    ));
    let tui_body = fs::read_to_string(&tui_archive.archive_path).expect("read tui archive");
    assert!(tui_body.contains("Standalone done."));
    assert_eq!(
        tui_archive.latest_output.as_deref(),
        Some("Standalone done.")
    );
}

#[test]
fn build_standalone_session_archive_creates_file_when_runtime_log_missing_or_empty() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let missing_path = temp_dir.path().join("missing.jsonl");

    let missing_json = build_standalone_session_archive(
        temp_dir.path(),
        1,
        1,
        10,
        missing_path.to_string_lossy().as_ref(),
        "json",
        TuiSessionLogSource::new(None, None, None),
    )
    .expect("missing json archive");
    assert!(fs::metadata(&missing_json.archive_path).is_ok());
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &missing_json.archive_path
    ));
    assert_eq!(missing_json.latest_output, None);
    assert!(is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        None,
        &missing_json.archive_path
    ));

    let empty_tui_path = temp_dir.path().join("empty.log");
    fs::write(&empty_tui_path, "").expect("empty file");
    let empty_tui = build_standalone_session_archive(
        temp_dir.path(),
        1,
        2,
        11,
        empty_tui_path.to_string_lossy().as_ref(),
        "tui",
        TuiSessionLogSource::new(Some(&CODEX_AGENT_TYPE), None, None),
    )
    .expect("empty tui archive");
    assert!(fs::metadata(&empty_tui.archive_path).is_ok());
    assert!(is_archived_issue_log_path(
        temp_dir.path(),
        &empty_tui.archive_path
    ));
    assert_eq!(empty_tui.latest_output, None);
    assert!(is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        None,
        &empty_tui.archive_path
    ));
}

#[test]
fn is_completed_standalone_session_requires_standalone_closed_and_archive_path() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let archive_path = build_standalone_archive_log_path(temp_dir.path(), 1, 1).expect("archive");
    let runtime_path = temp_dir
        .path()
        .join("session-logs/runtime/project-1/s1.log")
        .to_string_lossy()
        .to_string();

    assert!(is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        None,
        &archive_path
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        Some(11),
        &archive_path
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        None,
        &runtime_path
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Stopped,
        None,
        &archive_path
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Crashed,
        None,
        &archive_path
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Running,
        None,
        &archive_path
    ));
}

#[test]
fn is_archived_issue_log_path_rejects_parent_dir_traversal_even_under_archive_prefix() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let uncreated_data = temp_dir.path().join("uncreated-data");
    let uncreated_traversal = format!(
        "{}/../../runtime/project-1/s.log",
        uncreated_data
            .join("session-logs/archive")
            .to_string_lossy()
    );
    assert!(!is_archived_issue_log_path(
        &uncreated_data,
        &uncreated_traversal
    ));

    // 当 archive/ 已存在于磁盘而 runtime/project-1 尚未创建时，仍必须在第一步被 ParentDir 拦截。
    let _archive_file =
        build_standalone_archive_log_path(temp_dir.path(), 1, 1).expect("archive dir");
    let archive_traversal = format!(
        "{}/../../runtime/project-1/s.log",
        temp_dir
            .path()
            .join("session-logs/archive")
            .to_string_lossy()
    );
    assert!(!is_archived_issue_log_path(
        temp_dir.path(),
        &archive_traversal
    ));
    assert!(!is_completed_standalone_session(
        temp_dir.path(),
        AgentSessionStatus::Closed,
        None,
        &archive_traversal
    ));

    // 即使 runtime/project-1 已落盘且文件真实存在，也同样拒绝穿越路径。
    let runtime_file = temp_dir.path().join("session-logs/runtime/project-1/s.log");
    fs::create_dir_all(runtime_file.parent().expect("runtime parent")).expect("runtime dir");
    fs::write(&runtime_file, "runtime\n").expect("write runtime");
    assert!(!is_archived_issue_log_path(
        temp_dir.path(),
        &archive_traversal
    ));
}

#[cfg(unix)]
#[test]
fn is_archived_issue_log_path_covers_symlink_canonicalize_and_fallbacks() {
    use std::os::unix::fs::symlink;

    let temp_dir = tempfile::tempdir().expect("temp dir");
    let real_data = temp_dir.path().join("real-data");
    fs::create_dir_all(&real_data).expect("real data");
    let existing_archive =
        build_standalone_archive_log_path(&real_data, 1, 1).expect("archive path");
    fs::write(&existing_archive, "archived\n").expect("write existing archive");

    let runtime_dir = real_data.join("session-logs/runtime/project-1");
    fs::create_dir_all(&runtime_dir).expect("runtime dir");
    let runtime_file = runtime_dir.join("outside.log");
    fs::write(&runtime_file, "runtime\n").expect("write runtime file");

    let alias_data = temp_dir.path().join("alias-data");
    symlink(&real_data, &alias_data).expect("symlink data dir");
    let alias_archive = temp_dir.path().join("alias-archive");
    symlink(real_data.join("session-logs/archive"), &alias_archive).expect("symlink archive root");

    // 1. 已存在目标文件的 fs::canonicalize(target) 分支：外部符号链接指向 archive 内文件应放行，
    //    删掉 canonicalize(target) 分支即红；同时 archive 内逃逸到 runtime 的文件符号链接必须拒绝。
    let external_file_link = temp_dir.path().join("external-link.log");
    symlink(&existing_archive, &external_file_link).expect("symlink existing archive file");
    assert!(is_archived_issue_log_path(
        &real_data,
        external_file_link.to_string_lossy().as_ref()
    ));

    let via_alias_existing = alias_data
        .join("session-logs/archive/project-1/archive-project-1-standalone-session-1.log");
    assert!(is_archived_issue_log_path(
        &real_data,
        via_alias_existing.to_string_lossy().as_ref()
    ));

    let escape_file_link = real_data.join("session-logs/archive/project-1/escape.log");
    symlink(&runtime_file, &escape_file_link).expect("symlink escape file");
    assert!(!is_archived_issue_log_path(
        &real_data,
        escape_file_link.to_string_lossy().as_ref()
    ));

    // 2. 目标文件尚不存在但父目录存在的 target.parent().canonicalize() 回退分支：
    //    删掉 parent canonicalize 分支即红；同时 archive 内逃逸目录符号链接下未创建文件必须拒绝。
    let missing_via_alias_archive = alias_archive.join("project-1/not-created-yet.log");
    assert!(is_archived_issue_log_path(
        &real_data,
        missing_via_alias_archive.to_string_lossy().as_ref()
    ));
    let missing_via_alias_data =
        alias_data.join("session-logs/archive/project-1/not-created-yet.log");
    assert!(is_archived_issue_log_path(
        &real_data,
        missing_via_alias_data.to_string_lossy().as_ref()
    ));

    let escape_dir_link = real_data.join("session-logs/archive/escape-dir");
    symlink(&runtime_dir, &escape_dir_link).expect("symlink escape dir");
    assert!(!is_archived_issue_log_path(
        &real_data,
        escape_dir_link
            .join("not-created-yet.log")
            .to_string_lossy()
            .as_ref()
    ));

    // 3. 父目录也尚不存在但路径使用 canonical_archive_root 前缀的分支（删掉该分支即红）：
    //    data_dir 传入符号链接 alias_data，log_path 使用 real_data 的规范化路径且 project-999 未创建。
    let canonical_archive_root =
        fs::canonicalize(real_data.join("session-logs/archive")).expect("canonical archive");
    let canonical_missing_parent = canonical_archive_root.join("project-999/not-created-yet.log");
    assert!(is_archived_issue_log_path(
        &alias_data,
        canonical_missing_parent.to_string_lossy().as_ref()
    ));

    // 4. archive_root 尚不存在时的词法前缀兜底分支（删掉末尾 starts_with(&archive_root) 即红）。
    let fresh_data = temp_dir.path().join("fresh-data");
    assert!(is_archived_issue_log_path(
        &fresh_data,
        fresh_data
            .join("session-logs/archive/project-1/pending.log")
            .to_string_lossy()
            .as_ref()
    ));
    assert!(!is_archived_issue_log_path(
        &fresh_data,
        fresh_data
            .join("session-logs/runtime/project-1/pending.log")
            .to_string_lossy()
            .as_ref()
    ));
}
