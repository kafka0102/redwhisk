use std::path::Path;

use super::{is_archived_issue_log_path_lexical, is_completed_standalone_session_lexical};
use crate::types::agent_session::AgentSessionStatus;

#[test]
fn is_archived_issue_log_path_lexical_accepts_strict_children_of_data_dir_archive() {
    let data_dir = Path::new("/data");
    assert!(is_archived_issue_log_path_lexical(
        data_dir,
        "/data/session-logs/archive/p1/s1.jsonl"
    ));
    assert!(is_archived_issue_log_path_lexical(
        data_dir,
        "/data/./session-logs/archive/./p1/s1.jsonl"
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn is_archived_issue_log_path_lexical_normalizes_macos_var_and_private_var_prefix() {
    assert!(is_archived_issue_log_path_lexical(
        Path::new("/var/folders/ab/data"),
        "/private/var/folders/ab/data/session-logs/archive/p1/s1.jsonl"
    ));
    assert!(is_archived_issue_log_path_lexical(
        Path::new("/private/var/folders/ab/data"),
        "/var/folders/ab/data/session-logs/archive/p1/s1.jsonl"
    ));
    assert!(!is_archived_issue_log_path_lexical(
        Path::new("/var-evil/data"),
        "/private/var-evil/data/session-logs/archive/p1/s1.jsonl"
    ));
    assert!(!is_archived_issue_log_path_lexical(
        Path::new("/var/folders/ab/data"),
        "/private/var/folders/other/data/session-logs/archive/p1/s1.jsonl"
    ));
}

#[test]
fn is_archived_issue_log_path_lexical_rejects_traversal_collisions_other_roots_and_root_itself() {
    let data_dir = Path::new("/data");
    for rejected in [
        "",
        "   ",
        "/data/session-logs/archive",
        "/data/session-logs/archive/",
        "/data/session-logs/archive/.",
        "/data/session-logs/archive-2/p1/s1.jsonl",
        "/data/session-logs/archive/p1/../s1.jsonl",
        "/data/session-logs/archive/../../evil.jsonl",
        r"/data/session-logs/archive\p1\..\s1.jsonl",
        "/other-data-dir/session-logs/archive/p1/s.log",
        "/tmp/evil/session-logs/archive/x.log",
        "/data/session-logs/runtime/p1/s1.jsonl",
        "session-logs/archive/p1/s1.jsonl",
    ] {
        assert!(
            !is_archived_issue_log_path_lexical(data_dir, rejected),
            "expected rejected path: {rejected}"
        );
    }
}

#[test]
fn is_completed_standalone_session_lexical_enforces_all_three_gates() {
    let data_dir = Path::new("/data");
    let valid_archive = "/data/session-logs/archive/p1/s1.jsonl";

    assert!(is_completed_standalone_session_lexical(
        data_dir,
        AgentSessionStatus::Closed,
        None,
        valid_archive,
    ));
    assert!(!is_completed_standalone_session_lexical(
        data_dir,
        AgentSessionStatus::Closed,
        Some(42),
        valid_archive,
    ));
    assert!(!is_completed_standalone_session_lexical(
        data_dir,
        AgentSessionStatus::Stopped,
        None,
        valid_archive,
    ));
    assert!(!is_completed_standalone_session_lexical(
        data_dir,
        AgentSessionStatus::Closed,
        None,
        "/other-data-dir/session-logs/archive/p1/s.log",
    ));
    assert!(!is_completed_standalone_session_lexical(
        data_dir,
        AgentSessionStatus::Closed,
        None,
        "/data/session-logs/runtime/p1/s1.jsonl",
    ));
}
