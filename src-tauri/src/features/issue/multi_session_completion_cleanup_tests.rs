use std::path::Path;

use rusqlite::{params, Connection};

use super::multi_session_stage_cleanup_tests::{
    create_git_worktree, seed_worktree_session_with_lease,
};
use super::session_runtime_cleanup::cleanup_deleted_issue_runtime_with_emitters;
use super::seven_stage_transition_tests::{create_backlog_issue, issue_service, setup_project_db};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::types::agent_session::{AgentSessionKind, AgentSessionStatus, ManagedWorktreeStatus};
use crate::types::issue::{AdvanceIssueStatusInput, DeleteIssueInput, IssueStatus};
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};

fn seed_external_standalone_lease(
    conn: &Connection,
    session_id: i64,
    project_id: i64,
    profile_id: i64,
    wt_dir: &Path,
) {
    let wt_str = wt_dir.to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            workspace_path, log_path, display_mode, session_kind,
            list_inserted_at, last_active_at, started_at, del
         ) VALUES (
            ?1, ?2, ?1, NULL, ?3, 'running', 'none', ?4, 'codex', '', 'worktree',
            ?4, '/tmp/ext.jsonl', 'json', 'standalone', 300, 300, 300, 0
         )",
        params![session_id, project_id, profile_id, wt_str],
    )
    .expect("seed standalone");
    let tx = conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(&tx, &wt_str, session_id, 300)
        .expect("acquire standalone");
    tx.commit().expect("commit");
}

#[test]
fn delete_issue_soft_deletes_all_sessions_and_guards_shared_worktree() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let data_dir = temp.path().join("data");
    let wt_dir = temp.path().join("wt-del");
    create_git_worktree(&temp.path().join("repo"), &wt_dir, "issue-5-wt");
    let svc = issue_service(&conn);

    let issue = create_backlog_issue(&svc, project_id, "Delete multi");
    let s1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-5-wt",
        &data_dir.join("d1.jsonl"),
        AgentSessionKind::SingleExecution,
        100,
    );
    let s2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-5-wt",
        &data_dir.join("d2.jsonl"),
        AgentSessionKind::Subagent,
        200,
    );
    seed_external_standalone_lease(&conn, 900, project_id, profile_id, &wt_dir);

    let del_res = svc
        .delete_issue(DeleteIssueInput {
            project_id,
            issue_id: issue.id,
            sync_delete_host: false,
        })
        .expect("delete issue with shared worktree");
    assert!(del_res.cleanup_session_ids.contains(&s1));
    assert!(del_res.cleanup_session_ids.contains(&s2));
    assert!(del_res.worktree_cleanup.is_none());
    assert!(wt_dir.exists());
    assert_eq!(
        WorktreeRefcountRepository::new(&conn)
            .count_active_refs_by_workspace_path(&wt_dir.to_string_lossy())
            .unwrap(),
        1
    );

    let tx = conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 900, 400).unwrap();
    tx.commit().unwrap();

    let issue2 = create_backlog_issue(&svc, project_id, "Delete unshared");
    seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue2.id,
        profile_id,
        &wt_dir,
        "issue-5-wt",
        &data_dir.join("d3.jsonl"),
        AgentSessionKind::SingleExecution,
        500,
    );
    let del_res2 = svc
        .delete_issue(DeleteIssueInput {
            project_id,
            issue_id: issue2.id,
            sync_delete_host: false,
        })
        .expect("delete unshared issue");
    assert!(del_res2.worktree_cleanup.is_some());
    let outcome = cleanup_deleted_issue_runtime_with_emitters(
        &data_dir,
        project_id,
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
        &ProjectTerminalRegistry::new(),
        &del_res2,
        |_, _| {},
        |_, _, _| {},
    );
    assert!(outcome.worktree_cleaned);
    assert!(!wt_dir.exists());
    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(&wt_dir.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(wt.status, ManagedWorktreeStatus::Cleaned);
}

#[test]
fn complete_issue_flow_blocks_on_external_lease_then_closes_all_and_marks_cleaned() {
    let temp = tempfile::tempdir().expect("temp");
    let (conn, project_id, profile_id) = setup_project_db(temp.path());
    let data_dir = temp.path().join("data");
    let wt_dir = temp.path().join("wt-complete");
    create_git_worktree(&temp.path().join("repo"), &wt_dir, "issue-6-wt");
    let svc = issue_service(&conn);

    let issue = create_backlog_issue(&svc, project_id, "Complete multi");
    svc.advance_issue_status(AdvanceIssueStatusInput {
        project_id,
        issue_id: issue.id,
        target_status: IssueStatus::Running,
        skip_remote_close: false,
    })
    .expect("running");
    let s1 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-6-wt",
        &data_dir.join("comp1.jsonl"),
        AgentSessionKind::SingleExecution,
        100,
    );
    let s2 = seed_worktree_session_with_lease(
        &conn,
        project_id,
        issue.id,
        profile_id,
        &wt_dir,
        "issue-6-wt",
        &data_dir.join("comp2.jsonl"),
        AgentSessionKind::Subagent,
        200,
    );
    let tx = conn.unchecked_transaction().expect("tx");
    AgentSessionRepository::mark_terminated_in_transaction(
        &tx,
        s2,
        AgentSessionStatus::Stopped,
        250,
    )
    .expect("stop s2");
    tx.commit().expect("commit");
    seed_external_standalone_lease(&conn, 901, project_id, profile_id, &wt_dir);

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let flow_input = CompleteIssueFlowInput {
        project_id,
        issue_id: issue.id,
        dirty_decision: None,
        ignore_dirty: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
        remote_close_decision: None,
    };
    let err = svc
        .complete_issue_flow(flow_input.clone(), &data_dir, &pty, &registry)
        .expect_err("external lease must block completion");
    assert_eq!(err.reason.as_deref(), Some("worktreeInUse"));
    assert!(wt_dir.exists());

    let tx = conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 901, 350).unwrap();
    tx.commit().unwrap();

    let res = svc
        .complete_issue_flow(flow_input, &data_dir, &pty, &registry)
        .expect("complete after release");
    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    assert!(!wt_dir.exists());
    for sid in [s1, s2] {
        let rec = AgentSessionRepository::new(&conn)
            .find_by_id(sid)
            .unwrap()
            .unwrap();
        assert_eq!(rec.status, AgentSessionStatus::Closed);
    }
    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(&wt_dir.to_string_lossy())
        .unwrap()
        .unwrap();
    assert_eq!(wt.ref_count, 0);
    assert_eq!(wt.status, ManagedWorktreeStatus::Cleaned);
}
