use std::path::Path;

use super::archive::cleanup_runtime_issue_log;
use super::backlog_and_complete_cleanup_tests::{
    att_file, issue_service, log_file, open_disk_fixture, seed_issue_and_session, write_file,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::features::agent_session::{
    build_issue_archive_log_path, build_issue_plain_archive_path, IssueSessionArchive,
};
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};

#[test]
fn status_menu_completion_removes_tui_attachments_and_keeps_json_attachments() {
    let (_temp, repo_dir, data_dir, db) = open_disk_fixture();
    let tui_rt = log_file(&data_dir, "runtime", "menu-tui.log");
    let tui_att = att_file(&data_dir, 21, "tui.png");
    let json_rt = log_file(&data_dir, "runtime", "menu-json.jsonl");
    let json_att = att_file(&data_dir, 22, "json.png");
    for (p, b) in [
        (&tui_rt, &b"tui output\r\n"[..]),
        (&tui_att, b"png"),
        (&json_rt, b""),
        (&json_att, b"png"),
    ] {
        write_file(p, b);
    }
    seed_issue_and_session(
        &db.connection,
        21,
        21,
        "review",
        21,
        21,
        "stopped",
        "tui",
        &repo_dir,
        &tui_rt,
        None,
    );
    seed_issue_and_session(
        &db.connection,
        22,
        22,
        "review",
        22,
        22,
        "stopped",
        "json",
        &repo_dir,
        &json_rt,
        None,
    );

    let svc = issue_service(&db.connection);
    let mut issue_tui = IssueRepository::new(&db.connection)
        .find_by_id(21)
        .expect("find")
        .expect("exists");
    issue_tui.linked_session_id = None;
    svc.advance_issue_status_with_transaction(
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 21,
            target_status: IssueStatus::Completed,
            skip_remote_close: false,
        },
        issue_tui,
    )
    .expect("complete tui via status menu path");

    let mut issue_json = IssueRepository::new(&db.connection)
        .find_by_id(22)
        .expect("find")
        .expect("exists");
    issue_json.linked_session_id = None;
    svc.advance_issue_status_with_transaction(
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 22,
            target_status: IssueStatus::Completed,
            skip_remote_close: false,
        },
        issue_json,
    )
    .expect("complete json via status menu path");

    assert!(
        !tui_rt.exists() && !tui_att.parent().expect("att").exists(),
        "tui log & attachments must be deleted"
    );
    assert!(
        !json_rt.exists() && json_att.is_file(),
        "json runtime deleted & attachments kept"
    );
}

#[test]
fn complete_issue_flow_removes_tui_attachments_and_keeps_json_attachments() {
    let (_temp, repo_dir, data_dir, db) = open_disk_fixture();
    let tui_rt = log_file(&data_dir, "runtime", "flow-tui.log");
    let tui_att = att_file(&data_dir, 31, "tui.png");
    let json_rt = log_file(&data_dir, "runtime", "flow-json.jsonl");
    let json_att = att_file(&data_dir, 32, "json.png");
    for (p, b) in [
        (&tui_rt, &b"flow tui output\r\n"[..]),
        (&tui_att, b"png"),
        (&json_rt, b""),
        (&json_att, b"png"),
    ] {
        write_file(p, b);
    }
    seed_issue_and_session(
        &db.connection,
        31,
        31,
        "review",
        31,
        31,
        "stopped",
        "tui",
        &repo_dir,
        &tui_rt,
        None,
    );
    seed_issue_and_session(
        &db.connection,
        32,
        32,
        "review",
        32,
        32,
        "stopped",
        "json",
        &repo_dir,
        &json_rt,
        None,
    );

    let svc = issue_service(&db.connection);
    let flow_input = |issue_id| CompleteIssueFlowInput {
        project_id: 1,
        issue_id,
        ignore_dirty: None,
        dirty_decision: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
        remote_close_decision: None,
    };

    let res_tui = svc
        .complete_issue_flow(
            flow_input(31),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete tui issue flow");
    assert_eq!(res_tui.action, CompleteIssueFlowAction::Completed);
    let tui_archive = build_issue_archive_log_path(&data_dir, 1, 31, 31).expect("tui archive");
    assert!(Path::new(&tui_archive).is_file() && !tui_rt.exists());
    assert!(
        !tui_att.parent().expect("att").exists(),
        "tui attachments must be deleted"
    );

    let res_json = svc
        .complete_issue_flow(
            flow_input(32),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete json issue flow");
    assert_eq!(res_json.action, CompleteIssueFlowAction::Completed);
    let json_archive = build_issue_plain_archive_path(&data_dir, 1, 32, 32).expect("json archive");
    assert!(Path::new(&json_archive).is_file() && !json_rt.exists());
    assert!(json_att.is_file(), "json attachments must be preserved");

    let landed_att = att_file(&data_dir, 33, "shot.png");
    write_file(&landed_att, b"png");
    cleanup_runtime_issue_log(
        &data_dir,
        Some(&IssueSessionArchive {
            session_id: 33,
            display_mode: "tui".to_string(),
            archive_path: tui_archive.clone(),
            runtime_path: tui_archive.clone(),
            staged_from_runtime_path: None,
            latest_output: None,
        }),
    );
    assert!(
        Path::new(&tui_archive).is_file(),
        "landed archive must remain"
    );
    assert!(
        !landed_att.parent().expect("att").exists(),
        "landed tui attachments must be deleted"
    );
}
